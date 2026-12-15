const PRINCIPAL = "devstudio-vault-reconciler";
const PATH = "/internal/vault/reconcile";
const MAX_CLOCK_SKEW_SECONDS = 300;
const NONCE_TTL_SECONDS = 600;
const HEX_256 = /^[0-9a-f]{64}$/;

function hexToBytes(value) {
  if (!HEX_256.test(value || "")) throw new TypeError("invalid_signature_encoding");
  return Uint8Array.from(value.match(/.{2}/g), pair => Number.parseInt(pair, 16));
}

async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

function isD1(db) {
  return db && typeof db.prepare === "function" && typeof db.batch === "function";
}

async function readExactEmptyJsonBody(request) {
  if (!request.body || typeof request.body.getReader !== "function") return false;
  const reader = request.body.getReader();
  const bytes = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) return false;
      total += value.byteLength;
      if (total > 2) {
        await reader.cancel();
        return false;
      }
      for (const byte of value) bytes.push(byte);
    }
  } catch {
    return false;
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  return total === 2 && bytes[0] === 0x7b && bytes[1] === 0x7d;
}

/**
 * Authenticate a narrowly scoped service-to-service request and claim its nonce.
 * This helper does not expose a route. A future route must still be feature-flagged,
 * rate-limited, and separately approved before it calls the reconciler.
 */
export async function authenticateVaultReconciliationRequest({ request, secret, db }) {
  if (!request || !isD1(db) || typeof secret !== "string" || secret.length < 32)
    return { authenticated: false };

  const url = new URL(request.url);
  if (request.method !== "POST" || url.pathname !== PATH || url.search || url.hash ||
      request.headers.get("origin") !== null ||
      (request.headers.get("content-type") || "").split(";")[0].trim().toLowerCase() !== "application/json")
    return { authenticated: false };

  const timestamp = request.headers.get("x-palapa-timestamp") || "";
  const nonce = request.headers.get("x-palapa-nonce") || "";
  const signature = request.headers.get("x-palapa-signature") || "";
  if (!/^\d{10}$/.test(timestamp) || !HEX_256.test(nonce) || !HEX_256.test(signature))
    return { authenticated: false };

  // The body is fixed to two bytes. Read it with a hard bound so a signed
  // oversized request cannot consume unbounded Worker memory before rejection.
  if (!(await readExactEmptyJsonBody(request))) return { authenticated: false };
  const body = "{}";

  const clock = await db.prepare(
    "SELECT CAST(strftime('%s','now') AS INTEGER) AS now_seconds"
  ).first();
  if (!Number.isSafeInteger(clock?.now_seconds) ||
      Math.abs(clock.now_seconds - Number(timestamp)) > MAX_CLOCK_SKEW_SECONDS)
    return { authenticated: false };

  const bodyHash = await sha256(body);
  const canonical = ["POST", PATH, timestamp, nonce, bodyHash].join("\n");
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["verify"]
  );
  const valid = await crypto.subtle.verify(
    "HMAC", key, hexToBytes(signature), new TextEncoder().encode(canonical)
  );
  if (!valid) return { authenticated: false };

  const nonceHash = await sha256(nonce);
  const results = await db.batch([
    db.prepare(
      "DELETE FROM vault_reconciliation_nonce_claims WHERE nonce_sha256 IN (" +
      "SELECT nonce_sha256 FROM vault_reconciliation_nonce_claims " +
      "WHERE expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now') " +
      "ORDER BY expires_at,nonce_sha256 LIMIT 100)"
    ),
    db.prepare(
      "INSERT INTO vault_reconciliation_nonce_claims " +
      "(nonce_sha256,principal,created_at,expires_at) " +
      "SELECT ?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now')," +
      "strftime('%Y-%m-%dT%H:%M:%fZ','now','+' || ? || ' seconds') " +
      "WHERE 1 ON CONFLICT(nonce_sha256) DO NOTHING"
    ).bind(nonceHash, PRINCIPAL, NONCE_TTL_SECONDS)
  ]);

  if (results?.[1]?.success === false || results?.[1]?.meta?.changes !== 1)
    return { authenticated: false };

  return { authenticated: true, principal: PRINCIPAL };
}
