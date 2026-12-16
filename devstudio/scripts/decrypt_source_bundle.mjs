#!/usr/bin/env node
/**
 * Decrypt the ATB1 AsetTrack source bundle format used by the original
 * ephemeral-build workflow. Parameters intentionally match the historical
 * crypto.scryptSync(passphrase, salt, 32) call (Node defaults).
 */
import { createDecipheriv, scryptSync } from "node:crypto";
import { closeSync, lstatSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MAGIC = Buffer.from("ATB1", "ascii");
const AAD = Buffer.from("ASETTRACK-LOCAL-SOURCE-V1", "utf8");
const HEADER_BYTES = 4 + 16 + 12 + 16;
const KEY_BYTES = 32;

export function decryptSourceBundle(encrypted, passphrase) {
  if (!Buffer.isBuffer(encrypted)) throw new TypeError("encrypted_bundle_must_be_buffer");
  if (typeof passphrase !== "string" || passphrase.length === 0) {
    throw new Error("source_bundle_passphrase_missing");
  }
  if (encrypted.length <= HEADER_BYTES || !encrypted.subarray(0, 4).equals(MAGIC)) {
    throw new Error("source_bundle_format_invalid");
  }

  const salt = encrypted.subarray(4, 20);
  const iv = encrypted.subarray(20, 32);
  const tag = encrypted.subarray(32, 48);
  const ciphertext = encrypted.subarray(48);
  const key = scryptSync(passphrase, salt, KEY_BYTES);

  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new Error("source_bundle_authentication_failed");
  } finally {
    key.fill(0);
  }
}

function main(argv) {
  if (argv.length !== 2) {
    throw new Error("usage: decrypt_source_bundle.mjs <input.enc> <output.zip>");
  }
  const inputPath = resolve(argv[0]);
  const outputPath = resolve(argv[1]);
  if (inputPath === outputPath) throw new Error("input_and_output_must_differ");

  const inputStat = lstatSync(inputPath);
  if (!inputStat.isFile() || inputStat.isSymbolicLink()) {
    throw new Error("encrypted_input_must_be_regular_file");
  }
  const encrypted = readFileSync(inputPath);
  const plaintext = decryptSourceBundle(encrypted, process.env.BUNDLE_PASSPHRASE || "");
  let fd;
  let outputCreated = false;
  try {
    fd = openSync(outputPath, "wx", 0o600);
    outputCreated = true;
    writeFileSync(fd, plaintext);
    closeSync(fd);
    fd = undefined;
  } catch (error) {
    if (fd !== undefined) {
      closeSync(fd);
      fd = undefined;
    }
    if (outputCreated) {
      try { unlinkSync(outputPath); } catch {}
    }
    throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
    plaintext.fill(0);
    encrypted.fill(0);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
    process.stdout.write("SOURCE_BUNDLE_DECRYPTION=PASS\n");
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : "source_bundle_decryption_failed") + "\n");
    process.exitCode = 1;
  }
}
