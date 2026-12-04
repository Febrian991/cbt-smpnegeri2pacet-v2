import { Pool } from "pg";
import { POSTGRES_SCHEMA_SQL } from "./pg-schema.js";

const TABLE_SCHEMAS = {
  cbt_exam_results: {
    pk: "id",
    cols: {
      id: "integer",
      student_name: "text",
      student_nisn: "text",
      student_class: "text",
      exam_title: "text",
      subject: "text",
      final_score: "integer",
      correct_count: "integer",
      incorrect_count: "integer",
      unattempted_count: "integer",
      total_questions: "integer",
      cheat_count: "integer",
      completed_at: "text",
      finish_reason: "text",
      raw_data: "jsonb",
      created_at: "timestamptz",
    },
  },
  cbt_school_state: {
    pk: "key",
    cols: {
      key: "text",
      value: "jsonb",
      updated_at: "timestamptz",
    },
  },
  cbt_student_sessions: {
    pk: "session_key",
    cols: {
      session_key: "text",
      student_nisn: "text",
      student_name: "text",
      student_class: "text",
      subject: "text",
      status: "text",
      attempt_number: "integer",
      answered_count: "integer",
      total_questions: "integer",
      remaining_seconds: "integer",
      cheat_count: "integer",
      final_score: "integer",
      login_at: "timestamptz",
      started_at: "timestamptz",
      completed_at: "text",
      updated_at: "timestamptz",
      raw_data: "jsonb",
    },
  },
  cbt_questions: {
    pk: "question_key",
    cols: {
      question_key: "text",
      subject: "text",
      class_level: "text",
      created_by: "text",
      q_type: "text",
      updated_at: "timestamptz",
      raw_data: "jsonb",
    },
  },
};

const LOCKED_TABLES = new Set(["cbt_question_keys", "cbt_exam_tokens"]);

const RPC_DEFS = {
  cbt_verify_teacher_login: [
    { name: "p_identifier", type: "text", defaultVal: "" },
    { name: "p_pin", type: "text", defaultVal: "" },
  ],
  cbt_verify_student_login: [
    { name: "p_nisn", type: "text", defaultVal: "" },
    { name: "p_password", type: "text", defaultVal: "" },
  ],
  cbt_lookup_student_hint: [{ name: "p_nisn", type: "text", defaultVal: "" }],
  cbt_sync_question_vault: [
    { name: "p_identifier", type: "text", defaultVal: "" },
    { name: "p_pin", type: "text", defaultVal: "" },
    { name: "p_questions", type: "jsonb", defaultVal: null },
    { name: "p_delete_key", type: "text", defaultVal: null },
    { name: "p_replace_all", type: "boolean", defaultVal: false },
  ],
  cbt_grade_and_submit_exam: [{ name: "p_payload", type: "jsonb", defaultVal: {} }],
  cbt_get_public_exam_config: [],
  cbt_sync_token_vault: [
    { name: "p_identifier", type: "text", defaultVal: "" },
    { name: "p_pin", type: "text", defaultVal: "" },
    { name: "p_config_token", type: "text", defaultVal: null },
    { name: "p_schedule_tokens", type: "jsonb", defaultVal: null },
    { name: "p_mode", type: "text", defaultVal: "read" },
  ],
  cbt_verify_exam_token: [
    { name: "p_token", type: "text", defaultVal: "" },
    { name: "p_schedule_id", type: "text", defaultVal: null },
    { name: "p_student_class", type: "text", defaultVal: null },
  ],
  cbt_matches_class_level: [
    { name: "p_sched_class", type: "text", defaultVal: "" },
    { name: "p_student_class", type: "text", defaultVal: "" },
  ],
  cbt_expand_class_tokens: [{ name: "p_raw", type: "text", defaultVal: "" }],
  cbt_migrate_and_remap_question_keys: [
    { name: "p_identifier", type: "text", defaultVal: "" },
    { name: "p_pin", type: "text", defaultVal: "" },
    { name: "p_dry_run", type: "boolean", defaultVal: false },
  ],
};

const RESERVED_QUERY_KEYS = new Set(["select", "order", "limit", "offset", "on_conflict", "columns", "__proxy_path", "path"]);

const globalCache = globalThis.__cbtPgState || {
  url: "",
  pool: null,
  sslMode: null,
  schemaReady: false,
  schemaPromise: null,
};
globalThis.__cbtPgState = globalCache;

export function getDatabaseUrl() {
  let raw = String(
    process.env.CBT_DATABASE_URL ||
      process.env.DATABASE_URL ||
      process.env.POSTGRES_URL ||
      process.env.POSTGRES_URL_NON_POOLING ||
      ""
  ).trim();
  if (/^psql\s+/i.test(raw)) {
    raw = raw.replace(/^psql\s+/i, "").trim();
  }
  if (
    (raw.startsWith('"') && raw.endsWith('"')) ||
    (raw.startsWith("'") && raw.endsWith("'"))
  ) {
    raw = raw.slice(1, -1).trim();
  }
  return raw;
}

export function hasPgDatabase() {
  return Boolean(getDatabaseUrl());
}

function resolveInitialSslConfig(dbUrl) {
  const envSsl = String(process.env.PG_SSL || "").trim().toLowerCase();
  if (envSsl === "false" || envSsl === "0" || envSsl === "disable") return false;
  if (envSsl === "true" || envSsl === "1" || envSsl === "require") {
    return { rejectUnauthorized: process.env.PG_SSL_REJECT_UNAUTHORIZED === "true" };
  }
  try {
    const u = new URL(dbUrl);
    const mode = String(u.searchParams.get("sslmode") || "").toLowerCase();
    if (mode === "disable") return false;
    if (
      mode === "require" ||
      mode === "verify-ca" ||
      mode === "verify-full" ||
      mode === "prefer" ||
      mode === "no-verify"
    ) {
      return { rejectUnauthorized: process.env.PG_SSL_REJECT_UNAUTHORIZED === "true" };
    }
  } catch (e) {}
  if (globalCache.sslMode === false) return false;
  return { rejectUnauthorized: false };
}

