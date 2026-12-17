const MAGIC = new TextEncoder().encode("DVB2ENC1");
const SALT_BYTES = 16;
const IV_BYTES = 16;
const MAC_BYTES = 32;
const PBKDF2_ITERATIONS = 300_000;
const MAX_CONTAINER_BYTES = 50 * 1024 * 1024;
const MAX_PLAINTEXT_BYTES = 250 * 1024 * 1024;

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
    const passwordKey = await crypto.subtle.importKey(
      "raw", passphraseBytes, "PBKDF2", false, ["deriveBits"]
    );
    derived = new Uint8Array(await crypto.subtle.deriveBits({
      name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-1"
    }, passwordKey, 512));
    aesKeyBytes = derived.slice(0, 32);
    hmacKeyBytes = derived.slice(32, 64);
    const hmacKey = await crypto.subtle.importKey(
      "raw", hmacKeyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["verify"]
    );
    const authenticatedOk = await crypto.subtle.verify(
      "HMAC", hmacKey, suppliedMac, authenticated
    );
    if (!authenticatedOk) throw new Error("dvb2_authentication_failed");

    const aesKey = await crypto.subtle.importKey(
      "raw", aesKeyBytes, { name: "AES-CBC" }, false, ["decrypt"]
    );
    let plaintext;
    try {
      plaintext = new Uint8Array(await crypto.subtle.decrypt(
        { name: "AES-CBC", iv }, aesKey, containerBytes.subarray(ciphertextStart, ciphertextEnd)
      ));
    } catch {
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
