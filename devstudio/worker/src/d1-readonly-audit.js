const PATH = "/api/v1/admin/d1-readonly-audit";
const SCHEMA_SQL =
  "SELECT name, type, sql FROM sqlite_master " +
  "WHERE type IN ('table','trigger') ORDER BY type, name";
const MIGRATIONS_SQL =
  "SELECT id, name, applied_at FROM d1_migrations ORDER BY id";
const PROJECT_DIAGNOSTICS_SQL =
  "SELECT " +
  "(SELECT COUNT(*) FROM projects) AS projects_total, " +
  "(SELECT COUNT(*) FROM projects WHERE status = 'active') AS projects_active, " +
  "(SELECT COUNT(*) FROM project_memberships WHERE user_id = ?) AS user_memberships, " +
  "(SELECT COUNT(*) FROM projects p JOIN project_memberships m ON m.project_id = p.project_id " +
  " WHERE m.user_id = ? AND p.status = 'active') AS user_active_projects, " +
  "(SELECT COUNT(*) FROM projects p JOIN project_memberships m ON m.project_id = p.project_id " +
  " WHERE m.user_id = ? AND p.status = 'active' AND m.role IN ('admin','operator')) AS user_build_eligible_projects, " +
  "(SELECT COUNT(*) FROM projects p JOIN project_memberships m ON m.project_id = p.project_id " +
  " JOIN revisions r ON r.project_id = p.project_id " +
  " WHERE m.user_id = ? AND p.status = 'active') AS user_revisions";

function json(status, payload, headers = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      ...headers
    }
  });
}

function unavailable() { return json(503, { error: "service_unavailable" }); }

/**
 * Owner-only live D1 inspection. The only SQL statements in this handler are
 * fixed SELECTs; request data is never interpolated into SQL.
 */
export async function handleD1ReadonlyAudit({ request, env, session }) {
  if (!request || !env || !session) return json(401, { error: "unauthorized" });
  if (request.method !== "GET")
    return json(405, { error: "method_not_allowed" }, { allow: "GET" });

  const url = new URL(request.url);
  // Ignore URL query parameters: this endpoint never reads request parameters and
  // executes only the fixed SELECT statements below. This also makes harmless
  // browser-added query strings unable to turn the owner audit into a 404.
  if (url.pathname !== PATH)
    return json(404, { error: "not_found" });
  if (session.role !== "admin")
    return json(403, { error: "forbidden" });
  if (!env.DB || typeof env.DB.prepare !== "function" ||
      typeof env.API_RATE_LIMITER?.limit !== "function")
    return unavailable();

  const ip = request.headers.get("cf-connecting-ip");
  if (!ip || ip.length > 64) return unavailable();

  try {
    const [uidLimit, ipLimit] = await Promise.all([
      env.API_RATE_LIMITER.limit({ key: "d1-readonly-audit:uid:" + session.uid }),
      env.API_RATE_LIMITER.limit({ key: "d1-readonly-audit:ip:" + ip })
    ]);
    if (uidLimit?.success === false || ipLimit?.success === false)
      return json(429, { error: "rate_limited" }, { "retry-after": "60" });
    if (uidLimit?.success !== true || ipLimit?.success !== true)
      return unavailable();

    const schemaResult = await env.DB.prepare(SCHEMA_SQL).all();
    if (!schemaResult || !Array.isArray(schemaResult.results) ||
        schemaResult.results.length > 500) return unavailable();
    const schema = schemaResult.results;
    const migrationTablePresent = schema.some(item =>
      item?.type === "table" && item?.name === "d1_migrations"
    );

    let migrations = null;
    if (migrationTablePresent) {
      const migrationResult = await env.DB.prepare(MIGRATIONS_SQL).all();
      if (!migrationResult || !Array.isArray(migrationResult.results) ||
          migrationResult.results.length > 500) return unavailable();
      migrations = migrationResult.results.map(row => ({
        id: row.id,
        name: row.name,
        applied_at: row.applied_at
      }));
    }

    const objects = schema.map(item => ({
      name: String(item.name || "").slice(0, 256),
      type: item.type === "trigger" ? "trigger" : "table",
      sql: typeof item.sql === "string" ? item.sql.slice(0, 20000) : null
    }));
    const tableNames = new Set(schema.filter(item => item?.type === "table").map(item => item.name));
    let projectDiagnostics = {
      available: tableNames.has("projects") && tableNames.has("project_memberships") &&
        tableNames.has("revisions"),
      counts: null
    };
    if (projectDiagnostics.available) {
      const countResult = await env.DB.prepare(PROJECT_DIAGNOSTICS_SQL)
        .bind(session.uid, session.uid, session.uid, session.uid).all();
      if (!countResult || !Array.isArray(countResult.results) ||
          countResult.results.length !== 1) return unavailable();
      const row = countResult.results[0];
      const safeCount = value => Number.isSafeInteger(Number(value)) && Number(value) >= 0
        ? Number(value) : null;
      projectDiagnostics.counts = {
        projects_total: safeCount(row.projects_total),
        projects_active: safeCount(row.projects_active),
        user_memberships: safeCount(row.user_memberships),
        user_active_projects: safeCount(row.user_active_projects),
        user_build_eligible_projects: safeCount(row.user_build_eligible_projects),
        user_revisions: safeCount(row.user_revisions)
      };
    }
    return json(200, {
      audit_mode: "owner-session-fixed-select-only",
      database_binding: "DB",
      migration_table_present: migrationTablePresent,
      applied_migrations: migrations,
      project_diagnostics: projectDiagnostics,
      live_schema_objects: objects
    });
  } catch {
    return unavailable();
  }
}
