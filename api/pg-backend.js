import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { Pool, Client as PgClient } from "pg";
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

const PUBLIC_STATE_KEYS = new Set([
  "cbt_config",
  "cbt_school_config",
  "cbt_exam_schedules",
  "cbt_questions_migrated_v1",
]);

const INTERNAL_BLOCKED_STATE_KEYS = new Set(["__cbt_auth_secret", "__cbt_schema_version"]);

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

const RESERVED_QUERY_KEYS = new Set([
  "select",
  "order",
  "limit",
  "offset",
  "on_conflict",
  "columns",
  "__proxy_path",
  "path",
]);

const AUTH_SESSION_COOKIE = "cbt_session_v1";
const AUTH_SESSION_TTL_SEC = 12 * 60 * 60; // 12 jam
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000; // 10 menit
const RATE_LIMIT_MAX_FAILURES = 8;
const HINT_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const HINT_RATE_LIMIT_MAX_REQUESTS = 400;

const globalCache = globalThis.__cbtPgState || {
  url: "",
  pool: null,
  sslMode: null,
  schemaReady: false,
  schemaPromise: null,
  authSecret: "",
  authSecretPromise: null,
  failedAuthBuckets: new Map(),
  hintLookupBuckets: new Map(),
  staffCache: { at: 0, teachers: null },
  realtimeEmitter: new EventEmitter(),
  pgListenerClient: null,
  pgListenerConnecting: false,
  pgListenerRetryTimer: null,
};
if (!globalCache.failedAuthBuckets) globalCache.failedAuthBuckets = new Map();
if (!globalCache.hintLookupBuckets) globalCache.hintLookupBuckets = new Map();
if (!globalCache.staffCache) globalCache.staffCache = { at: 0, teachers: null };
if (!globalCache.realtimeEmitter) globalCache.realtimeEmitter = new EventEmitter();
globalCache.realtimeEmitter.setMaxListeners(500);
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
  const maxConnections =
    Number.isFinite(envMax) && envMax > 0
      ? Math.min(30, envMax)
      : isServerless
      ? 4
      : 15;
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

