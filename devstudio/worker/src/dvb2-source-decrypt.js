import { createHmac, timingSafeEqual, createDecipheriv } from "node:crypto";

const MAGIC = Buffer.from("DVB2ENC1", "ascii");
const SALT_BYTES = 16;
const IV_BYTES = 16;
const MAC_BYTES = 32;
const MAX_CONTAINER_BYTES = 50 * 1024 * 1024;
const MAX_PLAINTEXT_BYTES = 250 * 1024 * 1024;

function decodeDerivedKey(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9+/]{86}==$/.test(value))
    throw new TypeError("dvb2_derived_key_secret_missing_or_invalid");
  const bytes = Buffer.from(value, "base64");
  if (bytes.length !== 64 || bytes.toString("base64") !== value)
    throw new TypeError("dvb2_derived_key_secret_invalid");
  return bytes;
}

function equalBytes(left, right) {
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Decrypts the original DVB2ENC1 container using the 64-byte PBKDF2-HMAC-SHA1
 * derived key provisioned once by the trusted migration workflow.
 * Original KDF parameters remain PBKDF2-HMAC-SHA1 / 300,000 / 64 bytes.
 */
export async function decryptDvb2SourceBundle({
  containerBytes, derivedKeyBase64,
  maximumContainerBytes = MAX_CONTAINER_BYTES,
  maximumPlaintextBytes = MAX_PLAINTEXT_BYTES
}) {
  if (!(containerBytes instanceof Uint8Array) ||
      !Number.isSafeInteger(maximumContainerBytes) || maximumContainerBytes < 88 ||
      maximumContainerBytes > MAX_CONTAINER_BYTES ||
      !Number.isSafeInteger(maximumPlaintextBytes) || maximumPlaintextBytes < 1 ||
      maximumPlaintextBytes > MAX_PLAINTEXT_BYTES ||
      containerBytes.byteLength < 88 || containerBytes.byteLength > maximumContainerBytes)
    throw new TypeError("dvb2_configuration_or_size_rejected");
  if (!equalBytes(containerBytes.subarray(0, MAGIC.length), MAGIC))
    throw new Error("dvb2_container_magic_rejected");

  const ciphertextStart = MAGIC.length + SALT_BYTES + IV_BYTES;
  const ciphertextEnd = containerBytes.byteLength - MAC_BYTES;
  const ciphertextLength = ciphertextEnd - ciphertextStart;
  if (ciphertextLength < 16 || ciphertextLength % 16 !== 0)
    throw new Error("dvb2_ciphertext_length_rejected");

  const iv = Buffer.from(containerBytes.subarray(MAGIC.length + SALT_BYTES, ciphertextStart));
  const authenticated = Buffer.from(containerBytes.subarray(0, ciphertextEnd));
  const suppliedMac = Buffer.from(containerBytes.subarray(ciphertextEnd));
  let derived;
  let aesKey;
  let hmacKey;
  try {
    derived = decodeDerivedKey(derivedKeyBase64);
    aesKey = derived.subarray(0, 32);
    hmacKey = derived.subarray(32, 64);
    const expectedMac = createHmac("sha256", hmacKey).update(authenticated).digest();
    if (!equalBytes(expectedMac, suppliedMac)) throw new Error("dvb2_authentication_failed");

    let plaintext;
    try {
      const decipher = createDecipheriv("aes-256-cbc", aesKey, iv);
      plaintext = Buffer.concat([
        decipher.update(Buffer.from(containerBytes.subarray(ciphertextStart, ciphertextEnd))),
        decipher.final()
      ]);
    } catch {
      throw new Error("dvb2_decryption_failed");
    }
    if (plaintext.length < 4 || plaintext.length > maximumPlaintextBytes ||
        plaintext[0] !== 0x50 || plaintext[1] !== 0x4b) {
      plaintext.fill(0);
      throw new Error("dvb2_plaintext_archive_rejected");
    }
    return new Uint8Array(plaintext);
  } finally {
    derived?.fill(0);
    iv.fill(0);
    authenticated.fill(0);
    suppliedMac.fill(0);
  }
}