function createPgPool(dbUrl, sslOpt) {
  const isServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
  const envMax = parseInt(process.env.PG_POOL_MAX || "", 10);
  const maxConnections = Number.isFinite(envMax) && envMax > 0
    ? Math.min(30, envMax)
    : (isServerless ? 4 : 15);
  const pool = new Pool({
    connectionString: dbUrl,
    ssl: sslOpt,
    max: maxConnections,
    idleTimeoutMillis: 15000,
    connectionTimeoutMillis: 10000,
  });
  pool.on("connect", (client) => {
    client.query("SET search_path TO public").catch(() => {});
  });
  return pool;
}

async function getPgPool() {
  const dbUrl = getDatabaseUrl();
  if (!dbUrl) {
    throw new Error("CBT_DATABASE_URL / DATABASE_URL belum dikonfigurasi.");
  }
  if (!globalCache.pool || globalCache.url !== dbUrl) {
    if (globalCache.pool) {
      try {
        await globalCache.pool.end();
      } catch (e) {}
    }
    const sslOpt = resolveInitialSslConfig(dbUrl);
    globalCache.url = dbUrl;
    globalCache.sslMode = sslOpt;
    globalCache.schemaReady = false;
    globalCache.schemaPromise = null;
    globalCache.pool = createPgPool(dbUrl, sslOpt);
  }
  return globalCache.pool;
}

async function runWithPool(fn) {
  let pool = await getPgPool();
  try {
    return await fn(pool);
  } catch (err) {
    const envSsl = String(process.env.PG_SSL || "").trim().toLowerCase();
    const sslLockedRequired = envSsl === "true" || envSsl === "1" || envSsl === "require";
    const code = String(err?.code || "").toUpperCase();
    const msg = String(err?.message || "").toLowerCase();
    const shouldRetryNoSsl =
      !sslLockedRequired &&
      globalCache.sslMode !== false &&
      (code === "ECONNRESET" ||
        msg.includes("does not support ssl") ||
        msg.includes("ssl is not enabled") ||
        msg.includes("wrong version number") ||
        msg.includes("econnreset") ||
        msg.includes("epipe") ||
        msg.includes("socket hang up") ||
        msg.includes("ssl") ||
        msg.includes("tls") ||
        msg.includes("certificate") ||
        msg.includes("connection terminated unexpectedly") ||
        (msg.includes("no pg_hba.conf entry") && msg.includes("no encryption")));
    if (shouldRetryNoSsl) {
      try {
        await pool.end();
      } catch (e) {}
      globalCache.sslMode = false;
      globalCache.pool = createPgPool(globalCache.url, false);
      return await fn(globalCache.pool);
    }
    throw err;
  }
}

const CBT_PG_SCHEMA_VERSION = "v4.45";

function loadPostgresSchemaSql() {
  return POSTGRES_SCHEMA_SQL;
}

export async function ensurePgSchemaInitialized(forceRun = false) {
  if (!forceRun && globalCache.schemaReady) return { ok: true, alreadyReady: true };
  if (!forceRun && globalCache.schemaPromise) return globalCache.schemaPromise;

  const task = runWithPool(async (pool) => {
    if (!forceRun) {
      const checkRes = await pool.query(`
        SELECT
          to_regclass('public.cbt_exam_results') AS tbl_res,
          to_regclass('public.cbt_school_state') AS tbl_state,
          to_regclass('public.cbt_questions') AS tbl_q,
          to_regclass('public.cbt_student_sessions') AS tbl_sess,
          to_regclass('public.cbt_question_keys') AS tbl_keys,
          to_regclass('public.cbt_exam_tokens') AS tbl_tok,
          to_regprocedure('public.cbt_verify_exam_token(text,text,text)') AS fn_tok,
          to_regprocedure('public.cbt_migrate_and_remap_question_keys(text,text,boolean)') AS fn_mig
      `);
      const row = checkRes.rows?.[0] || {};
      if (
        row.tbl_res &&
        row.tbl_state &&
        row.tbl_q &&
        row.tbl_sess &&
        row.tbl_keys &&
        row.tbl_tok &&
        row.fn_tok &&
        row.fn_mig
      ) {
        const verRes = await pool
          .query(`SELECT value->>'version' AS ver FROM public.cbt_school_state WHERE key = '__cbt_schema_version' LIMIT 1`)
          .catch(() => null);
        if (verRes?.rows?.[0]?.ver === CBT_PG_SCHEMA_VERSION) {
          globalCache.schemaReady = true;
          return { ok: true, alreadyReady: true };
        }
      }
    }

    const client = await pool.connect();
    try {
      await client.query("SET search_path TO public");
      await client.query("SELECT pg_advisory_lock(8421001)");
      const schemaSql = loadPostgresSchemaSql();
      await client.query(schemaSql);
      const verifyRes = await client.query("SELECT to_regclass('public.cbt_exam_results') AS tbl_res");
      if (!verifyRes.rows?.[0]?.tbl_res) {
        throw new Error("Tabel public.cbt_exam_results gagal terbentuk setelah inisialisasi schema.");
      }
      globalCache.schemaReady = true;
      return { ok: true, initialized: true };
    } finally {
      try {
        await client.query("SELECT pg_advisory_unlock(8421001)");
      } catch (e) {}
      client.release();
    }
  }).finally(() => {
    globalCache.schemaPromise = null;
  });

  if (!forceRun) globalCache.schemaPromise = task;
  return task;
}

async function runTableQueryWithSchemaRetry(fn) {
  try {
    return await runWithPool(fn);
  } catch (err) {
    if (String(err?.code || "").toUpperCase() === "42P01") {
      globalCache.schemaReady = false;
      await ensurePgSchemaInitialized(true);
      return await runWithPool(fn);
    }
    throw err;
  }
}

