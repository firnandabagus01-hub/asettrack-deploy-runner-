import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto, pbkdf2Sync } from "node:crypto";
import { decryptDvb2SourceBundle } from "../src/dvb2-source-decrypt.js";

globalThis.crypto ??= webcrypto;
const encoder = new TextEncoder();
const PASS = "synthetic-test-passphrase-not-a-real-secret";
const MAGIC = encoder.encode("DVB2ENC1");

function deriveTestKey(passphrase, salt) {
  return pbkdf2Sync(passphrase, salt, 300_000, 64, "sha1");
}

async function makeContainer(plaintext, passphrase = PASS) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(16));
  const derived = deriveTestKey(passphrase, salt);
  const aes = await crypto.subtle.importKey("raw", derived.subarray(0, 32), "AES-CBC", false, ["encrypt"]);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CBC", iv }, aes, plaintext));
  const authenticated = new Uint8Array(MAGIC.length + salt.length + iv.length + cipher.length);
  let offset = 0;
  for (const part of [MAGIC, salt, iv, cipher]) { authenticated.set(part, offset); offset += part.length; }
  const hmac = await crypto.subtle.importKey(
    "raw", derived.subarray(32), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", hmac, authenticated));
  const container = new Uint8Array(authenticated.length + mac.length);
  container.set(authenticated); container.set(mac, authenticated.length);
  const derivedKeyBase64 = derived.toString("base64");
  derived.fill(0);
  return { container, derivedKeyBase64 };
}

test("DVB2 decrypt verifies HMAC then returns only a bounded ZIP plaintext", async () => {
  const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]);
  const fixture = await makeContainer(zip);
  const decrypted = await decryptDvb2SourceBundle({
    containerBytes: fixture.container, derivedKeyBase64: fixture.derivedKeyBase64
  });
  assert.deepEqual(decrypted, zip);
});

test("DVB2 rejects an incorrect derived key and authenticated-container tampering", async () => {
  const fixture = await makeContainer(new Uint8Array([0x50, 0x4b, 3, 4]));
  const wrongKey = deriveTestKey("wrong synthetic passphrase", fixture.container.subarray(8, 24));
  await assert.rejects(
    decryptDvb2SourceBundle({
      containerBytes: fixture.container, derivedKeyBase64: wrongKey.toString("base64")
    }),
    /dvb2_authentication_failed/
  );
  wrongKey.fill(0);
  const tampered = new Uint8Array(fixture.container); tampered[25] ^= 1;
  await assert.rejects(
    decryptDvb2SourceBundle({
      containerBytes: tampered, derivedKeyBase64: fixture.derivedKeyBase64
    }),
    /dvb2_authentication_failed/
  );
});

test("DVB2 rejects wrong magic, non-ZIP plaintext, and oversized input", async () => {
  const fixture = await makeContainer(new Uint8Array([0x50, 0x4b, 3, 4]));
  const wrongMagic = new Uint8Array(fixture.container); wrongMagic[0] ^= 1;
  await assert.rejects(
    decryptDvb2SourceBundle({
      containerBytes: wrongMagic, derivedKeyBase64: fixture.derivedKeyBase64
    }),
    /dvb2_container_magic_rejected/
  );
  const nonZip = await makeContainer(encoder.encode("not a ZIP archive"));
  await assert.rejects(
    decryptDvb2SourceBundle({
      containerBytes: nonZip.container, derivedKeyBase64: nonZip.derivedKeyBase64
    }),
    /dvb2_plaintext_archive_rejected/
  );
  await assert.rejects(
    decryptDvb2SourceBundle({
      containerBytes: fixture.container, derivedKeyBase64: fixture.derivedKeyBase64,
      maximumContainerBytes: 87
    }),
    /dvb2_configuration_or_size_rejected/
  );
});
