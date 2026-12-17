import { pbkdf2 } from "node:crypto";

const MAGIC = new TextEncoder().encode("DVB2ENC1");
const SALT_BYTES = 16;
const IV_BYTES = 16;
const MAC_BYTES = 32;
const PBKDF2_ITERATIONS = 300_000;

function deriveLegacyPbkdf2(password, salt) {
  return new Promise((resolve, reject) => {
    pbkdf2(password, salt, PBKDF2_ITERATIONS, 64, "sha1", (error, key) => {
      if (error) reject(error);
      else resolve(new Uint8Array(key));
    });
  });
}
const MAX_CONTAINER_BYTES = 50 * 1024 * 1024;
const MAX_PLAINTEXT_BYTES = 250 * 1024 * 1024;

async function cryptoOperation(label, operation) {
  try {
    return await operation();
  } catch (cause) {
    const error = new Error(`dvb2_crypto_${label}_failed`);
    error.name = typeof cause?.name === "string" ? cause.name.slice(0, 40) : "CryptoError";
    // Preserve only a bounded, normalized error token. Never retain arbitrary exception
    // messages, stack traces, inputs, key material, or source bytes.
    const causeMessage = typeof cause?.message === "string" ? cause.message : "";
    error.causeCode = causeMessage
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 96) || "no_message";
    throw error;
  }
}

function equalBytes(left, right) {
  if (!(left instanceof Uint8Array) || !(right instanceof Uint8Array) ||
      left.byteLength !== right.byteLength) return false;
  let difference = 0;
  for (let i = 0; i < left.byteLength; i++) difference |= left[i] ^ right[i];
  return difference === 0;
}

/**
 * Decrypts the existing DVB2ENC1 container in memory.
 * Format: magic(8) || salt(16) || IV(16) || AES-256-CBC/PKCS7 ciphertext || HMAC-SHA256(32).
 * PBKDF2-HMAC-SHA1, 300,000 iterations, 64 derived bytes (AES key then HMAC key).
 * Uses Node.js crypto PBKDF2 so Workers uses its native OpenSSL-backed implementation; parameters remain byte-for-byte compatible.
 * Caller must keep plaintext in a private, non-persistent processing path.
 */
export async function decryptDvb2SourceBundle({
  containerBytes, passphrase, maximumContainerBytes = MAX_CONTAINER_BYTES,
  maximumPlaintextBytes = MAX_PLAINTEXT_BYTES
}) {
  if (!(containerBytes instanceof Uint8Array) ||
      !Number.isSafeInteger(maximumContainerBytes) || maximumContainerBytes < 88 ||
      maximumContainerBytes > MAX_CONTAINER_BYTES ||
      !Number.isSafeInteger(maximumPlaintextBytes) || maximumPlaintextBytes < 1 ||
      maximumPlaintextBytes > MAX_PLAINTEXT_BYTES ||
      containerBytes.byteLength < 88 || containerBytes.byteLength > maximumContainerBytes ||
      typeof passphrase !== "string" || passphrase.length < 1 || passphrase.length > 256)
    throw new TypeError("dvb2_configuration_or_size_rejected");

  for (let i = 0; i < MAGIC.length; i++) {
    if (containerBytes[i] !== MAGIC[i]) throw new Error("dvb2_container_magic_rejected");
  }

  const ciphertextStart = MAGIC.length + SALT_BYTES + IV_BYTES;
  const ciphertextEnd = containerBytes.byteLength - MAC_BYTES;
  const ciphertextLength = ciphertextEnd - ciphertextStart;
  if (ciphertextLength < 16 || ciphertextLength % 16 !== 0)
    throw new Error("dvb2_ciphertext_length_rejected");

  const salt = containerBytes.slice(MAGIC.length, MAGIC.length + SALT_BYTES);
  const iv = containerBytes.slice(MAGIC.length + SALT_BYTES, ciphertextStart);
  const authenticated = containerBytes.subarray(0, ciphertextEnd);
  const suppliedMac = containerBytes.subarray(ciphertextEnd);
  const passphraseBytes = new TextEncoder().encode(passphrase);
  let derived;
  let aesKeyBytes;
  let hmacKeyBytes;
  try {
    derived = await cryptoOperation("pbkdf2_derive", () => deriveLegacyPbkdf2(passphraseBytes, salt));
    aesKeyBytes = derived.slice(0, 32);
    hmacKeyBytes = derived.slice(32, 64);
    const hmacKey = await cryptoOperation("hmac_import", () => crypto.subtle.importKey(
      "raw", hmacKeyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["verify"]
    ));
    const authenticatedOk = await cryptoOperation("hmac_verify", () => crypto.subtle.verify(
      "HMAC", hmacKey, suppliedMac, authenticated
    ));
    if (!authenticatedOk) throw new Error("dvb2_authentication_failed");

    const aesKey = await cryptoOperation("aes_cbc_import", () => crypto.subtle.importKey(
      "raw", aesKeyBytes, { name: "AES-CBC" }, false, ["decrypt"]
    ));
    let plaintext;
    try {
      plaintext = new Uint8Array(await cryptoOperation("aes_cbc_decrypt", () => crypto.subtle.decrypt(
        { name: "AES-CBC", iv }, aesKey, containerBytes.subarray(ciphertextStart, ciphertextEnd)
      )));
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("dvb2_crypto_")) throw error;
      throw new Error("dvb2_decryption_failed");
    }
    if (plaintext.byteLength < 4 || plaintext.byteLength > maximumPlaintextBytes ||
        plaintext[0] !== 0x50 || plaintext[1] !== 0x4b)
      throw new Error("dvb2_plaintext_archive_rejected");
    return plaintext;
  } finally {
    passphraseBytes.fill(0);
    salt.fill(0);
    iv.fill(0);
    derived?.fill(0);
    aesKeyBytes?.fill(0);
    hmacKeyBytes?.fill(0);
  }
}