const CBT_PG_SCHEMA_VERSION = "v4.53";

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
          to_regprocedure('public.cbt_migrate_and_remap_question_keys(text,text,boolean)') AS fn_mig,
          to_regprocedure('public.cbt_reset_student_attempt_by_staff(text,text,text)') AS fn_reset,
          to_regprocedure('public.cbt_notify_realtime_event()') AS fn_notify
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
        row.fn_mig &&
        row.fn_reset &&
        row.fn_notify
      ) {
        const verRes = await pool
          .query(
            `SELECT value->>'version' AS ver FROM public.cbt_school_state WHERE key = '__cbt_schema_version' LIMIT 1`
          )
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
      const verifyRes = await client.query(
        "SELECT to_regclass('public.cbt_exam_results') AS tbl_res"
      );
      if (!verifyRes.rows?.[0]?.tbl_res) {
        throw new Error(
          "Tabel public.cbt_exam_results gagal terbentuk setelah inisialisasi schema."
        );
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

// =========================================================================
// KEAMANAN: SECRET HMAC, TOKEN SESI, COOKIE HttpOnly & RATE LIMITER
// =========================================================================

async function getCbtAuthSecret() {
  const envSecret = String(process.env.CBT_AUTH_SECRET || "").trim();
  if (envSecret.length >= 16) {
    globalCache.authSecret = envSecret;
    return envSecret;
  }
  if (globalCache.authSecret && globalCache.authSecret.length >= 16) {
    return globalCache.authSecret;
  }
  if (globalCache.authSecretPromise) {
    return globalCache.authSecretPromise;
  }

  const task = (async () => {
    if (hasPgDatabase()) {
      try {
        await ensurePgSchemaInitialized(false);
        const existing = await runWithPool((pool) =>
          pool.query(
            `SELECT value->>'secret' AS secret FROM public.cbt_school_state WHERE key = '__cbt_auth_secret' LIMIT 1`
          )
        );
        let secretVal = String(existing.rows?.[0]?.secret || "").trim();
        if (secretVal.length < 32) {
          const generated = crypto.randomBytes(32).toString("hex");
          await runWithPool((pool) =>
            pool.query(
              `INSERT INTO public.cbt_school_state (key, value, updated_at)
               VALUES ('__cbt_auth_secret', jsonb_build_object('secret', $1::text), NOW())
               ON CONFLICT (key) DO NOTHING`,
              [generated]
            )
          );
          const reread = await runWithPool((pool) =>
            pool.query(
              `SELECT value->>'secret' AS secret FROM public.cbt_school_state WHERE key = '__cbt_auth_secret' LIMIT 1`
            )
          );
          secretVal = String(reread.rows?.[0]?.secret || generated).trim();
        }
        globalCache.authSecret = secretVal;
        return secretVal;
      } catch (e) {}
    }
    if (!globalCache.authSecret) {
      globalCache.authSecret = crypto.randomBytes(32).toString("hex");
    }
    return globalCache.authSecret;
  })().finally(() => {
    globalCache.authSecretPromise = null;
  });

  globalCache.authSecretPromise = task;
  return task;
}

function toBase64Url(input) {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function fromBase64Url(str) {
  const padded = String(str || "")
    .replace(/-/g, "+")
    .replace(/_/g, "/");
  return Buffer.from(padded, "base64").toString("utf8");
}

function signTokenWithSecret(payloadObj, secret) {
  const nowSec = Math.floor(Date.now() / 1000);
  const fullPayload = {
    role: String(payloadObj?.role || "").toLowerCase(),
    actorId: String(payloadObj?.actorId || "").trim(),
    actorName: String(payloadObj?.actorName || "").trim(),
    className: String(payloadObj?.className || "").trim(),
    examRoom: String(payloadObj?.examRoom || "").trim(),
    iat: nowSec,
    exp: nowSec + AUTH_SESSION_TTL_SEC,
  };
  const payloadB64 = toBase64Url(JSON.stringify(fullPayload));
  const sigB64 = toBase64Url(
    crypto.createHmac("sha256", secret).update(payloadB64).digest()
  );
  return `${payloadB64}.${sigB64}`;
}

function verifyTokenWithSecret(token, secret) {
  if (!token || !secret) return null;
  const raw = String(token).trim();
  const dotIdx = raw.indexOf(".");
  if (dotIdx <= 0 || dotIdx === raw.length - 1) return null;
  const payloadB64 = raw.slice(0, dotIdx);
  const sigB64 = raw.slice(dotIdx + 1);
  if (!payloadB64 || !sigB64 || sigB64.includes(".")) return null;

  const expectedSig = toBase64Url(
    crypto.createHmac("sha256", secret).update(payloadB64).digest()
  );
  const bufA = Buffer.from(sigB64, "utf8");
  const bufB = Buffer.from(expectedSig, "utf8");
  if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
    return null;
  }

  try {
    const decoded = JSON.parse(fromBase64Url(payloadB64));
    const role = String(decoded?.role || "").toLowerCase();
    const actorId = String(decoded?.actorId || "").trim();
    const exp = Number(decoded?.exp || 0);
    if (!["admin", "guru", "pengawas", "student"].includes(role) || !actorId) {
      return null;
    }
    if (!Number.isFinite(exp) || exp <= Math.floor(Date.now() / 1000)) {
      return null;
    }
    return {
      role,
      actorId,
      actorName: String(decoded?.actorName || "").trim(),
      className: String(decoded?.className || "").trim(),
      examRoom: String(decoded?.examRoom || "").trim(),
      exp,
    };
  } catch (e) {
    return null;
  }
}

function parseCookieHeader(cookieHeaderRaw) {
  const map = new Map();
  const raw = String(cookieHeaderRaw || "");
  if (!raw) return map;
  raw.split(";").forEach((part) => {
    const eq = part.indexOf("=");
    if (eq <= 0) return;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (!k) return;
    try {
      map.set(k, decodeURIComponent(v));
    } catch (e) {
      map.set(k, v);
    }
  });
  return map;
}

export async function resolveVerifiedSessionFromHeaders(headers = {}) {
  const hdrSession = String(headers["x-cbt-session"] || "").trim();
  const cookies = parseCookieHeader(headers["cookie"]);
  const cookieSession = String(cookies.get(AUTH_SESSION_COOKIE) || "").trim();
  const token = hdrSession || cookieSession;
  if (!token) {
    return { session: null, viaCookie: false };
  }
  const secret = await getCbtAuthSecret();
  const session = verifyTokenWithSecret(token, secret);
  return {
    session,
    viaCookie: Boolean(!hdrSession && cookieSession && session),
  };
}

function isRequestHttps(headers = {}) {
  const xfProto = String(headers["x-forwarded-proto"] || "").toLowerCase();
  if (xfProto.includes("https")) return true;
  const origin = String(headers["origin"] || "").toLowerCase();
  if (origin.startsWith("https://")) return true;
  const referer = String(headers["referer"] || "").toLowerCase();
  if (referer.startsWith("https://")) return true;
  return false;
}

function buildSessionCookieHeader(headers, token, maxAgeSec = AUTH_SESSION_TTL_SEC) {
  const https = isRequestHttps(headers);
  const val = encodeURIComponent(String(token || ""));
  const base = `${AUTH_SESSION_COOKIE}=${val}; HttpOnly; Path=/; Max-Age=${maxAgeSec}`;
  if (https) {
    return `${base}; SameSite=None; Secure; Partitioned`;
  }
  return `${base}; SameSite=Lax`;
}

function appendSetCookie(res, cookieStr) {
  const prev = res.getHeader("Set-Cookie");
  if (!prev) {
    res.setHeader("Set-Cookie", cookieStr);
  } else if (Array.isArray(prev)) {
    res.setHeader("Set-Cookie", [...prev, cookieStr]);
  } else {
    res.setHeader("Set-Cookie", [String(prev), cookieStr]);
  }
}

export function getClientIp(headers = {}, reqSocket = null) {
  const xff = String(headers["x-forwarded-for"] || "").trim();
  let ip = xff ? xff.split(",")[0].trim() : "";
  if (!ip) ip = String(headers["x-real-ip"] || "").trim();
  if (!ip && reqSocket && reqSocket.remoteAddress) {
    ip = String(reqSocket.remoteAddress).trim();
  }
  return ip.replace(/^::ffff:/, "") || "127.0.0.1";
}

function normalizeRateLimitKey(ip, identifier = "*") {
  return `${String(ip || "127.0.0.1").trim()}::${String(identifier || "*").trim().toLowerCase()}`;
}

export function checkAuthRateLimit(ip, identifier = "*") {
  const key = normalizeRateLimitKey(ip, identifier);
  const now = Date.now();
  const entry = globalCache.failedAuthBuckets.get(key);
  if (!entry) return { limited: false, retryAfterSec: 0 };
  if (entry.resetAt <= now) {
    globalCache.failedAuthBuckets.delete(key);
    return { limited: false, retryAfterSec: 0 };
  }
  if (entry.count >= RATE_LIMIT_MAX_FAILURES) {
    return {
      limited: true,
      retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }
  return { limited: false, retryAfterSec: 0 };
}

export function recordAuthFailure(ip, identifier = "*") {
  const now = Date.now();
  if (globalCache.failedAuthBuckets.size > 4000) {
    for (const [k, v] of globalCache.failedAuthBuckets.entries()) {
      if (!v || v.resetAt <= now) globalCache.failedAuthBuckets.delete(k);
    }
  }
  const key = normalizeRateLimitKey(ip, identifier);
  const cur = globalCache.failedAuthBuckets.get(key);
  if (!cur || cur.resetAt <= now) {
    globalCache.failedAuthBuckets.set(key, {
      count: 1,
      resetAt: now + RATE_LIMIT_WINDOW_MS,
    });
  } else {
    cur.count += 1;
    globalCache.failedAuthBuckets.set(key, cur);
  }
}

export function clearAuthFailure(ip, identifier = "*") {
  const key = normalizeRateLimitKey(ip, identifier);
  globalCache.failedAuthBuckets.delete(key);
}

function checkAndRecordHintLookupRateLimit(ip) {
  const cleanIp = String(ip || "127.0.0.1").trim() || "127.0.0.1";
  const now = Date.now();
  if (globalCache.hintLookupBuckets.size > 4000) {
    for (const [k, v] of globalCache.hintLookupBuckets.entries()) {
      if (!v || v.resetAt <= now) globalCache.hintLookupBuckets.delete(k);
    }
  }
  const cur = globalCache.hintLookupBuckets.get(cleanIp);
  if (!cur || cur.resetAt <= now) {
    globalCache.hintLookupBuckets.set(cleanIp, {
      count: 1,
      resetAt: now + HINT_RATE_LIMIT_WINDOW_MS,
    });
    return { limited: false, retryAfterSec: 0 };
  }
  if (cur.count >= HINT_RATE_LIMIT_MAX_REQUESTS) {
    return {
      limited: true,
      retryAfterSec: Math.max(1, Math.ceil((cur.resetAt - now) / 1000)),
    };
  }
  cur.count += 1;
  globalCache.hintLookupBuckets.set(cleanIp, cur);
  return { limited: false, retryAfterSec: 0 };
}

export function isAllowedCookieCsrfOrigin(headers = {}) {
  const origin = String(headers["origin"] || "").trim();
  const fetchSite = String(headers["sec-fetch-site"] || "").toLowerCase();
  const host = String(headers["x-forwarded-host"] || headers["host"] || "")
    .split(",")[0]
    .trim()
    .toLowerCase();

  if (origin) {
    try {
      const u = new URL(origin);
      if (host && u.host.toLowerCase() === host) return true;
      const allowRaw = String(process.env.CBT_ALLOWED_ORIGINS || "").trim();
      if (allowRaw) {
        const allowList = allowRaw
          .split(",")
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean);
        if (allowList.includes(origin.toLowerCase()) || allowList.includes(u.host.toLowerCase())) {
          return true;
        }
      }
      // Preview / localhost check when no explicit allowlist configured
      if (!host) return true;
      return false;
    } catch (e) {
      return false;
    }
  }
  if (fetchSite === "cross-site") return false;
  return true;
}

async function getTeachersRosterUncensored() {
  const now = Date.now();
  if (globalCache.staffCache.teachers && now - globalCache.staffCache.at < 5000) {
    return globalCache.staffCache.teachers;
  }
  const res = await runWithPool((pool) =>
    pool.query(`SELECT value FROM public.cbt_school_state WHERE key = 'cbt_teachers_list' LIMIT 1`)
  );
  const list = Array.isArray(res.rows?.[0]?.value) ? res.rows[0].value : null;
  globalCache.staffCache = { at: now, teachers: list };
  return list;
}

export async function refreshVerifiedStaffAccount(session) {
  if (!session || !["admin", "guru", "pengawas"].includes(session.role)) {
    return null;
  }
  try {
    const teachers = await getTeachersRosterUncensored();
    if (!Array.isArray(teachers) || teachers.length === 0) return null;
    const targetId = String(session.actorId || "").trim().toLowerCase();
    const targetRole = String(session.role || "").trim().toLowerCase();
    const getTeacherRole = (t) =>
      String((t && t.role) || (t && t.id === "admin" ? "admin" : "guru"))
        .trim()
        .toLowerCase();
    const matchesTarget = (t, requireRoleMatch) => {
      if (!t || typeof t !== "object") return false;
      if (requireRoleMatch && getTeacherRole(t) !== targetRole) return false;
      const tid = String(t.id || "").trim().toLowerCase();
      const tnip = String(t.nip || "").trim().toLowerCase();
      return (tid && tid === targetId) || (tnip && tnip === targetId);
    };
    const matched =
      teachers.find((t) => matchesTarget(t, true)) ||
      teachers.find((t) => matchesTarget(t, false));
    if (!matched) return null;
    const actualRole = getTeacherRole(matched);
    if (!["admin", "guru", "pengawas"].includes(actualRole)) return null;
    return {
      ...session,
      role: actualRole,
      actorName: String(matched.name || session.actorName || ""),
      teacher: {
        id: matched.id || matched.nip || session.actorId,
        name: matched.name || session.actorName,
        nip: matched.nip || "",
        role: actualRole,
        subject: matched.subject || "",
        classLevel: matched.classLevel || "",
        examRoom: matched.examRoom || "",
      },
    };
  } catch (e) {
    return null;
  }
}

async function isTeachersListSeeded() {
  try {
    const list = await getTeachersRosterUncensored();
    return Array.isArray(list) && list.length > 0;
  } catch (e) {
    return true;
  }
}

function sanitizeConfigObject(val) {
  if (!val || typeof val !== "object" || Array.isArray(val)) return val;
  const copy = { ...val };
  delete copy.examToken;
  delete copy.adminPin;
  delete copy.fallbackProxyUrl;
  return copy;
}

function sanitizeSchedulesArray(val) {
  if (!Array.isArray(val)) return val;
  return val.map((item) => {
    if (!item || typeof item !== "object") return item;
    const copy = { ...item };
    delete copy.token;
    return copy;
  });
}

function sanitizeTeachersArray(val) {
  if (!Array.isArray(val)) return [];
  return val.map((t) => {
    if (!t || typeof t !== "object") return t;
    const copy = { ...t };
    delete copy.pin;
    return copy;
  });
}

function sanitizeStudentsArray(val) {
  if (!Array.isArray(val)) return [];
  return val.map((s) => {
    if (!s || typeof s !== "object") return s;
    const copy = { ...s };
    delete copy.password;
    return copy;
  });
}

function sanitizeQuestionRawForStudent(raw) {
  if (!raw || typeof raw !== "object") return raw;
  const clean = { ...raw };
  delete clean.correctAnswer;
  if (Array.isArray(clean.statements)) {
    clean.statements = clean.statements.map((st) => {
      if (!st || typeof st !== "object") return st;
      return { id: st.id, text: st.text };
    });
  }
  return clean;
}

function sanitizeSchoolConfigForPublic(val) {
  if (!val || typeof val !== "object" || Array.isArray(val)) return val;
  const copy = { ...val };
  delete copy.kopSuratImage;
  delete copy.logoLeft;
  delete copy.logoRight;
  return copy;
}

function sanitizeStateRowForRole(row, role) {
  if (!row || typeof row !== "object") return null;
  const k = String(row.key || "");
  if (INTERNAL_BLOCKED_STATE_KEYS.has(k)) return null;

  if (role === "admin") {
    return row;
  }
  if (k === "cbt_config") {
    return { ...row, value: sanitizeConfigObject(row.value) };
  }
  if (k === "cbt_school_config") {
    const isStaff = role === "guru" || role === "pengawas";
    return isStaff ? row : { ...row, value: sanitizeSchoolConfigForPublic(row.value) };
  }
  if (k === "cbt_exam_schedules") {
    return { ...row, value: sanitizeSchedulesArray(row.value) };
  }
  if (PUBLIC_STATE_KEYS.has(k)) {
    return row;
  }
  if (k === "cbt_students_list" && (role === "guru" || role === "pengawas")) {
    return { ...row, value: sanitizeStudentsArray(row.value) };
  }
  if (k === "cbt_teachers_list" && role === "guru") {
    return { ...row, value: sanitizeTeachersArray(row.value) };
  }
  return null;
}

// =========================================================================
// REALTIME SSE & POSTGRES LISTEN/NOTIFY BRIDGE
// =========================================================================

export function emitCbtRealtimeEvent(evt) {
  if (!evt || typeof evt !== "object") return;
  try {
    globalCache.realtimeEmitter.emit("cbt_event", {
      ...evt,
      serverNowMs: Date.now(),
    });
  } catch (e) {}
}

function schedulePgListenerReconnect() {
  if (globalCache.pgListenerRetryTimer) return;
  globalCache.pgListenerRetryTimer = setTimeout(() => {
    globalCache.pgListenerRetryTimer = null;
    if (globalCache.realtimeEmitter.listenerCount("cbt_event") > 0) {
      ensurePgRealtimeListener().catch(() => {});
    }
  }, 3000);
}

async function ensurePgRealtimeListener() {
  if (!hasPgDatabase()) return false;
  if (globalCache.pgListenerClient) return true;
  if (globalCache.pgListenerConnecting) return true;

  globalCache.pgListenerConnecting = true;
  try {
    const dbUrl = getDatabaseUrl();
    const sslOpt = globalCache.sslMode !== null ? globalCache.sslMode : resolveInitialSslConfig(dbUrl);
    const client = new PgClient({
      connectionString: dbUrl,
      ssl: sslOpt,
      connectionTimeoutMillis: 10000,
    });
    client.on("notification", (msg) => {
      if (msg?.channel !== "cbt_realtime_events") return;
      let parsed = {};
      try {
        parsed = msg.payload ? JSON.parse(msg.payload) : {};
      } catch (e) {
        parsed = { table: "unknown" };
      }
      emitCbtRealtimeEvent(parsed);
    });
    client.on("error", () => {
      try {
        client.end().catch(() => {});
      } catch (e) {}
      if (globalCache.pgListenerClient === client) {
        globalCache.pgListenerClient = null;
      }
      schedulePgListenerReconnect();
    });
    client.on("end", () => {
      if (globalCache.pgListenerClient === client) {
        globalCache.pgListenerClient = null;
      }
      schedulePgListenerReconnect();
    });
    await client.connect();
    await client.query("SET search_path TO public");
    await client.query("LISTEN cbt_realtime_events");
    globalCache.pgListenerClient = client;
    return true;
  } catch (err) {
    schedulePgListenerReconnect();
    return false;
  } finally {
    globalCache.pgListenerConnecting = false;
  }
}

// =========================================================================
// HELPER QUERY POSTGREST / POSTGRESQL
// =========================================================================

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

function buildWhereClause(table, searchParams, values, forcedFilters = []) {
  const schema = TABLE_SCHEMAS[table];
  const clauses = [...forcedFilters];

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

  const tokens = s
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  const parts = [];
  for (const tok of tokens) {
    if (tok === "*") {
      parts.push("*");
      continue;
    }
    const jsonMatch = tok.match(/^([a-zA-Z0-9_]{1,64}):([a-zA-Z0-9_]{1,64})->>([a-zA-Z0-9_]{1,64})$/);
    if (jsonMatch) {
      const [, alias, jsonCol, jsonKey] = jsonMatch;
      if (schema.cols[jsonCol] !== "jsonb") {
        const err = new Error(`Column ${jsonCol} is not JSONB`);
        err.httpStatus = 400;
        throw err;
      }
      const safeJsonKey = jsonKey.replace(/'/g, "''");
      parts.push(`"${jsonCol}"->>'${safeJsonKey}' AS "${alias}"`);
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
  const parts = raw
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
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

function parseSessionTimeMsHelper(val) {
  if (!val) return 0;
  const n = Number(val);
  if (Number.isFinite(n) && n > 1e11) return n;
  const parsed = Date.parse(String(val));
  if (Number.isFinite(parsed) && parsed > 0) return parsed;
  const m = String(val).match(
    /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})(?:,\s*|\s+)(\d{1,2})[:.](\d{1,2})(?:[:.](\d{1,2}))?/
  );
  if (m) {
    const day = parseInt(m[1], 10);
    const mon = parseInt(m[2], 10) - 1;
    const yr = parseInt(m[3], 10);
    const hr = parseInt(m[4], 10);
    const mn = parseInt(m[5], 10);
    const sc = parseInt(m[6] || "0", 10);
    const ts = new Date(yr, mon, day, hr, mn, sc).getTime();
    return Number.isFinite(ts) ? ts : 0;
  }
  return 0;
}

export async function verifyTeacherAdminPg(identifier, pin, clientIp = "") {
  if (clientIp) {
    const rl = checkAuthRateLimit(clientIp, identifier || "admin_verify");
    if (rl.limited) {
      return {
        ok: false,
        rateLimited: true,
        retryAfterSec: rl.retryAfterSec,
        data: { success: false, message: `Terlalu banyak percobaan login. Coba lagi dalam ${rl.retryAfterSec} detik.` },
      };
    }
  }
  await ensurePgSchemaInitialized(false);
  const res = await runWithPool(async (pool) => {
    const qRes = await pool.query(
      "SELECT public.cbt_verify_teacher_login($1::text, $2::text) AS result",
      [String(identifier || "").trim(), String(pin || "").trim()]
    );
    const data = qRes.rows?.[0]?.result || {};
    const role = String(data?.teacher?.role || data?.teacher?.id || "").toLowerCase();
    return {
      ok: Boolean(data.success && role === "admin"),
      data,
    };
  });
  if (clientIp) {
    if (res.ok) clearAuthFailure(clientIp, identifier || "admin_verify");
    else if (!res.data?.not_seeded) recordAuthFailure(clientIp, identifier || "admin_verify");
  }
  return res;
}

export async function handlePgRestRequest({
  method,
  pathname,
  search,
  headers,
  bodyBuffer,
  res,
  req = null,
}) {
  const cleanMethod = String(method || "GET").toUpperCase();
  const urlObj = new URL(pathname + (search || ""), "http://localhost");
  const searchParams = urlObj.searchParams;
  const clientIp = getClientIp(headers, req?.socket || null);

  // 0a) Health Check
  if (
    cleanMethod === "GET" &&
    (pathname === "/" ||
      pathname === "/health" ||
      pathname === "/__cbt-health" ||
      pathname === "/__cbt-pg-health")
  ) {
    let stage = "connect";
    try {
      await runWithPool((pool) => pool.query("SELECT 1"));
      stage = "schema";
      await ensurePgSchemaInitialized(false);
      await runWithPool((pool) =>
        pool.query('SELECT 1 FROM public."cbt_exam_results" LIMIT 1')
      );
      res.setHeader("Cache-Control", "no-store");
      res.status(200).json({
        ok: true,
        service: "cbt-vercel-postgres-backend",
        engine: "postgresql",
        schemaVersion: CBT_PG_SCHEMA_VERSION,
        hasDatabaseUrl: true,
        sslEnabled: Boolean(globalCache.sslMode),
        schemaReady: true,
      });
    } catch (err) {
      const code = String(err?.code || "").toUpperCase();
      const rawMsg = String(err?.message || "Connection error");
      let hintMsg = rawMsg;
      if (
        code === "ETIMEDOUT" ||
        code === "ECONNREFUSED" ||
        code === "EHOSTUNREACH" ||
        rawMsg.toLowerCase().includes("timeout")
      ) {
        hintMsg = `Server PostgreSQL tidak terjangkau (${code || "TIMEOUT"}). Pastikan akses publik / firewall port DB di VPSMurah mengizinkan koneksi dari Vercel dan host/port URI sudah benar.`;
      } else if (code === "ENOTFOUND") {
        hintMsg = `Host PostgreSQL tidak ditemukan (${code}). Periksa kembali Connection String pada CBT_DATABASE_URL di Vercel.`;
      } else if (
        code === "28P01" ||
        rawMsg.toLowerCase().includes("password authentication failed")
      ) {
        hintMsg =
          "Username atau password PostgreSQL pada CBT_DATABASE_URL di Vercel salah (kode 28P01).";
      } else if (
        code === "3D000" ||
        rawMsg.toLowerCase().includes("does not exist")
      ) {
        hintMsg = `Database/relasi belum tersedia atau tidak ditemukan (${code || "3D000"}: ${rawMsg}).`;
      } else if (
        code === "42501" ||
        rawMsg.toLowerCase().includes("permission denied")
      ) {
        hintMsg = `Hak akses user PostgreSQL pada schema public kurang (${code || "42501"}: ${rawMsg}). Jalankan: GRANT ALL ON SCHEMA public TO <user_db>; di VPSMurah.`;
      } else if (
        rawMsg.toLowerCase().includes("invalid url") ||
        rawMsg.toLowerCase().includes("missing")
      ) {
        hintMsg =
          "Format CBT_DATABASE_URL di Vercel tidak valid. Pastikan diawali postgresql://user:pass@host:port/dbname tanpa tanda kutip.";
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

  // 0b) Stats Proxy Legacy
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

  // 0c) Auth Me & Logout
  if (pathname === "/__cbt-auth-me" && cleanMethod === "GET") {
    res.setHeader("Cache-Control", "no-store");
    try {
      const { session } = await resolveVerifiedSessionFromHeaders(headers);
      if (!session) {
        res.status(200).json({ authenticated: false, role: null, actor: null });
        return;
      }
      if (session.role === "student") {
        res.status(200).json({
          authenticated: true,
          role: "student",
          actor: {
            nisn: session.actorId,
            name: session.actorName,
            class: session.className,
            examRoom: session.examRoom,
          },
        });
        return;
      }
      const staff = await refreshVerifiedStaffAccount(session);
      if (!staff) {
        res.status(200).json({ authenticated: false, role: null, actor: null });
        return;
      }
      res.status(200).json({
        authenticated: true,
        role: staff.role,
        actor: staff.teacher,
      });
    } catch (e) {
      res.status(200).json({ authenticated: false, role: null, actor: null });
    }
    return;
  }

  if (pathname === "/__cbt-auth-logout" && cleanMethod === "POST") {
    res.setHeader("Cache-Control", "no-store");
    appendSetCookie(res, buildSessionCookieHeader(headers, "", 0));
    res.status(200).json({ ok: true });
    return;
  }

  // 0d) PG Schema Init (Hanya Admin Terverifikasi ATAU Setup Awal sebelum teachers seeded)
  if (pathname === "/__cbt-pg-init") {
    res.setHeader("Cache-Control", "no-store");
    try {
      const { session, viaCookie } = await resolveVerifiedSessionFromHeaders(headers);
      if (viaCookie && !isAllowedCookieCsrfOrigin(headers)) {
        res.status(403).json({ ok: false, message: "Origin permintaan tidak diizinkan." });
        return;
      }
      const seeded = await isTeachersListSeeded();
      if (seeded) {
        const staff = session ? await refreshVerifiedStaffAccount(session) : null;
        if (!staff || staff.role !== "admin") {
          res.status(403).json({
            ok: false,
            message: "Hanya Super Admin terautentikasi yang dapat menginisialisasi ulang schema PostgreSQL.",
          });
          return;
        }
      }
      const initRes = await ensurePgSchemaInitialized(true);
      res.status(200).json({ ok: true, ...initRes });
    } catch (err) {
      res.status(500).json({
        ok: false,
        message: err?.message || "Gagal inisialisasi schema PostgreSQL.",
      });
    }
    return;
  }

  // 0e) Riwayat Percobaan Siswa Tanpa Bocor Nilai/Jawaban (Siswa & Staf)
  if (pathname === "/__cbt-student-attempts" && cleanMethod === "GET") {
    res.setHeader("Cache-Control", "no-store");
    try {
      await ensurePgSchemaInitialized(false);
      const { session } = await resolveVerifiedSessionFromHeaders(headers);
      if (!session) {
        res.status(401).json({ success: false, message: "Sesi belum terautentikasi.", records: [] });
        return;
      }
      let targetNisn = "";
      if (session.role === "student") {
        targetNisn = session.actorId;
      } else {
        const staff = await refreshVerifiedStaffAccount(session);
        if (!staff) {
          res.status(403).json({ success: false, message: "Sesi staf tidak valid.", records: [] });
          return;
        }
        targetNisn = String(searchParams.get("nisn") || "").trim();
      }
      if (!targetNisn) {
        res.status(400).json({ success: false, message: "NISN wajib diisi.", records: [] });
        return;
      }
      const qRes = await runWithPool((pool) =>
        pool.query(
          `SELECT id, student_name, student_nisn, student_class, subject, completed_at, raw_data->>'id' AS record_id
           FROM public.cbt_exam_results
           WHERE UPPER(BTRIM(student_nisn)) = UPPER(BTRIM($1::text))
             AND student_nisn NOT IN ('__CBT_STATE__', '__CBT_QUESTION_ROW__')
             AND exam_title <> '__CBT_LIVE_SESSION__'
           ORDER BY id DESC`,
          [targetNisn]
        )
      );
      const records = (qRes.rows || []).map((r) => ({
        _cloudRowId: r.id,
        id: r.record_id || r.id,
        student: {
          name: r.student_name,
          nisn: r.student_nisn,
          class: r.student_class,
        },
        subject: r.subject,
        completedAt: r.completed_at,
      }));
      res.status(200).json({ success: true, records });
    } catch (err) {
      res.status(500).json({ success: false, message: err?.message || "Gagal memuat riwayat percobaan.", records: [] });
    }
    return;
  }

  // 0f) Beacon / Keepalive Hapus Status Login Saat Siswa Meninggalkan Halaman Konfirmasi
  if (pathname === "/__cbt-student-cancel-confirm" && cleanMethod === "POST") {
    res.setHeader("Cache-Control", "no-store");
    try {
      await ensurePgSchemaInitialized(false);
      const { session, viaCookie } = await resolveVerifiedSessionFromHeaders(headers);
      if (!session) {
        res.status(401).json({ ok: false, message: "Autentikasi diperlukan." });
        return;
      }
      if (viaCookie && !isAllowedCookieCsrfOrigin(headers)) {
        res.status(403).json({ ok: false, message: "Origin tidak diizinkan." });
        return;
      }
      let payload = {};
      try {
        const raw = bodyBuffer && bodyBuffer.length > 0 ? bodyBuffer.toString("utf8") : "{}";
        payload = JSON.parse(raw);
      } catch (e) {}

      let targetNisn = session.actorId;
      if (session.role !== "student") {
        const staff = await refreshVerifiedStaffAccount(session);
        if (!staff) {
          res.status(403).json({ ok: false, message: "Sesi staf tidak valid." });
          return;
        }
        targetNisn = String(payload?.nisn || "").trim() || session.actorId;
      }
      const sub = String(payload?.subject || "").trim();
      const delRes = await runWithPool((pool) =>
        sub
          ? pool.query(
              `DELETE FROM public.cbt_student_sessions
               WHERE UPPER(BTRIM(student_nisn)) = UPPER(BTRIM($1::text))
                 AND status = 'logged_in'
                 AND LOWER(BTRIM(subject)) = LOWER(BTRIM($2::text))
               RETURNING session_key`,
              [targetNisn, sub]
            )
          : pool.query(
              `DELETE FROM public.cbt_student_sessions
               WHERE UPPER(BTRIM(student_nisn)) = UPPER(BTRIM($1::text))
                 AND status = 'logged_in'
               RETURNING session_key`,
              [targetNisn]
            )
      );
      if ((delRes.rows || []).length > 0) {
        emitCbtRealtimeEvent({
          table: "cbt_student_sessions",
          op: "DELETE",
          nisn: targetNisn,
          subject: sub,
        });
      }
      res.status(200).json({ ok: true, cleared: (delRes.rows || []).length });
    } catch (err) {
      res.status(500).json({ ok: false, message: err?.message || "Gagal membersihkan status login." });
    }
    return;
  }

  // 0g) Monitoring Snapshot Real-Time untuk Admin, Guru & Pengawas (Ringan, tanpa nilai untuk Pengawas)
  if (pathname === "/__cbt-monitoring-snapshot" && cleanMethod === "GET") {
    res.setHeader("Cache-Control", "no-store");
    try {
      await ensurePgSchemaInitialized(false);
      const { session } = await resolveVerifiedSessionFromHeaders(headers);
      const staff = session ? await refreshVerifiedStaffAccount(session) : null;
      if (!staff) {
        res.status(session ? 403 : 401).json({
          ok: false,
          message: "Hanya Admin, Guru Mapel, atau Pengawas Ruang yang dapat memantau sesi siswa.",
        });
        return;
      }

      const [sessRes, resRes, stuRes] = await Promise.all([
        runWithPool((pool) =>
          pool.query(`
            SELECT
              session_key, student_nisn, student_name, student_class, subject,
              status, attempt_number, answered_count, total_questions,
              remaining_seconds, cheat_count, final_score,
              login_at, started_at, completed_at, updated_at, raw_data
            FROM public.cbt_student_sessions
            ORDER BY updated_at DESC NULLS LAST
            LIMIT 1000
          `)
        ),
        runWithPool((pool) =>
          pool.query(`
            SELECT
              id, student_name, student_nisn, student_class, exam_title,
              subject, final_score, cheat_count, completed_at, finish_reason,
              raw_data->>'id' AS record_id,
              COALESCE(
                CASE WHEN (raw_data->>'attemptNumber') ~ '^\\d+$' THEN (raw_data->>'attemptNumber')::integer ELSE NULL END,
                1
              ) AS attempt_number
            FROM public.cbt_exam_results
            WHERE student_nisn NOT IN ('__CBT_STATE__', '__CBT_QUESTION_ROW__')
              AND exam_title <> '__CBT_LIVE_SESSION__'
            ORDER BY id DESC
            LIMIT 2500
          `)
        ),
        runWithPool((pool) =>
          pool.query(`SELECT value FROM public.cbt_school_state WHERE key = 'cbt_students_list' LIMIT 1`)
        ).catch(() => ({ rows: [] })),
      ]);

      const normNisnHelper = (val) =>
        String(val || "")
          .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, "")
          .trim()
          .replace(/\.0+$/, "")
          .replace(/[^A-Za-z0-9]/g, "")
          .toUpperCase();
      const studentRoomMap = new Map();
      const rosterVal = stuRes?.rows?.[0]?.value;
      if (Array.isArray(rosterVal)) {
        rosterVal.forEach((st) => {
          if (!st || typeof st !== "object") return;
          const rm = String(st.examRoom || st.room || st.ruang || "").trim();
          const nk = normNisnHelper(st.nisn);
          if (nk && rm) {
            studentRoomMap.set(nk, rm);
            const stripped = nk.replace(/^0+/, "");
            if (stripped && !studentRoomMap.has(stripped)) studentRoomMap.set(stripped, rm);
          }
        });
      }
      const resolveStudentRoom = (rawRoom, nisnVal) => {
        const direct = String(rawRoom || "").trim();
        if (direct) return direct;
        const nk = normNisnHelper(nisnVal);
        if (!nk) return "";
        return studentRoomMap.get(nk) || studentRoomMap.get(nk.replace(/^0+/, "")) || "";
      };

      const completedByKey = new Map();
      const completedRefs = (resRes.rows || []).map((r) => {
        const key = `${String(r.student_nisn || "").trim().toUpperCase()}__${String(r.subject || "").trim().toLowerCase()}`;
        const att = Number(r.attempt_number || 1);
        const prev = completedByKey.get(key);
        if (!prev || att > prev.attemptNumber || (att === prev.attemptNumber && Number(r.id) > prev.id)) {
          completedByKey.set(key, {
            id: Number(r.id),
            attemptNumber: att,
            completedAt: r.completed_at,
            finalScore: staff.role === "pengawas" ? null : r.final_score,
            cheatCount: Number(r.cheat_count || 0),
          });
        }
        return {
          _cloudRowId: r.id,
          id: r.record_id || r.id,
          student: {
            name: r.student_name,
            nisn: r.student_nisn,
            class: r.student_class,
            examRoom: resolveStudentRoom("", r.student_nisn),
          },
          examTitle: r.exam_title,
          subject: r.subject,
          attemptNumber: att,
          finalScore: staff.role === "pengawas" ? null : r.final_score,
          remedialStatus: staff.role === "pengawas" ? null : (Number(r.final_score || 0) < 75 ? "Remedial" : "Tidak Remedial"),
          cheatCount: Number(r.cheat_count || 0),
          completedAt: r.completed_at,
          finishReason: r.finish_reason,
        };
      });

      const keysToAutoComplete = [];
      const sessions = (sessRes.rows || []).map((row) => {
        const raw = row.raw_data && typeof row.raw_data === "object" ? row.raw_data : {};
        const key = `${String(row.student_nisn || "").trim().toUpperCase()}__${String(row.subject || "").trim().toLowerCase()}`;
        const matchedResult = completedByKey.get(key);
        let status = String(row.status || "logged_in");
        const att = Number(row.attempt_number || 1);
        let completedAt = row.completed_at || raw.completedAt || "";
        let finalScore = staff.role === "pengawas" ? null : (row.final_score ?? raw.finalScore ?? null);

        // Sinkron otomatis jika hasil ujian sudah masuk di cbt_exam_results untuk attempt yang sama/lebih baru
        if (
          matchedResult &&
          matchedResult.attemptNumber >= att &&
          status !== "completed"
        ) {
          const startedMs = parseSessionTimeMsHelper(row.started_at || row.login_at);
          const compMs = parseSessionTimeMsHelper(matchedResult.completedAt);
          if (!startedMs || !compMs || compMs >= startedMs - 60000) {
            status = "completed";
            completedAt = matchedResult.completedAt || completedAt;
            if (staff.role !== "pengawas" && matchedResult.finalScore !== null) {
              finalScore = matchedResult.finalScore;
            }
            keysToAutoComplete.push({
              sessionKey: row.session_key,
              completedAt,
              finalScore: matchedResult.finalScore,
            });
          }
        }

        return {
          sessionKey: row.session_key,
          nisn: row.student_nisn,
          name: row.student_name,
          class: row.student_class,
          examRoom: resolveStudentRoom(raw.examRoom || raw.room || "", row.student_nisn),
          subject: row.subject,
          status,
          attemptNumber: att,
          answeredCount: Number(row.answered_count ?? raw.answeredCount ?? 0),
          totalQuestions: Number(row.total_questions ?? raw.totalQuestions ?? 0),
          remainingSeconds: Number(row.remaining_seconds ?? raw.remainingSeconds ?? 0),
          cheatCount: Number(row.cheat_count ?? raw.cheatCount ?? 0),
          finalScore,
          lastViolationReason: raw.lastViolationReason || "",
          lastViolationAt: raw.lastViolationAt || "",
          finishReason: raw.finishReason || "",
          loginAt: row.login_at,
          startedAt: row.started_at,
          completedAt,
          updatedAt: row.updated_at || raw.updatedAt || "",
        };
      });

      // Perbaiki baris cbt_student_sessions yang tertinggal di DB agar konsisten permanen
      if (keysToAutoComplete.length > 0) {
        const sKeys = keysToAutoComplete.map((x) => x.sessionKey);
        runWithPool((pool) =>
          pool.query(
            `UPDATE public.cbt_student_sessions
             SET status = 'completed', updated_at = NOW()
             WHERE session_key = ANY($1::text[]) AND status <> 'completed'`,
            [sKeys]
          )
        ).catch(() => {});
      }

      res.status(200).json({
        ok: true,
        serverNowMs: Date.now(),
        actorRole: staff.role,
        sessions,
        completedRefs,
      });
    } catch (err) {
      res.status(500).json({ ok: false, message: err?.message || "Gagal mengambil snapshot pantauan." });
    }
    return;
  }

  // 0h) Bersihkan Sesi Kedaluwarsa / Menggantung (Admin, Guru & Pengawas)
  if (pathname === "/__cbt-cleanup-stale-sessions" && cleanMethod === "POST") {
    res.setHeader("Cache-Control", "no-store");
    try {
      await ensurePgSchemaInitialized(false);
      const { session, viaCookie } = await resolveVerifiedSessionFromHeaders(headers);
      if (viaCookie && !isAllowedCookieCsrfOrigin(headers)) {
        res.status(403).json({ ok: false, message: "Origin tidak diizinkan." });
        return;
      }
      const staff = session ? await refreshVerifiedStaffAccount(session) : null;
      if (!staff) {
        res.status(session ? 403 : 401).json({ ok: false, message: "Akses ditolak." });
        return;
      }

      let body = {};
      try {
        const raw = bodyBuffer && bodyBuffer.length > 0 ? bodyBuffer.toString("utf8") : "{}";
        body = JSON.parse(raw);
      } catch (e) {}

      const mode = String(body?.mode || "cleanup").toLowerCase();
      const resSync = await runWithPool((pool) =>
        pool.query(`
          UPDATE public.cbt_student_sessions s
          SET status = 'completed', updated_at = NOW()
          WHERE s.status <> 'completed'
            AND EXISTS (
              SELECT 1 FROM public.cbt_exam_results r
              WHERE UPPER(BTRIM(r.student_nisn)) = UPPER(BTRIM(s.student_nisn))
                AND LOWER(BTRIM(r.subject)) = LOWER(BTRIM(s.subject))
                AND r.student_nisn NOT IN ('__CBT_STATE__', '__CBT_QUESTION_ROW__')
                AND r.exam_title <> '__CBT_LIVE_SESSION__'
                AND COALESCE(
                  CASE WHEN (r.raw_data->>'attemptNumber') ~ '^\\d+$' THEN (r.raw_data->>'attemptNumber')::integer ELSE 1 END,
                  1
                ) >= COALESCE(s.attempt_number, 1)
            )
        `)
      );

      // Hapus sesi 'logged_in' yang diam di lembar konfirmasi > 10 menit
      const delLoggedRes = await runWithPool((pool) =>
        pool.query(`
          DELETE FROM public.cbt_student_sessions
          WHERE status = 'logged_in'
            AND COALESCE(updated_at, login_at) < NOW() - INTERVAL '10 minutes'
        `)
      );

      // Sesi 'in_progress' yang waktunya pasti sudah habis atau tidak ada detak jantung > 15 menit
      const staleWhere = `
        status IN ('in_progress', 'disconnected', 'expired')
        AND (
          (COALESCE(remaining_seconds, 0) <= 0 AND updated_at < NOW() - INTERVAL '2 minutes')
          OR (COALESCE(remaining_seconds, 0) > 0 AND updated_at < NOW() - (COALESCE(remaining_seconds, 0) || ' seconds')::interval - INTERVAL '3 minutes')
          OR updated_at < NOW() - INTERVAL '15 minutes'
        )
      `;

      let affectedStale = 0;
      if (mode === "purge") {
        const delStale = await runWithPool((pool) =>
          pool.query(`DELETE FROM public.cbt_student_sessions WHERE ${staleWhere}`)
        );
        affectedStale = delStale.rowCount || 0;
      } else {
        const updStale = await runWithPool((pool) =>
          pool.query(`
            UPDATE public.cbt_student_sessions
            SET status = CASE
              WHEN COALESCE(remaining_seconds, 0) <= 0
                OR updated_at < NOW() - (GREATEST(COALESCE(remaining_seconds, 0), 0) || ' seconds')::interval
              THEN 'expired'
              ELSE 'disconnected'
            END,
            remaining_seconds = CASE
              WHEN updated_at < NOW() - (GREATEST(COALESCE(remaining_seconds, 0), 0) || ' seconds')::interval THEN 0
              ELSE GREATEST(0, COALESCE(remaining_seconds, 0) - FLOOR(EXTRACT(EPOCH FROM (NOW() - updated_at)))::integer)
            END,
            updated_at = NOW()
            WHERE status = 'in_progress'
              AND (
                updated_at < NOW() - INTERVAL '10 minutes'
                OR updated_at < NOW() - (GREATEST(COALESCE(remaining_seconds, 0), 0) || ' seconds')::interval - INTERVAL '1 minute'
              )
          `)
        );
        affectedStale = updStale.rowCount || 0;
      }

      emitCbtRealtimeEvent({ table: "cbt_student_sessions", op: "CLEANUP", by: staff.role });
      res.status(200).json({
        ok: true,
        reconciledCompleted: resSync.rowCount || 0,
        removedStaleLogin: delLoggedRes.rowCount || 0,
        cleanedInProgress: affectedStale,
      });
    } catch (err) {
      res.status(500).json({ ok: false, message: err?.message || "Gagal membersihkan sesi kedaluwarsa." });
    }
    return;
  }

  // 0h-2) Hapus Riwayat Pantauan & Simulasi (Khusus Super Admin)
  if (pathname === "/__cbt-clear-monitoring-history" && cleanMethod === "POST") {
    res.setHeader("Cache-Control", "no-store");
    try {
      await ensurePgSchemaInitialized(false);
      const { session, viaCookie } = await resolveVerifiedSessionFromHeaders(headers);
      if (viaCookie && !isAllowedCookieCsrfOrigin(headers)) {
        res.status(403).json({ ok: false, message: "Origin tidak diizinkan." });
        return;
      }
      const staff = session ? await refreshVerifiedStaffAccount(session) : null;
      if (!staff || staff.role !== "admin") {
        res.status(session ? 403 : 401).json({
          ok: false,
          message: "Hanya Admin yang dapat menghapus seluruh riwayat monitoring ujian.",
        });
        return;
      }

      let body = {};
      try {
        const raw = bodyBuffer && bodyBuffer.length > 0 ? bodyBuffer.toString("utf8") : "{}";
        body = JSON.parse(raw);
      } catch (e) {}

      const rawSub = String(body?.subject || "").trim();
      const targetSubject = !rawSub || rawSub.toUpperCase() === "ALL" ? null : rawSub;
      const includeResults = Boolean(body?.includeResults);

      const delSessRes = await runWithPool((pool) =>
        targetSubject
          ? pool.query(
              `DELETE FROM public.cbt_student_sessions
               WHERE LOWER(BTRIM(subject)) = LOWER(BTRIM($1::text))`,
              [targetSubject]
            )
          : pool.query(`DELETE FROM public.cbt_student_sessions`)
      );

      let deletedResults = 0;
      if (includeResults) {
        const delRes = await runWithPool((pool) =>
          targetSubject
            ? pool.query(
                `DELETE FROM public.cbt_exam_results
                 WHERE LOWER(BTRIM(subject)) = LOWER(BTRIM($1::text))
                   AND student_nisn NOT IN ('__CBT_STATE__', '__CBT_QUESTION_ROW__')`,
                [targetSubject]
              )
            : pool.query(
                `DELETE FROM public.cbt_exam_results
                 WHERE student_nisn NOT IN ('__CBT_STATE__', '__CBT_QUESTION_ROW__')`
              )
        );
        deletedResults = delRes.rowCount || 0;
      }

      emitCbtRealtimeEvent({
        table: "cbt_student_sessions",
        op: "CLEAR_HISTORY",
        subject: targetSubject || "ALL",
        by: staff.role,
      });
      if (includeResults) {
        emitCbtRealtimeEvent({
          table: "cbt_exam_results",
          op: "CLEAR_HISTORY",
          subject: targetSubject || "ALL",
          by: staff.role,
        });
      }

      res.status(200).json({
        ok: true,
        subject: targetSubject || "ALL",
        deletedSessions: delSessRes.rowCount || 0,
        deletedResults,
      });
    } catch (err) {
      res.status(500).json({ ok: false, message: err?.message || "Gagal menghapus riwayat monitoring." });
    }
    return;
  }

  // 0i) Izinkan Ulang / Reset Siswa (Admin, Guru Mapel & Pengawas Ruang)
  if (pathname === "/__cbt-reset-student-attempt" && cleanMethod === "POST") {
    res.setHeader("Cache-Control", "no-store");
    try {
      await ensurePgSchemaInitialized(false);
      const { session, viaCookie } = await resolveVerifiedSessionFromHeaders(headers);
      if (viaCookie && !isAllowedCookieCsrfOrigin(headers)) {
        res.status(403).json({ success: false, message: "Origin tidak diizinkan." });
        return;
      }
      const staff = session ? await refreshVerifiedStaffAccount(session) : null;
      if (!staff || (staff.role !== "admin" && staff.role !== "pengawas")) {
        res.status(session ? 403 : 401).json({
          success: false,
          message: "Hanya Admin atau Pengawas Ruang yang dapat mereset / mengizinkan ulang siswa.",
        });
        return;
      }
      let payload = {};
      try {
        const raw = bodyBuffer && bodyBuffer.length > 0 ? bodyBuffer.toString("utf8") : "{}";
        payload = JSON.parse(raw);
      } catch (e) {}
      const nisn = String(payload?.nisn || "").trim();
      const subject = payload?.subject ? String(payload.subject).trim() : null;
      if (!nisn) {
        res.status(400).json({ success: false, message: "NISN siswa wajib diisi." });
        return;
      }
      const rpcRes = await runWithPool((pool) =>
        pool.query(
          `SELECT public.cbt_reset_student_attempt_by_staff($1::text, $2::text, $3::text) AS result`,
          [staff.role, nisn, subject]
        )
      );
      const out = rpcRes.rows?.[0]?.result || { success: false };
      if (out.success) {
        emitCbtRealtimeEvent({
          table: "cbt_student_sessions",
          op: "RESET",
          nisn,
          subject: subject || "",
        });
        emitCbtRealtimeEvent({
          table: "cbt_exam_results",
          op: "RESET",
          nisn,
          subject: subject || "",
        });
      }
      res.status(200).json(out);
    } catch (err) {
      res.status(500).json({ success: false, message: err?.message || "Gagal mengizinkan ulang siswa." });
    }
    return;
  }

  // 0j) Server-Sent Events Stream Real-Time untuk Admin, Guru & Pengawas
  if (pathname === "/__cbt-realtime-stream" && cleanMethod === "GET") {
    try {
      await ensurePgSchemaInitialized(false);
      const { session } = await resolveVerifiedSessionFromHeaders(headers);
      const staff = session ? await refreshVerifiedStaffAccount(session) : null;
      if (!staff) {
        res.setHeader("Cache-Control", "no-store");
        res.status(session ? 403 : 401).json({
          ok: false,
          message: "Autentikasi staf diperlukan untuk stream pantauan real-time.",
        });
        return;
      }

      await ensurePgRealtimeListener();

      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      if (typeof res.flushHeaders === "function") res.flushHeaders();
      res.write(`: connected\n\nevent: ready\ndata: ${JSON.stringify({ ok: true, role: staff.role, serverNowMs: Date.now() })}\n\n`);

      let closed = false;
      const onEvent = (evt) => {
        if (closed) return;
        try {
          res.write(`event: cbt_update\ndata: ${JSON.stringify(evt)}\n\n`);
        } catch (e) {
          cleanup();
        }
      };
      const pingTimer = setInterval(() => {
        if (closed) return;
        try {
          res.write(`: keepalive ${Date.now()}\n\n`);
        } catch (e) {
          cleanup();
        }
      }, 25000);

      const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(pingTimer);
        globalCache.realtimeEmitter.off("cbt_event", onEvent);
        try {
          res.end();
        } catch (e) {}
      };

      globalCache.realtimeEmitter.on("cbt_event", onEvent);
      res.on("close", cleanup);
      if (req && typeof req.on === "function") {
        req.on("close", cleanup);
      }
    } catch (err) {
      if (!res.headersSent) {
        res.setHeader("Cache-Control", "no-store");
        res.status(500).json({ ok: false, message: err?.message || "Gagal membuka stream real-time." });
      }
    }
    return;
  }

  // 0k) Rescue & Diagnostik PostgreSQL (Admin Sesi atau Admin PIN)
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

    try {
      await ensurePgSchemaInitialized(false);
      const { session, viaCookie } = await resolveVerifiedSessionFromHeaders(headers);
      if (viaCookie && !isAllowedCookieCsrfOrigin(headers)) {
        res.status(403).json({ ok: false, message: "Origin tidak diizinkan." });
        return;
      }

      const staff = session ? await refreshVerifiedStaffAccount(session) : null;
      let isAdminAuthorized = Boolean(staff && staff.role === "admin");

      if (!isAdminAuthorized) {
        if (!identifier || !pin) {
          res.status(403).json({ ok: false, message: "Sesi atau kredensial Super Admin wajib diisi." });
          return;
        }
        const auth = await verifyTeacherAdminPg(identifier, pin, clientIp);
        if (auth.rateLimited) {
          res.status(429).json({ ok: false, message: auth.data?.message || "Terlalu banyak percobaan login." });
          return;
        }
        isAdminAuthorized = Boolean(auth && auth.ok);
      }

      if (!isAdminAuthorized) {
        res.status(403).json({
          ok: false,
          message: "Verifikasi Super Admin ke PostgreSQL ditolak.",
        });
        return;
      }

      if (action === "inspect") {
        const report = await runWithPool(async (pool) => {
          const [
            stateRows,
            qCountRes,
            qSubRes,
            keysRes,
            tokRes,
            sessRes,
            resBreakdown,
            fbStateKeys,
            rosterProbe,
          ] = await Promise.all([
            pool.query(`
                SELECT
                  key,
                  updated_at,
                  jsonb_typeof(value) AS val_type,
                  CASE WHEN jsonb_typeof(value) = 'array' THEN jsonb_array_length(value) ELSE NULL END AS arr_len
                FROM public.cbt_school_state
                WHERE key <> '__cbt_auth_secret'
                ORDER BY key ASC
              `),
            pool.query(
              `SELECT COUNT(*)::integer AS total, MAX(updated_at) AS max_updated FROM public.cbt_questions`
            ),
            pool.query(
              `SELECT COALESCE(subject, '-') AS subject, COUNT(*)::integer AS cnt FROM public.cbt_questions GROUP BY subject ORDER BY cnt DESC, subject ASC`
            ),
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
            pool.query(
              `SELECT student_name AS key, completed_at FROM public.cbt_exam_results WHERE student_nisn = '__CBT_STATE__' ORDER BY id DESC`
            ),
            pool.query(
              `SELECT key, value FROM public.cbt_school_state WHERE key IN ('cbt_teachers_list', 'cbt_students_list', 'cbt_school_config', 'cbt_config')`
            ),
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
            if (
              row &&
              row.key &&
              !INTERNAL_BLOCKED_STATE_KEYS.has(row.key) &&
              row.raw_data !== undefined &&
              fallbackState[row.key] === undefined
            ) {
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
          const r = await pool.query(
            "SELECT public.cbt_migrate_and_remap_question_keys_internal(false) AS result"
          );
          return r.rows?.[0]?.result || { success: true };
        });
        res.status(200).json({ ok: true, action: "repair_question_keys_mirror", result: remapRes });
        return;
      }

      res.status(400).json({ ok: false, message: "Aksi pemulihan PostgreSQL tidak dikenal." });
    } catch (err) {
      res.status(500).json({
        ok: false,
        message: err?.message || "Gagal memproses diagnostik PostgreSQL.",
      });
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

  const { session: reqSession, viaCookie } = await resolveVerifiedSessionFromHeaders(headers);
  if (
    viaCookie &&
    cleanMethod !== "GET" &&
    cleanMethod !== "HEAD" &&
    !isAllowedCookieCsrfOrigin(headers)
  ) {
    res.setHeader("Cache-Control", "no-store");
    res.status(403).json({
      code: "42501",
      message: "Cross-origin cookie mutation denied.",
    });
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

    // Rate Limit pemeriksaan kredensial & token
    if (fnName === "cbt_verify_teacher_login") {
      const idKey = `teacher:${String(paramsObj.p_identifier || "").trim()}`;
      const rl = checkAuthRateLimit(clientIp, idKey);
      if (rl.limited) {
        res.setHeader("Cache-Control", "no-store");
        res.status(429).json({
          success: false,
          message: `Terlalu banyak percobaan login gagal. Tunggu ${rl.retryAfterSec} detik sebelum mencoba kembali.`,
        });
        return;
      }
    } else if (fnName === "cbt_verify_student_login") {
      const idKey = `student:${String(paramsObj.p_nisn || "").trim()}`;
      const rl = checkAuthRateLimit(clientIp, idKey);
      if (rl.limited) {
        res.setHeader("Cache-Control", "no-store");
        res.status(429).json({
          success: false,
          message: `Terlalu banyak percobaan login gagal. Tunggu ${rl.retryAfterSec} detik sebelum mencoba kembali.`,
        });
        return;
      }
    } else if (fnName === "cbt_lookup_student_hint") {
      if (String(paramsObj.p_nisn || "").trim() !== "__HEALTH_CHECK__") {
        const rl = checkAndRecordHintLookupRateLimit(clientIp);
        if (rl.limited) {
          res.setHeader("Cache-Control", "no-store");
          res.status(429).json({
            found: false,
            rateLimited: true,
            message: `Terlalu banyak pencarian NISN. Tunggu ${rl.retryAfterSec} detik.`,
          });
          return;
        }
      }
    } else if (fnName === "cbt_verify_exam_token") {
      if (!reqSession) {
        res.setHeader("Cache-Control", "no-store");
        res.status(401).json({
          success: false,
          valid: false,
          message: "Silakan login sebagai peserta terlebih dahulu sebelum memverifikasi token.",
        });
        return;
      }
      const actorBucket = `token:${reqSession.actorId}`;
      const rl = checkAuthRateLimit(clientIp, actorBucket);
      if (rl.limited) {
        res.setHeader("Cache-Control", "no-store");
        res.status(429).json({
          success: false,
          valid: false,
          message: `Terlalu banyak percobaan token salah. Tunggu ${rl.retryAfterSec} detik.`,
        });
        return;
      }
    }

    // Privileged session-backed RPC dispatch (hindari mengirim p_pin berulang dari klien)
    if (
      fnName === "cbt_sync_question_vault" ||
      fnName === "cbt_sync_token_vault" ||
      fnName === "cbt_migrate_and_remap_question_keys"
    ) {
      const staff = reqSession ? await refreshVerifiedStaffAccount(reqSession) : null;
      if (staff) {
        try {
          let result = null;
          if (fnName === "cbt_sync_question_vault") {
            const qRes = await runWithPool((pool) =>
              pool.query(
                `SELECT public.cbt_sync_question_vault_internal($1::text, $2::jsonb, $3::text, $4::boolean) AS result`,
                [
                  staff.role,
                  coerceScalarParam(paramsObj.p_questions ?? null, "jsonb"),
                  coerceScalarParam(paramsObj.p_delete_key ?? null, "text"),
                  Boolean(paramsObj.p_replace_all),
                ]
              )
            );
            result = qRes.rows?.[0]?.result ?? null;
          } else if (fnName === "cbt_sync_token_vault") {
            const qRes = await runWithPool((pool) =>
              pool.query(
                `SELECT public.cbt_sync_token_vault_internal($1::text, $2::text, $3::jsonb, $4::text) AS result`,
                [
                  staff.role,
                  coerceScalarParam(paramsObj.p_config_token ?? null, "text"),
                  coerceScalarParam(paramsObj.p_schedule_tokens ?? null, "jsonb"),
                  String(paramsObj.p_mode || "read"),
                ]
              )
            );
            result = qRes.rows?.[0]?.result ?? null;
          } else {
            if (staff.role === "pengawas") {
              result = {
                success: false,
                unauthorized: true,
                message: "Akun Pengawas Ruang tidak dapat menjalankan migrasi kunci soal.",
              };
            } else {
              const qRes = await runWithPool((pool) =>
                pool.query(
                  `SELECT public.cbt_migrate_and_remap_question_keys_internal($1::boolean) AS result`,
                  [Boolean(paramsObj.p_dry_run)]
                )
              );
              result = qRes.rows?.[0]?.result ?? null;
            }
          }
          res.setHeader("Cache-Control", "no-store");
          res.setHeader("Content-Type", "application/json");
          res.status(200).send(JSON.stringify(result));
          return;
        } catch (err) {
          res.setHeader("Cache-Control", "no-store");
          res.status(400).json(formatPgError(err));
          return;
        }
      }

      // Tanpa sesi staf, tetap cek rate limit sebelum fallback ke verifikasi PIN RPC
      const idKey = `staff_rpc:${String(paramsObj.p_identifier || "").trim()}`;
      const rl = checkAuthRateLimit(clientIp, idKey);
      if (rl.limited) {
        res.setHeader("Cache-Control", "no-store");
        res.status(429).json({
          success: false,
          unauthorized: true,
          message: `Terlalu banyak percobaan otorisasi gagal. Tunggu ${rl.retryAfterSec} detik.`,
        });
        return;
      }
    }

    // Validasi pemilik NISN pada submission ujian
    if (fnName === "cbt_grade_and_submit_exam") {
      if (!reqSession) {
        res.setHeader("Cache-Control", "no-store");
        res.status(401).json({
          success: false,
          message: "Sesi peserta telah berakhir atau belum terautentikasi. Harap login kembali.",
        });
        return;
      }
      const pNisn = String(paramsObj?.p_payload?.student?.nisn || "").trim().toUpperCase();
      if (reqSession.role === "student") {
        if (!pNisn || pNisn !== reqSession.actorId.trim().toUpperCase()) {
          res.setHeader("Cache-Control", "no-store");
          res.status(403).json({
            success: false,
            message: "NISN pengirim tidak cocok dengan sesi login peserta.",
          });
          return;
        }
      } else {
        const staff = await refreshVerifiedStaffAccount(reqSession);
        if (!staff || (staff.role !== "admin" && staff.role !== "guru")) {
          res.setHeader("Cache-Control", "no-store");
          res.status(403).json({
            success: false,
            message: "Peran akun ini tidak dapat mengirim jawaban ujian.",
          });
          return;
        }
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
      let result = queryRes.rows?.[0]?.result ?? null;

      // Terbitkan HMAC Cookie + In-Memory Token saat login sukses
      if (fnName === "cbt_verify_teacher_login" && result && typeof result === "object") {
        const idKey = `teacher:${String(paramsObj.p_identifier || "").trim()}`;
        if (result.success && result.teacher) {
          clearAuthFailure(clientIp, idKey);
          const { pin: _dropPin, ...cleanTeacher } = result.teacher;
          const role = String(cleanTeacher.role || (cleanTeacher.id === "admin" ? "admin" : "guru"))
            .trim()
            .toLowerCase();
          const secret = await getCbtAuthSecret();
          const token = signTokenWithSecret(
            {
              role,
              actorId: cleanTeacher.id || cleanTeacher.nip || paramsObj.p_identifier,
              actorName: cleanTeacher.name || "",
              className: cleanTeacher.classLevel || "",
              examRoom: cleanTeacher.examRoom || "",
            },
            secret
          );
          appendSetCookie(res, buildSessionCookieHeader(headers, token));
          result = { ...result, teacher: cleanTeacher, _authToken: token };
        } else if (!result.not_seeded) {
          recordAuthFailure(clientIp, idKey);
        }
      } else if (fnName === "cbt_verify_student_login" && result && typeof result === "object") {
        const idKey = `student:${String(paramsObj.p_nisn || "").trim()}`;
        if (result.success && result.student) {
          clearAuthFailure(clientIp, idKey);
          const stu = result.student;
          const secret = await getCbtAuthSecret();
          const token = signTokenWithSecret(
            {
              role: "student",
              actorId: stu.nisn || paramsObj.p_nisn,
              actorName: stu.name || "",
              className: stu.class || "",
              examRoom: stu.examRoom || "",
            },
            secret
          );
          appendSetCookie(res, buildSessionCookieHeader(headers, token));
          result = { ...result, _authToken: token };
        } else if (!result.not_seeded) {
          recordAuthFailure(clientIp, idKey);
        }
      } else if (fnName === "cbt_verify_exam_token" && result && typeof result === "object" && reqSession) {
        const actorBucket = `token:${reqSession.actorId}`;
        if (result.valid) clearAuthFailure(clientIp, actorBucket);
        else recordAuthFailure(clientIp, actorBucket);
      } else if (
        (fnName === "cbt_sync_question_vault" ||
          fnName === "cbt_sync_token_vault" ||
          fnName === "cbt_migrate_and_remap_question_keys") &&
        result &&
        typeof result === "object"
      ) {
        const idKey = `staff_rpc:${String(paramsObj.p_identifier || "").trim()}`;
        if (result.success) clearAuthFailure(clientIp, idKey);
        else if (result.unauthorized) recordAuthFailure(clientIp, idKey);
      } else if (fnName === "cbt_grade_and_submit_exam" && result && typeof result === "object" && result.success) {
        emitCbtRealtimeEvent({
          table: "cbt_exam_results",
          op: "INSERT",
          nisn: paramsObj?.p_payload?.student?.nisn || "",
          subject: paramsObj?.p_payload?.subject || "",
        });
      }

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

  // Resolve current authoritative role
  let verifiedActor = null;
  if (reqSession) {
    if (reqSession.role === "student") {
      verifiedActor = reqSession;
    } else {
      verifiedActor = await refreshVerifiedStaffAccount(reqSession);
    }
  }
  const actorRole = verifiedActor ? verifiedActor.role : "anon";
  const isStaff = actorRole === "admin" || actorRole === "guru" || actorRole === "pengawas";
  const isAdminOrGuru = actorRole === "admin" || actorRole === "guru";

  const deny = (statusCode, msg) => {
    res.setHeader("Cache-Control", "no-store");
    res.status(statusCode).json({ code: statusCode === 401 ? "PGRST301" : "42501", message: msg });
  };

  // RBAC Enforcement per Table & Method
  if (table === "cbt_exam_results") {
    if (!verifiedActor) return deny(401, "Autentikasi diperlukan untuk mengakses hasil ujian.");
    if (!isAdminOrGuru) return deny(403, "Akses hasil ujian & analisis nilai dibatasi hanya untuk Admin dan Guru Mapel.");
  } else if (table === "cbt_questions") {
    if (cleanMethod === "GET" || cleanMethod === "HEAD") {
      if (!verifiedActor) return deny(401, "Harap login untuk mengakses naskah soal ujian.");
      if (actorRole !== "admin" && actorRole !== "guru" && actorRole !== "student") {
        return deny(403, "Akses butir soal ditutup untuk peran ini.");
      }
    } else {
      if (!verifiedActor) return deny(401, "Autentikasi diperlukan.");
      if (!isAdminOrGuru) return deny(403, "Hanya Admin atau Guru Mapel yang dapat mengubah soal.");
    }
  } else if (table === "cbt_student_sessions") {
    if (!verifiedActor) return deny(401, "Harap login untuk mengakses status sesi ujian.");
  } else if (table === "cbt_school_state") {
    if (cleanMethod !== "GET" && cleanMethod !== "HEAD") {
      const teachersSeeded = await isTeachersListSeeded();
      if (teachersSeeded) {
        if (!verifiedActor) return deny(401, "Autentikasi Admin diperlukan.");
        if (actorRole !== "admin") {
          return deny(403, "Hanya Super Admin yang dapat mengubah konfigurasi / roster sekolah.");
        }
      }
    }
  }

  const prefer = parsePreferHeader(headers["prefer"]);
  const acceptHdr = String(headers["accept"] || "").toLowerCase();
  const wantsSingle = acceptHdr.includes("application/vnd.pgrst.object+json");

  if (cleanMethod === "GET" || cleanMethod === "HEAD") {
    try {
      const values = [];
      const forcedFilters = [];
      if (table === "cbt_student_sessions" && actorRole === "student") {
        values.push(verifiedActor.actorId);
        forcedFilters.push(`UPPER(BTRIM("student_nisn")) = UPPER(BTRIM($${values.length}::text))`);
      }
      if (table === "cbt_school_state") {
        forcedFilters.push(`"key" <> '__cbt_auth_secret'`);
        if (actorRole === "anon" || actorRole === "student") {
          forcedFilters.push(`"key" IN ('cbt_config', 'cbt_school_config', 'cbt_exam_schedules', 'cbt_questions_migrated_v1')`);
        } else if (actorRole === "pengawas") {
          forcedFilters.push(`"key" IN ('cbt_config', 'cbt_school_config', 'cbt_exam_schedules', 'cbt_questions_migrated_v1', 'cbt_students_list')`);
        } else if (actorRole === "guru") {
          forcedFilters.push(`"key" IN ('cbt_config', 'cbt_school_config', 'cbt_exam_schedules', 'cbt_questions_migrated_v1', 'cbt_students_list', 'cbt_teachers_list')`);
        }
      }

      const whereSql = buildWhereClause(table, searchParams, values, forcedFilters);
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

      // Sanitasi kolom sensitif sesuai role pemanggil
      if (table === "cbt_school_state" && !countOnlyMode) {
        rows = rows.map((r) => sanitizeStateRowForRole(r, actorRole)).filter(Boolean);
      } else if (table === "cbt_questions" && actorRole === "student" && !countOnlyMode) {
        rows = rows.map((r) => {
          if (r && r.raw_data && typeof r.raw_data === "object") {
            return { ...r, raw_data: sanitizeQuestionRawForStudent(r.raw_data) };
          }
          return r;
        });
      } else if (table === "cbt_student_sessions" && actorRole === "pengawas" && !countOnlyMode) {
        rows = rows.map((r) => ({ ...r, final_score: null }));
      }

      if (totalCount !== null) {
        if (rows.length > 0) {
          res.setHeader("Content-Range", `${offset}-${offset + rows.length - 1}/${totalCount}`);
        } else {
          res.setHeader("Content-Range", `*/${totalCount}`);
        }
      }

      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("X-CBT-Cache", "BYPASS");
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

    // Validasi ketat payload sesuai role
    if (table === "cbt_school_state") {
      for (const item of rowList) {
        if (item && INTERNAL_BLOCKED_STATE_KEYS.has(String(item.key || ""))) {
          return deny(403, "Key state internal dilindungi.");
        }
      }
      globalCache.staffCache = { at: 0, teachers: null };
    } else if (table === "cbt_student_sessions" && actorRole === "student") {
      const allowedStatuses = new Set(["logged_in", "in_progress", "exited"]);
      for (const item of rowList) {
        if (!item || typeof item !== "object") continue;
        const itemNisn = String(item.student_nisn || "").trim().toUpperCase();
        if (!itemNisn || itemNisn !== verifiedActor.actorId.trim().toUpperCase()) {
          return deny(403, "Siswa hanya boleh memperbarui sesi miliknya sendiri.");
        }
        const st = String(item.status || "logged_in").trim().toLowerCase();
        if (!allowedStatuses.has(st)) {
          return deny(403, "Status 'completed' hanya dapat ditulis melalui server grading.");
        }
        delete item.final_score;
        if (item.raw_data && typeof item.raw_data === "object") {
          delete item.raw_data.finalScore;
        }
      }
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

      if (table === "cbt_student_sessions" || table === "cbt_exam_results" || table === "cbt_questions") {
        emitCbtRealtimeEvent({ table, op: "UPSERT" });
      }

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

    if (table === "cbt_school_state") {
      if (INTERNAL_BLOCKED_STATE_KEYS.has(String(bodyJson?.key || ""))) {
        return deny(403, "Key state internal dilindungi.");
      }
      globalCache.staffCache = { at: 0, teachers: null };
    } else if (table === "cbt_student_sessions" && actorRole === "student") {
      const allowedStatuses = new Set(["logged_in", "in_progress", "exited"]);
      if (bodyJson.status !== undefined && !allowedStatuses.has(String(bodyJson.status).toLowerCase())) {
        return deny(403, "Status 'completed' tidak boleh diubah langsung oleh peserta.");
      }
      delete bodyJson.final_score;
      delete bodyJson.student_nisn;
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
      const forcedFilters = [];
      if (table === "cbt_school_state") {
        forcedFilters.push(`"key" <> '__cbt_auth_secret'`);
      } else if (table === "cbt_student_sessions" && actorRole === "student") {
        values.push(verifiedActor.actorId);
        forcedFilters.push(`UPPER(BTRIM("student_nisn")) = UPPER(BTRIM($${values.length}::text))`);
      }

      const whereSql = buildWhereClause(table, searchParams, values, forcedFilters);
      const retSql = prefer.returnRep ? " RETURNING *" : "";
      const sql = `UPDATE public."${table}" SET ${setParts.join(", ")} ${whereSql}${retSql}`;
      const updRes = await runTableQueryWithSchemaRetry((pool) => pool.query(sql, values));
      if (table === "cbt_student_sessions" || table === "cbt_exam_results" || table === "cbt_questions") {
        emitCbtRealtimeEvent({ table, op: "UPDATE" });
      }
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
      const forcedFilters = [];
      if (table === "cbt_school_state") {
        forcedFilters.push(`"key" <> '__cbt_auth_secret'`);
        globalCache.staffCache = { at: 0, teachers: null };
      } else if (table === "cbt_student_sessions" && actorRole === "student") {
        values.push(verifiedActor.actorId);
        forcedFilters.push(`UPPER(BTRIM("student_nisn")) = UPPER(BTRIM($${values.length}::text))`);
      }
      const whereSql = buildWhereClause(table, searchParams, values, forcedFilters);
      const retSql = prefer.returnRep ? " RETURNING *" : "";
      const delSql = `DELETE FROM public."${table}" ${whereSql}${retSql}`;
      const delRes = await runTableQueryWithSchemaRetry((pool) => pool.query(delSql, values));
      if (table === "cbt_student_sessions" || table === "cbt_exam_results" || table === "cbt_questions") {
        emitCbtRealtimeEvent({ table, op: "DELETE" });
      }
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