function coerceScalarParam(val, colType) {
  if (val === undefined || val === null) return null;
  if (colType === "jsonb") {
    if (typeof val === "string") {
      try {
        JSON.parse(val);
        return val;
      } catch (e) {
        return JSON.stringify(val);
      }
    }
    return JSON.stringify(val);
  }
  if (colType === "integer") {
    const n = parseInt(String(val), 10);
    if (!Number.isFinite(n)) return null;
    return n;
  }
  if (colType === "boolean") {
    if (typeof val === "boolean") return val;
    const s = String(val).trim().toLowerCase();
    return s === "true" || s === "1" || s === "t";
  }
  return typeof val === "string" ? val : String(val);
}

function pgTypeCast(colType) {
  if (colType === "jsonb") return "::jsonb";
  if (colType === "integer") return "::integer";
  if (colType === "boolean") return "::boolean";
  if (colType === "timestamptz") return "::timestamptz";
  return "::text";
}

function parsePostgrestInList(rawInner) {
  const items = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < rawInner.length; i++) {
    const ch = rawInner[i];
    if (ch === '"') {
      if (inQuotes && rawInner[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      items.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.length > 0 || rawInner.endsWith(",")) {
    items.push(cur);
  }
  return items;
}

function buildWhereClause(table, searchParams, values) {
  const schema = TABLE_SCHEMAS[table];
  const clauses = [];

  for (const [key, rawExpr] of searchParams.entries()) {
    if (RESERVED_QUERY_KEYS.has(key)) continue;
    const colType = schema.cols[key];
    if (!colType) {
      const err = new Error(`column ${table}.${key} does not exist`);
      err.pgCode = "42703";
      err.httpStatus = 400;
      throw err;
    }
    const expr = String(rawExpr || "");
    const colIdent = `"${key}"`;

    if (expr.startsWith("eq.")) {
      const v = coerceScalarParam(expr.slice(3), colType);
      values.push(v);
      clauses.push(`${colIdent} = $${values.length}${pgTypeCast(colType)}`);
    } else if (expr.startsWith("neq.")) {
      const v = coerceScalarParam(expr.slice(4), colType);
      values.push(v);
      clauses.push(`${colIdent} IS DISTINCT FROM $${values.length}${pgTypeCast(colType)}`);
    } else if (expr.startsWith("gt.")) {
      const v = coerceScalarParam(expr.slice(3), colType);
      values.push(v);
      clauses.push(`${colIdent} > $${values.length}${pgTypeCast(colType)}`);
    } else if (expr.startsWith("gte.")) {
      const v = coerceScalarParam(expr.slice(4), colType);
      values.push(v);
      clauses.push(`${colIdent} >= $${values.length}${pgTypeCast(colType)}`);
    } else if (expr.startsWith("lt.")) {
      const v = coerceScalarParam(expr.slice(3), colType);
      values.push(v);
      clauses.push(`${colIdent} < $${values.length}${pgTypeCast(colType)}`);
    } else if (expr.startsWith("lte.")) {
      const v = coerceScalarParam(expr.slice(4), colType);
      values.push(v);
      clauses.push(`${colIdent} <= $${values.length}${pgTypeCast(colType)}`);
    } else if (expr === "is.null") {
      clauses.push(`${colIdent} IS NULL`);
    } else if (expr === "is.true") {
      clauses.push(`${colIdent} IS TRUE`);
    } else if (expr === "is.false") {
      clauses.push(`${colIdent} IS FALSE`);
    } else if (expr.startsWith("in.(") && expr.endsWith(")")) {
      const inner = expr.slice(4, -1);
      const rawItems = inner.trim() === "" ? [] : parsePostgrestInList(inner);
      if (rawItems.length === 0) {
        clauses.push("FALSE");
      } else {
        const coerced = rawItems.map((x) => coerceScalarParam(x, colType));
        values.push(coerced);
        const arrCast = colType === "integer" ? "::integer[]" : "::text[]";
        clauses.push(`${colIdent} = ANY($${values.length}${arrCast})`);
      }
    } else {
      const err = new Error(`Unsupported filter operator on ${key}: ${expr}`);
      err.httpStatus = 400;
      throw err;
    }
  }

  return clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
}

function buildSelectClause(table, selectRaw) {
  const schema = TABLE_SCHEMAS[table];
  const s = String(selectRaw || "*").trim();
  if (!s || s === "*") return { sql: "*", countOnlyMode: false };
  if (s === "count") return { sql: "1 AS _count_probe", countOnlyMode: true };

  const tokens = s.split(",").map((t) => t.trim()).filter(Boolean);
  const parts = [];
  for (const tok of tokens) {
    if (tok === "*") {
      parts.push("*");
      continue;
    }
    const jsonMatch = tok.match(/^([a-zA-Z0-9_]+):([a-zA-Z0-9_]+)->>([a-zA-Z0-9_]+)$/);
    if (jsonMatch) {
      const [, alias, jsonCol, jsonKey] = jsonMatch;
      if (schema.cols[jsonCol] !== "jsonb") {
        const err = new Error(`Column ${jsonCol} is not JSONB`);
        err.httpStatus = 400;
        throw err;
      }
      parts.push(`"${jsonCol}"->>'${jsonKey}' AS "${alias}"`);
      continue;
    }
    if (schema.cols[tok]) {
      parts.push(`"${tok}"`);
      continue;
    }
    const err = new Error(`Could not find column '${tok}' on '${table}'`);
    err.pgCode = "42703";
    err.httpStatus = 400;
    throw err;
  }

  return { sql: parts.join(", "), countOnlyMode: false };
}

function buildOrderClause(table, orderRaw) {
  const schema = TABLE_SCHEMAS[table];
  const raw = String(orderRaw || "").trim();
  if (!raw) return "";
  const parts = raw.split(",").map((t) => t.trim()).filter(Boolean);
  const clauses = [];
  for (const p of parts) {
    const segs = p.split(".");
    const col = segs[0];
    if (!schema.cols[col]) continue;
    let dir = "ASC";
    let nulls = "";
    for (let i = 1; i < segs.length; i++) {
      const flag = segs[i].toLowerCase();
      if (flag === "desc") dir = "DESC";
      else if (flag === "asc") dir = "ASC";
      else if (flag === "nullsfirst") nulls = " NULLS FIRST";
      else if (flag === "nullslast") nulls = " NULLS LAST";
    }
    clauses.push(`"${col}" ${dir}${nulls}`);
  }
  return clauses.length > 0 ? `ORDER BY ${clauses.join(", ")}` : "";
}

function parsePreferHeader(preferRaw) {
  const tokens = String(preferRaw || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return {
    countExact: tokens.includes("count=exact"),
    mergeDuplicates: tokens.includes("resolution=merge-duplicates"),
    ignoreDuplicates: tokens.includes("resolution=ignore-duplicates"),
    returnRep: tokens.includes("return=representation"),
  };
}

function parseRangeAndPagination(reqHeaders, searchParams) {
  let limit = null;
  let offset = 0;
  const rangeHdr = String(reqHeaders["range"] || "").trim();
  if (rangeHdr) {
    const m = rangeHdr.match(/^(\d+)-(\d+)$/);
    if (m) {
      const from = parseInt(m[1], 10);
      const to = parseInt(m[2], 10);
      if (Number.isFinite(from) && Number.isFinite(to) && to >= from) {
        offset = from;
        limit = to - from + 1;
      }
    }
  }
  if (searchParams.has("limit")) {
    const l = parseInt(searchParams.get("limit"), 10);
    if (Number.isFinite(l) && l >= 0) limit = l;
  }
  if (searchParams.has("offset")) {
    const o = parseInt(searchParams.get("offset"), 10);
    if (Number.isFinite(o) && o >= 0) offset = o;
  }
  return { limit, offset };
}

function formatPgError(err) {
  return {
    code: err?.pgCode || err?.code || "XX000",
    details: err?.detail || null,
    hint: err?.hint || null,
    message: err?.message || "PostgreSQL error",
  };
}

export async function verifyTeacherAdminPg(identifier, pin) {
  await ensurePgSchemaInitialized(false);
  return runWithPool(async (pool) => {
    const res = await pool.query(
      "SELECT public.cbt_verify_teacher_login($1::text, $2::text) AS result",
      [String(identifier || "").trim(), String(pin || "").trim()]
    );
    const data = res.rows?.[0]?.result || {};
    const role = String(data?.teacher?.role || data?.teacher?.id || "").toLowerCase();
    return {
      ok: Boolean(data.success && role === "admin"),
      data,
    };
  });
}

export async function handlePgRestRequest({
  method,
  pathname,
  search,
  headers,
  bodyBuffer,
  res,
}) {
  const cleanMethod = String(method || "GET").toUpperCase();
  const urlObj = new URL(pathname + (search || ""), "http://localhost");
  const searchParams = urlObj.searchParams;

  if (
    cleanMethod === "GET" &&
    (pathname === "/" || pathname === "/health" || pathname === "/__cbt-health" || pathname === "/__cbt-pg-health")
  ) {
    let stage = "connect";
    try {
      await runWithPool((pool) => pool.query("SELECT 1"));
      stage = "schema";
      await ensurePgSchemaInitialized(false);
      await runWithPool((pool) => pool.query('SELECT 1 FROM public."cbt_exam_results" LIMIT 1'));
      res.setHeader("Cache-Control", "no-store");
      res.status(200).json({
        ok: true,
        service: "cbt-vercel-postgres-backend",
        engine: "postgresql",
        hasDatabaseUrl: true,
        sslEnabled: Boolean(globalCache.sslMode),
        schemaReady: true,
      });
    } catch (err) {
      const code = String(err?.code || "").toUpperCase();
      const rawMsg = String(err?.message || "Connection error");
      let hintMsg = rawMsg;
      if (code === "ETIMEDOUT" || code === "ECONNREFUSED" || code === "EHOSTUNREACH" || rawMsg.toLowerCase().includes("timeout")) {
        hintMsg = `Server PostgreSQL tidak terjangkau (${code || "TIMEOUT"}). Pastikan akses publik / firewall port DB di VPSMurah mengizinkan koneksi dari Vercel dan host/port URI sudah benar.`;
      } else if (code === "ENOTFOUND") {
        hintMsg = `Host PostgreSQL tidak ditemukan (${code}). Periksa kembali Connection String pada CBT_DATABASE_URL di Vercel.`;
      } else if (code === "28P01" || rawMsg.toLowerCase().includes("password authentication failed")) {
        hintMsg = "Username atau password PostgreSQL pada CBT_DATABASE_URL di Vercel salah (kode 28P01).";
      } else if (code === "3D000" || rawMsg.toLowerCase().includes("does not exist")) {
        hintMsg = `Database/relasi belum tersedia atau tidak ditemukan (${code || "3D000"}: ${rawMsg}).`;
      } else if (code === "42501" || rawMsg.toLowerCase().includes("permission denied")) {
        hintMsg = `Hak akses user PostgreSQL pada schema public kurang (${code || "42501"}: ${rawMsg}). Jalankan: GRANT ALL ON SCHEMA public TO <user_db>; di VPSMurah.`;
      } else if (rawMsg.toLowerCase().includes("invalid url") || rawMsg.toLowerCase().includes("missing")) {
        hintMsg = "Format CBT_DATABASE_URL di Vercel tidak valid. Pastikan diawali postgresql://user:pass@host:port/dbname tanpa tanda kutip.";
      }
      res.setHeader("Cache-Control", "no-store");
      res.status(502).json({
        ok: false,
        engine: "postgresql",
        hasDatabaseUrl: true,
        stage,
        errorCode: code || null,
        message: `Gagal terhubung ke PostgreSQL (${stage}): ${hintMsg}`,
      });
    }
    return;
  }

  if (pathname === "/__cbt-pg-init") {
    try {
      const initRes = await ensurePgSchemaInitialized(true);
      res.setHeader("Cache-Control", "no-store");
      res.status(200).json({ ok: true, ...initRes });
    } catch (err) {
      res.setHeader("Cache-Control", "no-store");
      res.status(500).json({ ok: false, message: err?.message || "Gagal inisialisasi schema PostgreSQL." });
    }
    return;
  }

  if (pathname === "/__cbt-egress-stats" || pathname === "/__quota") {
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({
      billingWindow: "vpsmurah-postgres-v18",
      quotaBytes: 100 * 1024 * 1024 * 1024,
      quotaGB: 100,
      quotaMB: 102400,
      egressBytes: 0,
      savedBytes: 0,
      egressMB: 0,
      savedMB: 0,
      percentUsed: 0,
      warningThresholdPct: 70,
      criticalThresholdPct: 90,
      upstreamHits: 0,
      cacheHits: 0,
      cacheHitRatePct: 0,
      status: "OK",
      warningMessage: "",
      persistentBackend: "postgresql-v18-vpsmurah",
      topEndpoints: [],
      updatedAt: new Date().toISOString(),
    });
    return;
  }

  if (pathname === "/__cbt-pg-rescue") {
    res.setHeader("Cache-Control", "no-store");
    if (cleanMethod !== "POST") {
      res.status(405).json({ ok: false, message: "Gunakan metode POST untuk diagnostik/pemulihan PostgreSQL." });
      return;
    }
    let payload = {};
    try {
      const raw = bodyBuffer && bodyBuffer.length > 0 ? bodyBuffer.toString("utf8") : "{}";
      payload = JSON.parse(raw);
    } catch (e) {
      res.status(400).json({ ok: false, message: "Format JSON permintaan tidak valid." });
      return;
    }

    const identifier = String(payload?.identifier || "").trim();
    const pin = String(payload?.pin || "").trim();
    const action = String(payload?.action || "inspect").trim().toLowerCase();
    if (!identifier || !pin) {
      res.status(400).json({ ok: false, message: "Kredensial Super Admin wajib diisi." });
      return;
    }

    try {
      await ensurePgSchemaInitialized(false);
      const auth = await verifyTeacherAdminPg(identifier, pin);
      if (!auth || !auth.ok) {
        res.status(403).json({
          ok: false,
          message:
            "Verifikasi Super Admin ke PostgreSQL ditolak. Pastikan NIP/Username & PIN Admin sesuai data PostgreSQL saat ini (jika tabel guru ter-reset ke bawaan, login menggunakan PIN bawaan 'admin123').",
        });
        return;
      }

      if (action === "inspect") {
        const report = await runWithPool(async (pool) => {
          const [stateRows, qCountRes, qSubRes, keysRes, tokRes, sessRes, resBreakdown, fbStateKeys, rosterProbe] =
            await Promise.all([
              pool.query(`
                SELECT
                  key,
                  updated_at,
                  jsonb_typeof(value) AS val_type,
                  CASE WHEN jsonb_typeof(value) = 'array' THEN jsonb_array_length(value) ELSE NULL END AS arr_len
                FROM public.cbt_school_state
                ORDER BY key ASC
              `),
              pool.query(`SELECT COUNT(*)::integer AS total, MAX(updated_at) AS max_updated FROM public.cbt_questions`),
              pool.query(`SELECT COALESCE(subject, '-') AS subject, COUNT(*)::integer AS cnt FROM public.cbt_questions GROUP BY subject ORDER BY cnt DESC, subject ASC`),
              pool.query(`SELECT COUNT(*)::integer AS total FROM public.cbt_question_keys`),
              pool.query(`SELECT COUNT(*)::integer AS total FROM public.cbt_exam_tokens`),
              pool.query(`SELECT COUNT(*)::integer AS total FROM public.cbt_student_sessions`),
              pool.query(`
                SELECT
                  COUNT(*) FILTER (WHERE student_nisn NOT IN ('__CBT_STATE__', '__CBT_QUESTION_ROW__') AND exam_title <> '__CBT_LIVE_SESSION__')::integer AS real_results,
                  COUNT(*) FILTER (WHERE student_nisn = '__CBT_STATE__')::integer AS fallback_state_rows,
                  COUNT(*) FILTER (WHERE student_nisn = '__CBT_QUESTION_ROW__')::integer AS fallback_question_rows,
                  COUNT(*) FILTER (WHERE exam_title = '__CBT_LIVE_SESSION__')::integer AS fallback_session_rows
                FROM public.cbt_exam_results
              `),
              pool.query(`SELECT student_name AS key, completed_at FROM public.cbt_exam_results WHERE student_nisn = '__CBT_STATE__' ORDER BY id DESC`),
              pool.query(`SELECT key, value FROM public.cbt_school_state WHERE key IN ('cbt_teachers_list', 'cbt_students_list', 'cbt_school_config', 'cbt_config')`),
            ]);

          let sampleStudentsLikely = false;
          let studentsCount = 0;
          let teachersCount = 0;
          let schoolName = "";
          let hasKop = false;
          let examTitle = "";

          (rosterProbe.rows || []).forEach((r) => {
            if (r.key === "cbt_students_list" && Array.isArray(r.value)) {
              studentsCount = r.value.length;
              sampleStudentsLikely =
                studentsCount > 0 &&
                studentsCount <= 15 &&
                r.value.every((st) => /^00812345\d{2}$/.test(String(st?.nisn || "").trim()));
            } else if (r.key === "cbt_teachers_list" && Array.isArray(r.value)) {
              teachersCount = r.value.length;
            } else if (r.key === "cbt_school_config" && r.value && typeof r.value === "object") {
              schoolName = String(r.value.schoolName || "");
              hasKop = Boolean(r.value.kopSuratImage || r.value.logoLeft);
            } else if (r.key === "cbt_config" && r.value && typeof r.value === "object") {
              examTitle = String(r.value.examTitle || "");
            }
          });

          return {
            stateEntries: stateRows.rows || [],
            questionsTotal: qCountRes.rows?.[0]?.total ?? 0,
            questionsUpdatedAt: qCountRes.rows?.[0]?.max_updated || null,
            questionsBySubject: qSubRes.rows || [],
            questionKeysTotal: keysRes.rows?.[0]?.total ?? 0,
            examTokensTotal: tokRes.rows?.[0]?.total ?? 0,
            studentSessionsTotal: sessRes.rows?.[0]?.total ?? 0,
            resultsBreakdown: resBreakdown.rows?.[0] || {},
            fallbackStateKeys: fbStateKeys.rows || [],
            summary: {
              studentsCount,
              sampleStudentsLikely,
              teachersCount,
              schoolName,
              hasKop,
              examTitle,
            },
          };
        });

        res.status(200).json({ ok: true, action: "inspect", report });
        return;
      }

      if (action === "recover_questions_and_fallback") {
        const recovered = await runWithPool(async (pool) => {
          const [qJoinRes, fbQRes, fbStateRes] = await Promise.all([
            pool.query(`
              SELECT
                q.question_key,
                q.updated_at,
                q.raw_data,
                k.q_type AS key_type,
                k.correct_answer AS key_correct_answer,
                k.statements AS key_statements
              FROM public.cbt_questions q
              LEFT JOIN public.cbt_question_keys k ON k.question_key = q.question_key
              ORDER BY q.updated_at ASC NULLS LAST, q.question_key ASC
            `),
            pool.query(`
              SELECT exam_title AS question_key, completed_at, raw_data
              FROM public.cbt_exam_results
              WHERE student_nisn = '__CBT_QUESTION_ROW__'
              ORDER BY id ASC
            `),
            pool.query(`
              SELECT student_name AS key, completed_at, raw_data
              FROM public.cbt_exam_results
              WHERE student_nisn = '__CBT_STATE__'
              ORDER BY id DESC
            `),
          ]);

          const qMap = new Map();
          (qJoinRes.rows || []).forEach((row) => {
            if (!row || !row.raw_data || typeof row.raw_data !== "object") return;
            const qObj = { ...row.raw_data };
            if (qObj.id === undefined || qObj.id === null) qObj.id = row.question_key;
            if (!qObj.updatedAt && row.updated_at) qObj.updatedAt = row.updated_at;
            if (row.key_correct_answer !== null && row.key_correct_answer !== undefined) {
              qObj.correctAnswer = row.key_correct_answer;
            }
            if (Array.isArray(row.key_statements) && row.key_statements.length > 0) {
              qObj.statements = row.key_statements;
            }
            qMap.set(String(qObj.id), qObj);
          });

          (fbQRes.rows || []).forEach((row) => {
            if (!row || !row.raw_data || typeof row.raw_data !== "object") return;
            const qObj = { ...row.raw_data };
            if (qObj.id === undefined || qObj.id === null) qObj.id = row.question_key;
            if (!qMap.has(String(qObj.id))) {
              qMap.set(String(qObj.id), qObj);
            }
          });

          const fallbackState = {};
          (fbStateRes.rows || []).forEach((row) => {
            if (row && row.key && row.raw_data !== undefined && fallbackState[row.key] === undefined) {
              fallbackState[row.key] = row.raw_data;
            }
          });

          return {
            questions: Array.from(qMap.values()),
            fallbackState,
          };
        });

        res.status(200).json({
          ok: true,
          action: "recover_questions_and_fallback",
          questionsCount: recovered.questions.length,
          fallbackStateKeys: Object.keys(recovered.fallbackState),
          ...recovered,
        });
        return;
      }

      if (action === "repair_question_keys_mirror") {
        const remapRes = await runWithPool(async (pool) => {
          const r = await pool.query("SELECT public.cbt_migrate_and_remap_question_keys_internal(false) AS result");
          return r.rows?.[0]?.result || { success: true };
        });
        res.status(200).json({ ok: true, action: "repair_question_keys_mirror", result: remapRes });
        return;
      }

      res.status(400).json({ ok: false, message: "Aksi pemulihan PostgreSQL tidak dikenal." });
    } catch (err) {
      res.status(500).json({ ok: false, message: err?.message || "Gagal memproses diagnostik PostgreSQL." });
    }
    return;
  }

  try {
    await ensurePgSchemaInitialized(false);
  } catch (initErr) {
    res.setHeader("Cache-Control", "no-store");
    res.status(500).json(formatPgError(initErr));
    return;
  }

  // 1) RPC Routes: /rest/v1/rpc/<fnName>
  const rpcMatch = pathname.match(/^\/rest\/v1\/rpc\/([a-zA-Z0-9_]+)$/);
  if (rpcMatch) {
    const fnName = rpcMatch[1];
    const argSpecs = RPC_DEFS[fnName];
    if (!argSpecs) {
      res.setHeader("Cache-Control", "no-store");
      res.status(404).json({
        code: "PGRST202",
        message: `Could not find the function public.${fnName} in the schema cache`,
      });
      return;
    }

    let paramsObj = {};
    if (cleanMethod === "GET") {
      for (const [k, v] of searchParams.entries()) {
        paramsObj[k] = v;
      }
    } else if (bodyBuffer && bodyBuffer.length > 0) {
      try {
        paramsObj = JSON.parse(bodyBuffer.toString("utf8") || "{}");
      } catch (e) {
        res.setHeader("Cache-Control", "no-store");
        res.status(400).json({ code: "PGRST102", message: "Invalid JSON body" });
        return;
      }
    }

    const sqlArgs = [];
    const placeholders = [];
    argSpecs.forEach((spec, idx) => {
      const hasArg = Object.prototype.hasOwnProperty.call(paramsObj, spec.name);
      const rawVal = hasArg ? paramsObj[spec.name] : spec.defaultVal;
      sqlArgs.push(coerceScalarParam(rawVal, spec.type));
      placeholders.push(`$${idx + 1}${pgTypeCast(spec.type)}`);
    });

    try {
      const rpcSql = `SELECT public."${fnName}"(${placeholders.join(", ")}) AS result`;
      const queryRes = await runWithPool((pool) => pool.query(rpcSql, sqlArgs));
      const result = queryRes.rows?.[0]?.result ?? null;
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Type", "application/json");
      res.status(200).send(JSON.stringify(result));
    } catch (err) {
      res.setHeader("Cache-Control", "no-store");
      res.status(400).json(formatPgError(err));
    }
    return;
  }

  // 2) Table REST Routes: /rest/v1/<table>
  const tblMatch = pathname.match(/^\/rest\/v1\/([a-zA-Z0-9_]+)$/);
  if (!tblMatch) {
    res.setHeader("Cache-Control", "no-store");
    res.status(404).json({ message: "Not found: " + pathname });
    return;
  }

  const table = tblMatch[1];
  if (LOCKED_TABLES.has(table)) {
    res.setHeader("Cache-Control", "no-store");
    res.status(403).json({
      code: "42501",
      message: `permission denied for table ${table}`,
    });
    return;
  }

  const schema = TABLE_SCHEMAS[table];
  if (!schema) {
    res.setHeader("Cache-Control", "no-store");
    res.status(404).json({
      code: "PGRST205",
      message: `Could not find the table 'public.${table}' in the schema cache`,
    });
    return;
  }

  const prefer = parsePreferHeader(headers["prefer"]);
  const acceptHdr = String(headers["accept"] || "").toLowerCase();
  const wantsSingle = acceptHdr.includes("application/vnd.pgrst.object+json");

  if (cleanMethod === "GET" || cleanMethod === "HEAD") {
    try {
      const values = [];
      const whereSql = buildWhereClause(table, searchParams, values);
      const { sql: selectSql, countOnlyMode } = buildSelectClause(table, searchParams.get("select"));
      const orderSql = buildOrderClause(table, searchParams.get("order"));
      const { limit, offset } = parseRangeAndPagination(headers, searchParams);

      let totalCount = null;
      if (prefer.countExact || cleanMethod === "HEAD") {
        const countRes = await runTableQueryWithSchemaRetry((pool) =>
          pool.query(`SELECT COUNT(*)::integer AS cnt FROM public."${table}" ${whereSql}`, values)
        );
        totalCount = countRes.rows?.[0]?.cnt ?? 0;
      }

      if (cleanMethod === "HEAD") {
        res.setHeader("Content-Range", `*/${totalCount ?? 0}`);
        res.setHeader("Cache-Control", "no-store");
        res.status(200).end();
        return;
      }

      const dataValues = [...values];
      let limitSql = "";
      if (limit !== null) {
        dataValues.push(limit);
        limitSql += ` LIMIT $${dataValues.length}`;
      }
      if (offset > 0) {
        dataValues.push(offset);
        limitSql += ` OFFSET $${dataValues.length}`;
      }

      let rows = [];
      if (countOnlyMode) {
        rows = [{ count: totalCount ?? 0 }];
      } else {
        const querySql = `SELECT ${selectSql} FROM public."${table}" ${whereSql} ${orderSql}${limitSql}`;
        const qRes = await runTableQueryWithSchemaRetry((pool) => pool.query(querySql, dataValues));
        rows = qRes.rows || [];
      }

      if (totalCount !== null) {
        if (rows.length > 0) {
          res.setHeader("Content-Range", `${offset}-${offset + rows.length - 1}/${totalCount}`);
        } else {
          res.setHeader("Content-Range", `*/${totalCount}`);
        }
      }

      const bypass =
        headers["x-cbt-bypass-cache"] === "1" ||
        String(headers["cache-control"] || "").toLowerCase().includes("no-cache");
      const isCacheable = !bypass && table === "cbt_questions";
      if (isCacheable) {
        res.setHeader("Cache-Control", "public, s-maxage=60, stale-while-revalidate=120");
        res.setHeader("X-CBT-Cache", "VERCEL-CDN-EDGE");
      } else {
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("X-CBT-Cache", "BYPASS");
      }

      res.setHeader("Content-Type", "application/json");
      if (wantsSingle) {
        if (rows.length === 0) {
          res.status(406).json({ code: "PGRST116", message: "The result contains 0 rows" });
          return;
        }
        res.status(200).send(JSON.stringify(rows[0]));
        return;
      }
      res.status(200).send(JSON.stringify(rows));
    } catch (err) {
      res.setHeader("Cache-Control", "no-store");
      res.status(err?.httpStatus || 400).json(formatPgError(err));
    }
    return;
  }

  if (cleanMethod === "POST") {
    let bodyJson;
    try {
      const raw = bodyBuffer && bodyBuffer.length > 0 ? bodyBuffer.toString("utf8") : "{}";
      bodyJson = JSON.parse(raw);
    } catch (e) {
      res.setHeader("Cache-Control", "no-store");
      res.status(400).json({ code: "PGRST102", message: "Invalid JSON body" });
      return;
    }

    const rowList = Array.isArray(bodyJson) ? bodyJson : [bodyJson];
    if (rowList.length === 0) {
      res.setHeader("Cache-Control", "no-store");
      res.status(201).json(prefer.returnRep ? [] : "");
      return;
    }

    const conflictRaw = String(searchParams.get("on_conflict") || schema.pk).trim();
    const conflictCols = conflictRaw
      .split(",")
      .map((c) => c.trim())
      .filter((c) => Boolean(schema.cols[c]));
    if (conflictCols.length === 0) conflictCols.push(schema.pk);

    try {
      const returnedRows = await runTableQueryWithSchemaRetry(async (pool) => {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          const out = [];
          for (const item of rowList) {
            if (!item || typeof item !== "object") continue;
            const validCols = Object.keys(item).filter((k) => Boolean(schema.cols[k]));
            if (validCols.length === 0) continue;

            const placeholders = [];
            const vals = [];
            validCols.forEach((col) => {
              const colType = schema.cols[col];
              vals.push(coerceScalarParam(item[col], colType));
              placeholders.push(`$${vals.length}${pgTypeCast(colType)}`);
            });

            let conflictSql = "";
            if (prefer.mergeDuplicates) {
              const updateCols = validCols.filter((c) => !conflictCols.includes(c));
              const conflictTargets = conflictCols.map((c) => `"${c}"`).join(", ");
              if (updateCols.length > 0) {
                const setExpr = updateCols.map((c) => `"${c}" = EXCLUDED."${c}"`).join(", ");
                const sessionGuardSql =
                  table === "cbt_student_sessions"
                    ? ` WHERE COALESCE(public."cbt_student_sessions"."status", '') <> 'completed' OR COALESCE(EXCLUDED."status", '') = 'completed' OR COALESCE(EXCLUDED."attempt_number", 1) > COALESCE(public."cbt_student_sessions"."attempt_number", 1)`
                    : "";
                conflictSql = ` ON CONFLICT (${conflictTargets}) DO UPDATE SET ${setExpr}${sessionGuardSql}`;
              } else {
                conflictSql = ` ON CONFLICT (${conflictTargets}) DO NOTHING`;
              }
            } else if (prefer.ignoreDuplicates) {
              const conflictTargets = conflictCols.map((c) => `"${c}"`).join(", ");
              conflictSql = ` ON CONFLICT (${conflictTargets}) DO NOTHING`;
            }

            const retSql = prefer.returnRep ? " RETURNING *" : "";
            const insertSql = `INSERT INTO public."${table}" (${validCols.map((c) => `"${c}"`).join(", ")}) VALUES (${placeholders.join(", ")})${conflictSql}${retSql}`;
            const insRes = await client.query(insertSql, vals);
            if (prefer.returnRep && Array.isArray(insRes.rows)) {
              out.push(...insRes.rows);
            }
          }
          await client.query("COMMIT");
          return out;
        } catch (txErr) {
          try {
            await client.query("ROLLBACK");
          } catch (e) {}
          throw txErr;
        } finally {
          client.release();
        }
      });

      res.setHeader("Cache-Control", "no-store");
      if (prefer.returnRep) {
        res.setHeader("Content-Type", "application/json");
        res.status(201).send(JSON.stringify(wantsSingle ? returnedRows[0] || null : returnedRows));
      } else {
        res.status(201).end();
      }
    } catch (err) {
      res.setHeader("Cache-Control", "no-store");
      res.status(err?.httpStatus || 400).json(formatPgError(err));
    }
    return;
  }

  if (cleanMethod === "PATCH") {
    let bodyJson;
    try {
      const raw = bodyBuffer && bodyBuffer.length > 0 ? bodyBuffer.toString("utf8") : "{}";
      bodyJson = JSON.parse(raw);
    } catch (e) {
      res.setHeader("Cache-Control", "no-store");
      res.status(400).json({ code: "PGRST102", message: "Invalid JSON body" });
      return;
    }

    const patchCols = Object.keys(bodyJson || {}).filter((k) => Boolean(schema.cols[k]));
    if (patchCols.length === 0) {
      res.setHeader("Cache-Control", "no-store");
      res.status(204).end();
      return;
    }

    try {
      const values = [];
      const setParts = patchCols.map((col) => {
        const colType = schema.cols[col];
        values.push(coerceScalarParam(bodyJson[col], colType));
        return `"${col}" = $${values.length}${pgTypeCast(colType)}`;
      });
      const whereSql = buildWhereClause(table, searchParams, values);
      const retSql = prefer.returnRep ? " RETURNING *" : "";
      const sql = `UPDATE public."${table}" SET ${setParts.join(", ")} ${whereSql}${retSql}`;
      const updRes = await runTableQueryWithSchemaRetry((pool) => pool.query(sql, values));
      res.setHeader("Cache-Control", "no-store");
      if (prefer.returnRep) {
        res.setHeader("Content-Type", "application/json");
        res.status(200).send(JSON.stringify(updRes.rows || []));
      } else {
        res.status(204).end();
      }
    } catch (err) {
      res.setHeader("Cache-Control", "no-store");
      res.status(err?.httpStatus || 400).json(formatPgError(err));
    }
    return;
  }

  if (cleanMethod === "DELETE") {
    try {
      const values = [];
      const whereSql = buildWhereClause(table, searchParams, values);
      const retSql = prefer.returnRep ? " RETURNING *" : "";
      const delSql = `DELETE FROM public."${table}" ${whereSql}${retSql}`;
      const delRes = await runTableQueryWithSchemaRetry((pool) => pool.query(delSql, values));
      res.setHeader("Cache-Control", "no-store");
      if (prefer.returnRep) {
        res.setHeader("Content-Type", "application/json");
        res.status(200).send(JSON.stringify(delRes.rows || []));
      } else {
        res.status(204).end();
      }
    } catch (err) {
      res.setHeader("Cache-Control", "no-store");
      res.status(err?.httpStatus || 400).json(formatPgError(err));
    }
    return;
  }

  res.setHeader("Cache-Control", "no-store");
  res.status(405).json({ message: "Method not allowed" });
}
