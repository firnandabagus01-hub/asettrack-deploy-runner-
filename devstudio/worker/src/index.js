const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  }
});

const unauthorized = () => json({ error: "unauthorized" }, 401);
const forbidden = () => json({ error: "forbidden" }, 403);

function decodeBase64Url(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
  return Uint8Array.from(atob(padded), c => c.charCodeAt(0));
}

function parseJwt(token) {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("malformed_token");
  const decoder = new TextDecoder();
  return {
    header: JSON.parse(decoder.decode(decodeBase64Url(parts[0]))),
    payload: JSON.parse(decoder.decode(decodeBase64Url(parts[1]))),
    signed: new TextEncoder().encode(parts[0] + "." + parts[1]),
    signature: decodeBase64Url(parts[2])
  };
}

async function verifyAccessJwt(request, env) {
  const configuredTeamDomain = String(env.ACCESS_TEAM_DOMAIN || "").trim();
  let teamDomain = "";
  try {
    const teamUrl = new URL(configuredTeamDomain);
    if (
      teamUrl.protocol !== "https:" ||
      !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/i.test(teamUrl.hostname) ||
      teamUrl.port ||
      teamUrl.username || teamUrl.password ||
      (teamUrl.pathname !== "/" && teamUrl.pathname !== "") ||
      teamUrl.search || teamUrl.hash
    ) return null;
    teamDomain = teamUrl.origin;
  } catch {
    return null;
  }
  const audience = String(env.ACCESS_AUD || "");
  const allowedEmails = new Set(
    String(env.DEVSTUDIO_ALLOWED_EMAILS || "")
      .split(",").map(value => value.trim().toLowerCase()).filter(Boolean)
  );

  if (!teamDomain.startsWith("https://") || !audience || allowedEmails.size === 0) {
    return null;
  }

  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token || token.length > 16384) return null;

  try {
    const jwt = parseJwt(token);
    if (
      jwt.header.alg !== "RS256" ||
      typeof jwt.header.kid !== "string" ||
      !jwt.header.kid ||
      jwt.header.kid.length > 256 ||
      jwt.header.crit !== undefined ||
      jwt.header.jku !== undefined ||
      jwt.header.x5u !== undefined
    ) return null;

    const response = await fetch(teamDomain + "/cdn-cgi/access/certs", {
      headers: { "accept": "application/json" },
      cf: { cacheTtl: 300, cacheEverything: true }
    });
    if (!response.ok) return null;
    const jwks = await response.json();
    const jwk = Array.isArray(jwks.keys) ? jwks.keys.find(key => key.kid === jwt.header.kid) : null;
    if (
      !jwk ||
      jwk.kty !== "RSA" ||
      (jwk.alg && jwk.alg !== "RS256") ||
      (jwk.use && jwk.use !== "sig") ||
      (Array.isArray(jwk.key_ops) && !jwk.key_ops.includes("verify"))
    ) return null;

    const publicKey = await crypto.subtle.importKey(
      "jwk", jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false, ["verify"]
    );
    const validSignature = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5", publicKey, jwt.signature, jwt.signed
    );
    if (!validSignature) return null;

    const claims = jwt.payload;
    const now = Math.floor(Date.now() / 1000);
    const issuer = teamDomain + "/";
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (claims.iss !== issuer || !audiences.includes(audience)) return null;
    if (!Number.isFinite(claims.exp) || claims.exp <= now) return null;
    if (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > now)) return null;
    if (typeof claims.sub !== "string" || !claims.sub) return null;
    if (typeof claims.email !== "string" || !allowedEmails.has(claims.email.toLowerCase())) return null;
    return { subject: claims.sub, email: claims.email.toLowerCase() };
  } catch {
    return null;
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Health is intentionally generic and reveals no resource names or bindings.
    if (request.method === "GET" && url.pathname === "/health") {
      return json({ service: "palapa-devstudio-api", status: "locked" });
    }

    // No operational route is reachable without a valid Cloudflare Access JWT
    // and an exact server-side email allow-list match.
    const identity = await verifyAccessJwt(request, env);
    if (!identity) return unauthorized();

    if (request.method === "GET" && url.pathname === "/whoami") {
      return json({ authenticated: true, email: identity.email });
    }

    // Deny by default until each operation receives its own authorization,
    // CSRF, rate-limit, input-validation, and audit implementation.
    return forbidden();
  }
};
