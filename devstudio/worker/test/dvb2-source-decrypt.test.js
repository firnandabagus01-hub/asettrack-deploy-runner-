import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { decryptDvb2SourceBundle } from "../src/dvb2-source-decrypt.js";

globalThis.crypto ??= webcrypto;
const encoder = new TextEncoder();
const PASS = "synthetic-test-passphrase-not-a-real-secret";
const MAGIC = encoder.encode("DVB2ENC1");

async function makeContainer(plaintext, passphrase = PASS) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(16));
  const passwordKey = await crypto.subtle.importKey(
    "raw", encoder.encode(passphrase), "PBKDF2", false, ["deriveBits"]
  );
  const derived = new Uint8Array(await crypto.subtle.deriveBits({
    name: "PBKDF2", salt, iterations: 300_000, hash: "SHA-1"
  }, passwordKey, 512));
  const aes = await crypto.subtle.importKey("raw", derived.slice(0, 32), "AES-CBC", false, ["encrypt"]);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CBC", iv }, aes, plaintext));
  const authenticated = new Uint8Array(MAGIC.length + salt.length + iv.length + cipher.length);
  let offset = 0;
  for (const part of [MAGIC, salt, iv, cipher]) { authenticated.set(part, offset); offset += part.length; }
  const hmac = await crypto.subtle.importKey(
    "raw", derived.slice(32), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", hmac, authenticated));
  const result = new Uint8Array(authenticated.length + mac.length);
  result.set(authenticated); result.set(mac, authenticated.length);
  const derivedKeyBase64 = Buffer.from(derived).toString("base64");
  derived.fill(0);
  return { container: result, derivedKeyBase64 };
}

test("DVB2 decrypt verifies HMAC then returns only a bounded ZIP plaintext", async () => {
  const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]);
  const { container, derivedKeyBase64 } = await makeContainer(zip);
  const decrypted = await decryptDvb2SourceBundle({ containerBytes: container, derivedKeyBase64 });
  assert.deepEqual(decrypted, zip);
});

test("DVB2 rejects wrong passphrase and authenticated-container tampering", async () => {
  const { container: encrypted, derivedKeyBase64 } = await makeContainer(new Uint8Array([0x50, 0x4b, 3, 4]));
  await assert.rejects(
    decryptDvb2SourceBundle({ containerBytes: encrypted, derivedKeyBase64: Buffer.alloc(64, 1).toString("base64") }),
    /dvb2_authentication_failed/
  );
  const tampered = new Uint8Array(encrypted); tampered[25] ^= 1;
  await assert.rejects(
    decryptDvb2SourceBundle({ containerBytes: tampered, derivedKeyBase64 }),
    /dvb2_authentication_failed/
  );
});

test("DVB2 rejects wrong magic, non-ZIP plaintext, and oversized input", async () => {
  const { container: encrypted, derivedKeyBase64 } = await makeContainer(new Uint8Array([0x50, 0x4b, 3, 4]));
  const wrongMagic = new Uint8Array(encrypted); wrongMagic[0] ^= 1;
  await assert.rejects(
    decryptDvb2SourceBundle({ containerBytes: wrongMagic, derivedKeyBase64 }),
    /dvb2_container_magic_rejected/
  );
  const { container: nonZip, derivedKeyBase64: nonZipKey } = await makeContainer(encoder.encode("not a ZIP archive"));
  await assert.rejects(
    decryptDvb2SourceBundle({ containerBytes: nonZip, derivedKeyBase64: nonZipKey }),
    /dvb2_plaintext_archive_rejected/
  );
  await assert.rejects(
    decryptDvb2SourceBundle({ containerBytes: encrypted, derivedKeyBase64, maximumContainerBytes: 87 }),
    /dvb2_configuration_or_size_rejected/
  );
});
