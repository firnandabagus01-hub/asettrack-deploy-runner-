import assert from "node:assert/strict";
import { createCipheriv, randomBytes, scryptSync } from "node:crypto";
import test from "node:test";
import { decryptSourceBundle } from "./decrypt_source_bundle.mjs";

const PASSPHRASE = "test-only-passphrase-never-used-for-real-source";
const AAD = Buffer.from("ASETTRACK-LOCAL-SOURCE-V1", "utf8");

function makeBundle(plaintext = Buffer.from("synthetic ZIP payload for crypto test")) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = scryptSync(PASSPHRASE, salt, 32);
  try {
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(AAD);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return Buffer.concat([
      Buffer.from("ATB1", "ascii"),
      salt,
      iv,
      cipher.getAuthTag(),
      ciphertext,
    ]);
  } finally {
    key.fill(0);
  }
}

test("decrypts the historical ATB1 AES-256-GCM/scrypt format", () => {
  const plaintext = Buffer.from("synthetic Android and Website source archive");
  assert.deepEqual(decryptSourceBundle(makeBundle(plaintext), PASSPHRASE), plaintext);
});

test("rejects a wrong passphrase without exposing crypto internals", () => {
  assert.throws(
    () => decryptSourceBundle(makeBundle(), "incorrect-test-passphrase"),
    /^Error: source_bundle_authentication_failed$/,
  );
});

test("rejects an unsupported header and truncated envelope", () => {
  const valid = makeBundle();
  const badHeader = Buffer.from(valid);
  badHeader.write("NOPE", 0, "ascii");
  assert.throws(() => decryptSourceBundle(badHeader, PASSPHRASE), /source_bundle_format_invalid/);
  assert.throws(() => decryptSourceBundle(valid.subarray(0, 48), PASSPHRASE), /source_bundle_format_invalid/);
});

test("rejects tampering in authenticated header fields and ciphertext", () => {
  const original = makeBundle();
  for (const index of [4, 20, 32, original.length - 1]) {
    const tampered = Buffer.from(original);
    tampered[index] ^= 0x01;
    assert.throws(() => decryptSourceBundle(tampered, PASSPHRASE), /source_bundle_authentication_failed/);
  }
});

test("rejects missing passphrases and non-buffer inputs", () => {
  assert.throws(() => decryptSourceBundle(makeBundle(), ""), /source_bundle_passphrase_missing/);
  assert.throws(() => decryptSourceBundle("not-a-buffer", PASSPHRASE), /encrypted_bundle_must_be_buffer/);
});
