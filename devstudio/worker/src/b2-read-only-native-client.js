const AUTH_URL = "https://api.backblazeb2.com/b2api/v4/b2_authorize_account";
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const VERSION_PAGE_MAX = 1000;
const UNFINISHED_PAGE_MAX = 100;
const BUCKET_ID = /^[a-f0-9]{24}$/i;

function validateApiUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error("b2_api_url_invalid"); }
  if (url.protocol !== "https:" || !/^api[0-9]+\.backblazeb2\.com$/i.test(url.hostname) ||
      url.port || url.username || url.password || url.pathname !== "/" || url.search || url.hash)
    throw new Error("b2_api_url_rejected");
  return url.origin;
}

async function readBoundedJson(response) {
  if (!response?.ok) throw new Error("b2_provider_request_failed");
  const declaredLength = Number(response.headers?.get?.("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES)
    throw new Error("b2_response_too_large");

  let text;
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_RESPONSE_BYTES) {
          await reader.cancel();
          throw new Error("b2_response_too_large");
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock?.();
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    text = new TextDecoder().decode(bytes);
  } else {
    text = await response.text();
    if (new TextEncoder().encode(text).byteLength > MAX_RESPONSE_BYTES)
      throw new Error("b2_response_too_large");
  }

  try { return JSON.parse(text); } catch { throw new Error("b2_response_invalid_json"); }
}

function assertPageSize(value, maximum, code) {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum)
    throw new TypeError(code);
}

function queryUrl(base, endpoint, params) {
  const url = new URL(base + "/b2api/v4/" + endpoint);
  for (const [key, value] of Object.entries(params)) {
    if (value !== null && value !== undefined) url.searchParams.set(key, String(value));
  }
  return url.toString();
}

/**
 * Create a read-only B2 Native API client.
 *
 * Credentials and the exact bucket ID must come from trusted Worker configuration.
 * The returned client refuses keys with capabilities beyond listFiles, bucket-wide
 * keys, or keys restricted to a filename prefix. No write/delete endpoint exists.
 */
export async function createReadOnlyB2NativeClient({
  applicationKeyId,
  applicationKey,
  expectedBucketId,
  fetchImpl = fetch,
  timeoutMs = 8000
}) {
  if (typeof applicationKeyId !== "string" || !applicationKeyId ||
      typeof applicationKey !== "string" || !applicationKey ||
      typeof expectedBucketId !== "string" || !BUCKET_ID.test(expectedBucketId))
    throw new TypeError("b2_read_only_configuration_required");
  if (typeof fetchImpl !== "function" || !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1000 || timeoutMs > 30000)
    throw new TypeError("b2_client_limits_invalid");

  const basic = btoa(applicationKeyId + ":" + applicationKey);
  const authResponse = await fetchImpl(AUTH_URL, {
    method: "GET",
    headers: { authorization: "Basic " + basic, accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs)
  });
  const auth = await readBoundedJson(authResponse);
  const storage = auth?.apiInfo?.storageApi;
  const allowed = storage?.allowed;
  const capabilities = allowed?.capabilities;
  const buckets = allowed?.buckets;

  if (typeof storage?.apiUrl !== "string" ||
      typeof auth?.authorizationToken !== "string" || !auth.authorizationToken ||
      !Array.isArray(capabilities) || capabilities.length !== 1 ||
      capabilities[0] !== "listFiles" ||
      !Array.isArray(buckets) || buckets.length !== 1 ||
      buckets[0]?.id !== expectedBucketId ||
      (allowed.namePrefix !== null && allowed.namePrefix !== undefined && allowed.namePrefix !== "")) {
    throw new Error("b2_key_scope_rejected");
  }

  const apiBase = validateApiUrl(storage.apiUrl);
  const authorization = "Bearer " + auth.authorizationToken;

  async function get(endpoint, params) {
    const response = await fetchImpl(queryUrl(apiBase, endpoint, params), {
      method: "GET",
      headers: { authorization, accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs)
    });
    return readBoundedJson(response);
  }

  return Object.freeze({
    capabilities: Object.freeze(["listFiles"]),
    async listFileVersions({ bucketId, startFileName = null, startFileId = null, maxFileCount = 1000 }) {
      if (bucketId !== expectedBucketId) throw new Error("b2_bucket_scope_rejected");
      assertPageSize(maxFileCount, VERSION_PAGE_MAX, "b2_version_page_size_invalid");
      if ((startFileName === null) !== (startFileId === null) ||
          (startFileName !== null && (typeof startFileName !== "string" || !startFileName ||
            typeof startFileId !== "string" || !startFileId)))
        throw new TypeError("b2_version_cursor_invalid");
      return get("b2_list_file_versions", {
        bucketId, startFileName, startFileId, maxFileCount
      });
    },
    async listUnfinishedLargeFiles({ bucketId, startFileId = null, maxFileCount = 100 }) {
      if (bucketId !== expectedBucketId) throw new Error("b2_bucket_scope_rejected");
      assertPageSize(maxFileCount, UNFINISHED_PAGE_MAX, "b2_unfinished_page_size_invalid");
      if (startFileId !== null && (typeof startFileId !== "string" || !startFileId))
        throw new TypeError("b2_unfinished_cursor_invalid");
      return get("b2_list_unfinished_large_files", {
        bucketId, startFileId, maxFileCount
      });
    }
  });
}
