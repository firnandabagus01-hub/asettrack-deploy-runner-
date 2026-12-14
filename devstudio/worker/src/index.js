const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
});

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return json({
        service: "palapa-devstudio-api",
        status: "scaffold",
        environment: env.APP_ENV || "unset",
        storageConfigured: Boolean(env.DEVSTUDIO_STORAGE),
        databaseConfigured: Boolean(env.DEVSTUDIO_DB)
      });
    }

    // All operational endpoints remain disabled until authentication,
    // authorization, rate limits, and storage policies are implemented.
    return json({ error: "not_found" }, 404);
  }
};
