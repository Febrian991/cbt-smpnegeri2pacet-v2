import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import {
  resolveVerifiedSessionFromHeaders,
  getClientIp,
  checkAuthRateLimit,
  recordAuthFailure,
  clearAuthFailure,
  isAllowedCookieCsrfOrigin,
  emitCbtRealtimeEvent,
} from "./pg-backend.js";

const AUTH_SESSION_COOKIE = "cbt_session_v1";
const AUTH_SESSION_TTL_SEC = 12 * 60 * 60;
const HINT_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const HINT_RATE_LIMIT_MAX_REQUESTS = 400;
const CBT_PG_SCHEMA_VERSION = "v4.53";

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
const INTERNAL_BLOCKED_STATE_KEYS = new Set([
  "__cbt_auth_secret",
  "__cbt_schema_version",
]);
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

const RPC_NAMES = new Set([
  "cbt_verify_teacher_login",
  "cbt_verify_student_login",
  "cbt_lookup_student_hint",
  "cbt_sync_question_vault",
  "cbt_grade_and_submit_exam",
  "cbt_get_public_exam_config",
  "cbt_sync_token_vault",
  "cbt_verify_exam_token",
  "cbt_matches_class_level",
  "cbt_expand_class_tokens",
  "cbt_migrate_and_remap_question_keys",
]);

function deepClone(obj) {
  if (obj === null || obj === undefined) return obj;
  return JSON.parse(JSON.stringify(obj));
}

function getSharedPgCache() {
  if (!globalThis.__cbtPgState) {
    globalThis.__cbtPgState = {};
  }
  const pgCache = globalThis.__cbtPgState;
  if (!pgCache.hintLookupBuckets) pgCache.hintLookupBuckets = new Map();
  if (!pgCache.failedAuthBuckets) pgCache.failedAuthBuckets = new Map();
  return pgCache;
}

function getMockAuthSecret() {
  const envSecret = String(process.env.CBT_AUTH_SECRET || "").trim();
  const pgCache = getSharedPgCache();
  if (envSecret.length >= 16) {
    pgCache.authSecret = envSecret;
    return envSecret;
  }
  if (!pgCache.authSecret || pgCache.authSecret.length < 16) {
    pgCache.authSecret = crypto.randomBytes(32).toString("hex");
  }
  return pgCache.authSecret;
}

function loadDefaultSeeds() {
  const cwd = process.cwd();
  let defaultConfig = {
    examTitle: "Simulasi Asesmen Sumatif CBT",
    subject: "Bahasa Indonesia",
    targetClass: "Semua Kelas",
    scheduleDay: "",
    scheduleDate: "",
    scheduleTime: "",
    activeScheduleId: "",
    durationMinutes: 80,
    examToken: "CBT80M",
    showScoreToStudent: false,
    maxCheatViolations: 3,
    maxAttempts: 1,
    questionCategory: "ALL",
    subjectMaxAttempts: {},
  };
  let defaultQuestions = [];
  let defaultTeachers = [
    {
      id: "admin",
      nip: "198501012010011001",
      name: "Admin Utama",
      subject: "Semua Mata Pelajaran (Super Admin)",
      role: "admin",
      pin: "admin123",
    },
  ];
  let defaultStudents = [];

  try {
    const qFile = fs.readFileSync(
      path.resolve(cwd, "public/js/default-questions.js"),
      "utf8"
    );
    const out = vm.runInNewContext(
      `${qFile}\n;({ DEFAULT_EXAM_CONFIG, DEFAULT_QUESTIONS });`,
      {}
    );
    if (out?.DEFAULT_EXAM_CONFIG) defaultConfig = out.DEFAULT_EXAM_CONFIG;
    if (Array.isArray(out?.DEFAULT_QUESTIONS)) {
      defaultQuestions = out.DEFAULT_QUESTIONS;
    }
  } catch (e) {}

  try {
    const tFile = fs.readFileSync(
      path.resolve(cwd, "public/js/default-teachers.js"),
      "utf8"
    );
    const out = vm.runInNewContext(`${tFile}\n;DEFAULT_TEACHERS;`, {});
    if (Array.isArray(out) && out.length > 0) defaultTeachers = out;
  } catch (e) {}

  try {
    const sFile = fs.readFileSync(
      path.resolve(cwd, "public/js/default-students.js"),
      "utf8"
    );
    const cutIdx = sFile.indexOf("const CBT_OFFLINE_VAULT_KEY");
    const slice = cutIdx > 0 ? sFile.slice(0, cutIdx) : sFile;
    const out = vm.runInNewContext(`${slice}\n;SAMPLE_INITIAL_STUDENTS;`, {});
    if (Array.isArray(out) && out.length > 0) defaultStudents = out;
  } catch (e) {}

  return { defaultConfig, defaultQuestions, defaultTeachers, defaultStudents };
}

function getMockStore() {
  if (globalThis.__cbtMockPgState && globalThis.__cbtMockPgState.initialized) {
    return globalThis.__cbtMockPgState;
  }

  const nowIso = new Date().toISOString();
  const { defaultConfig, defaultQuestions, defaultTeachers, defaultStudents } =
    loadDefaultSeeds();

  const schoolState = new Map();
  const cleanConfig = sanitizeConfigObject(deepClone(defaultConfig));
  schoolState.set("cbt_config", {
    key: "cbt_config",
    value: cleanConfig,
    updated_at: nowIso,
  });
  schoolState.set("cbt_exam_schedules", {
    key: "cbt_exam_schedules",
    value: [],
    updated_at: nowIso,
  });
  schoolState.set("cbt_teachers_list", {
    key: "cbt_teachers_list",
    value: deepClone(defaultTeachers),
    updated_at: nowIso,
  });
  schoolState.set("cbt_students_list", {
    key: "cbt_students_list",
    value: deepClone(defaultStudents),
    updated_at: nowIso,
  });
  schoolState.set("cbt_questions_migrated_v1", {
    key: "cbt_questions_migrated_v1",
    value: { migrated: true, version: CBT_PG_SCHEMA_VERSION },
    updated_at: nowIso,
  });

  const examTokens = new Map();
  const cfgTok = String(defaultConfig?.examToken || "CBT80M")
    .trim()
    .toUpperCase();
  examTokens.set("config", {
    token_key: "config",
    token_value: cfgTok || "CBT80M",
    updated_at: nowIso,
  });

  const questions = new Map();
  const questionKeys = new Map();
  for (const q of defaultQuestions) {
    if (!q || typeof q !== "object") continue;
    const qKey = String(q.id ?? "").trim();
    if (!qKey) continue;
    const qType = String(q.type || "single").trim() || "single";
    const qSub = String(q.subject || "Umum").trim() || "Umum";
    const stmtsKeys = Array.isArray(q.statements)
      ? q.statements.map((s) => ({
          id: s?.id,
          text: s?.text,
          correct: s?.correct,
        }))
      : null;

    if (questionHasKey(qType, q.correctAnswer, stmtsKeys)) {
      questionKeys.set(qKey, {
        question_key: qKey,
        q_type: qType,
        correct_answer:
          q.correctAnswer !== undefined ? deepClone(q.correctAnswer) : null,
        statements: stmtsKeys ? deepClone(stmtsKeys) : null,
        updated_at: nowIso,
      });
    }

    questions.set(qKey, {
      question_key: qKey,
      subject: qSub,
      class_level: String(q.classLevel || "Semua Kelas").trim() || "Semua Kelas",
      created_by: String(q.createdBy || ""),
      q_type: qType,
      updated_at: nowIso,
      raw_data: stripQuestionKeys(q),
    });
  }

  const store = {
    initialized: true,
    schoolState,
    examTokens,
    questions,
    questionKeys,
    studentSessions: new Map(),
    examResults: [],
    nextResultId: 1,
  };
  globalThis.__cbtMockPgState = store;
  return store;
}

// =========================================================================
// SANITIZATION & SECURITY HELPERS
// =========================================================================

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

function stripQuestionKeys(raw) {
  if (!raw || typeof raw !== "object") return raw;
  const clean = deepClone(raw);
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

  if (role === "admin") return deepClone(row);
  if (k === "cbt_config") {
    return { ...row, value: sanitizeConfigObject(row.value) };
  }
  if (k === "cbt_school_config") {
    const isStaff = role === "guru" || role === "pengawas";
    return isStaff
      ? deepClone(row)
      : { ...row, value: sanitizeSchoolConfigForPublic(row.value) };
  }
  if (k === "cbt_exam_schedules") {
    return { ...row, value: sanitizeSchedulesArray(row.value) };
  }
  if (PUBLIC_STATE_KEYS.has(k)) {
    return deepClone(row);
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
// TOKEN SIGNING & COOKIE HELPERS
// =========================================================================

function toBase64Url(input) {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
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

function isRequestHttps(headers = {}) {
  const xfProto = String(headers["x-forwarded-proto"] || "").toLowerCase();
  if (xfProto.includes("https")) return true;
  const origin = String(headers["origin"] || "").toLowerCase();
  if (origin.startsWith("https://")) return true;
  const referer = String(headers["referer"] || "").toLowerCase();
  if (referer.startsWith("https://")) return true;
  return false;
}

function buildSessionCookieHeader(
  headers,
  token,
  maxAgeSec = AUTH_SESSION_TTL_SEC
) {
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

function checkAndRecordHintLookupRateLimit(ip) {
  const pgCache = getSharedPgCache();
  const cleanIp = String(ip || "127.0.0.1").trim() || "127.0.0.1";
  const now = Date.now();
  if (pgCache.hintLookupBuckets.size > 4000) {
    for (const [k, v] of pgCache.hintLookupBuckets.entries()) {
      if (!v || v.resetAt <= now) pgCache.hintLookupBuckets.delete(k);
    }
  }
  const cur = pgCache.hintLookupBuckets.get(cleanIp);
  if (!cur || cur.resetAt <= now) {
    pgCache.hintLookupBuckets.set(cleanIp, {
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
  pgCache.hintLookupBuckets.set(cleanIp, cur);
  return { limited: false, retryAfterSec: 0 };
}

function getStateValue(store, key) {
  const entry = store.schoolState.get(key);
  if (entry && entry.value !== undefined) return entry.value;
  for (let i = store.examResults.length - 1; i >= 0; i--) {
    const r = store.examResults[i];
    if (r.student_nisn === "__CBT_STATE__" && r.student_name === key) {
      return r.raw_data;
    }
  }
  return null;
}

function refreshVerifiedStaffAccountMock(store, session) {
  if (!session || !["admin", "guru", "pengawas"].includes(session.role)) {
    return null;
  }
  const teachers = getStateValue(store, "cbt_teachers_list");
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
}

function isTeachersListSeededMock(store) {
  const list = getStateValue(store, "cbt_teachers_list");
  return Array.isArray(list) && list.length > 0;
}

// =========================================================================
// DOMAIN HELPERS (CLASS MATCHER, QUESTION KEY HELPERS, TIME PARSING)
// =========================================================================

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

function formatWibCompletedAt() {
  try {
    const d = new Date(Date.now() + 7 * 60 * 60 * 1000);
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}, ${pad(
      d.getUTCHours()
    )}.${pad(d.getUTCMinutes())}.${pad(d.getUTCSeconds())}`;
  } catch (e) {
    return new Date().toISOString();
  }
}

function normalizeQuestionMatchText(txt) {
  let clean = String(txt || "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  clean = clean.replace(/^\s*\d{1,3}[\.\)\-]\s+/g, "");
  return clean.trim();
}

function buildQuestionOptionsSig(raw) {
  if (!raw || typeof raw !== "object") return "";
  if (Array.isArray(raw.options)) {
    return raw.options
      .map((o) =>
        String(o?.text || "")
          .replace(/\s+/g, " ")
          .trim()
          .toLowerCase()
      )
      .join("||")
      .trim();
  }
  if (Array.isArray(raw.statements)) {
    return raw.statements
      .map((s) =>
        String(s?.text || "")
          .replace(/\s+/g, " ")
          .trim()
          .toLowerCase()
      )
      .join("||")
      .trim();
  }
  return "";
}

function questionHasKey(qType, corr, stmts) {
  const t = String(qType || "single").trim().toLowerCase();
  if (t === "passage") return true;
  if (t === "true_false") {
    return (
      Array.isArray(stmts) &&
      stmts.some(
        (s) =>
          s &&
          typeof s === "object" &&
          s.correct !== undefined &&
          s.correct !== null &&
          String(s.correct).trim() !== ""
      )
    );
  }
  if (corr === null || corr === undefined) return false;
  if (Array.isArray(corr)) {
    return corr.some((x) => x !== null && x !== undefined && String(x).trim() !== "");
  }
  return String(corr).trim() !== "";
}

function cbtExpandClassTokens(raw) {
  let clean = String(raw || "").trim().toUpperCase();
  if (!clean) return [];
  clean = clean.replace(/\b(KELAS|TINGKAT|KLS)\b/gi, "");
  clean = clean.replace(/\s+(DAN|&)\s+/gi, ",");
  clean = clean.replace(/\s*(S\/D|SD|TO)\s*/gi, "-");
  const parts = clean.split(/[,;/]+/);
  const res = [];

  for (let part of parts) {
    part = part.trim();
    if (!part) continue;
    part = part.replace(/^(KELAS|TINGKAT|KLS)\s*/i, "");
    part = part.replace(/\bXII\b/gi, "12");
    part = part.replace(/\bXI\b/gi, "11");
    part = part.replace(/\bVIII\b/gi, "8");
    part = part.replace(/\bVII\b/gi, "7");
    part = part.replace(/\bVI\b/gi, "6");
    part = part.replace(/\bIX\b/gi, "9");
    part = part.replace(/\bIV\b/gi, "4");
    part = part.replace(/\bX\b/gi, "10");

    let norm = part.replace(/\s+/g, "");
    if (/^\d+(-\d+)+$/.test(norm)) {
      const segs = norm.split("-");
      if (segs.length === 2) {
        const numA = parseInt(segs[0], 10);
        const numB = parseInt(segs[1], 10);
        if (numA <= numB && numB - numA <= 6) {
          for (let i = numA; i <= numB; i++) {
            res.push(String(i));
          }
          continue;
        }
      }
      for (const seg of segs) res.push(seg);
      continue;
    }

    norm = part.replace(/[\s\-_]+/g, "");
    norm = norm.replace(/^(KELAS|TINGKAT|KLS)/i, "");
    norm = norm.replace(/^XII/i, "12");
    norm = norm.replace(/^XI/i, "11");
    norm = norm.replace(/^VIII/i, "8");
    norm = norm.replace(/^VII/i, "7");
    norm = norm.replace(/^VI/i, "6");
    norm = norm.replace(/^IX/i, "9");
    norm = norm.replace(/^IV/i, "4");
    norm = norm.replace(/^X/i, "10");
    if (norm) res.push(norm);
  }

  return res;
}

function cbtMatchesClassLevel(schedClass, studentClass) {
  const qc = String(schedClass || "").trim().toUpperCase();
  const tc = String(studentClass || "").trim().toUpperCase();
  if (!qc || /(SEMUA|ALL)/.test(qc)) return true;
  if (!tc || /(SEMUA|ALL)/.test(tc)) return true;

  const qParts = cbtExpandClassTokens(qc);
  const tParts = cbtExpandClassTokens(tc);
  if (qParts.length === 0 || tParts.length === 0) return true;

  for (const q of qParts) {
    if (q === "SEMUA" || q === "SEMUAKELAS" || q === "ALL") return true;
    const qm = q.match(/^(\d+)/);
    const qGrade = qm ? qm[1] : null;
    for (const t of tParts) {
      if (q === t) return true;
      const tm = t.match(/^(\d+)/);
      const tGrade = tm ? tm[1] : null;
      if (qGrade && tGrade && qGrade === tGrade) {
        if (q === qGrade || t === tGrade) return true;
      }
    }
  }
  return false;
}

function cbtCanonicalSubjectGroup(rawSub) {
  let clean = String(rawSub || "")
    .trim()
    .toLowerCase()
    .replace(/&/g, " dan ")
    .replace(/[.,:/()\-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean || clean === "umum") return "";
  if (
    ["paibp", "pai", "agama", "agama islam"].includes(clean) ||
    /^pendidikan agama(\s+islam)?(\s+dan|\s+budi|\s*$)/.test(clean)
  ) {
    return "paibp";
  }
  if (
    ["ppkn", "pkn", "pendidikan kewarganegaraan"].includes(clean) ||
    /^pendidikan pancasila(\s+dan)?(\s+kewarganegaraan)?$/.test(clean)
  ) {
    return "ppkn";
  }
  if (
    ["pjok", "penjas", "penjasorkes"].includes(clean) ||
    clean.startsWith("pendidikan jasmani")
  ) {
    return "pjok";
  }
  if (clean === "ipa" || clean.includes("ilmu pengetahuan alam")) return "ipa";
  if (clean === "ips" || clean.includes("ilmu pengetahuan sosial")) return "ips";
  if (["bahasa indonesia", "b indonesia", "b indo", "bindo", "bin"].includes(clean)) return "bindo";
  if (["bahasa inggris", "b inggris", "bing"].includes(clean)) return "bing";
  if (["bahasa jawa", "b jawa", "basa jawa"].includes(clean)) return "bjawa";
  if (["matematika", "mtk"].includes(clean)) return "mtk";
  if (["informatika", "tik"].includes(clean)) return "informatika";
  if (["seni budaya", "sbk"].includes(clean)) return "seni_budaya";
  return "";
}

function cbtSubjectsEquivalent(a, b) {
  const va = String(a || "").trim().toLowerCase();
  const vb = String(b || "").trim().toLowerCase();
  if (!va || !vb || va === "-" || vb === "-") return false;
  if (va === vb) return true;
  const ga = cbtCanonicalSubjectGroup(va);
  const gb = cbtCanonicalSubjectGroup(vb);
  if (ga && gb && ga === gb) return true;
  const ba = va.replace(/\s*\([^)]*\)/g, "").trim();
  const bb = vb.replace(/\s*\([^)]*\)/g, "").trim();
  return Boolean(ba && bb && ba === bb);
}

function normalizeQuestionMatchTextForRepair(txt) {
  let clean = String(txt || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  clean = clean.replace(/^\s*\d{1,3}[.)\-]\s+/, "");
  return clean.trim();
}

function resolveQuestionSubjectNonUmum(qObj) {
  const s1 = String(qObj?.subject || "").trim();
  if (s1 && s1.toLowerCase() !== "umum") return s1;
  const s2 = String(qObj?.raw_data?.subject || "").trim();
  if (s2 && s2.toLowerCase() !== "umum") return s2;
  return "";
}

function repairMislabeledExamResults(store) {
  let checkedCount = 0;
  let repairedCount = 0;

  // Bangun peta ID & teks soal ternormalisasi -> mapel dari seluruh sumber bank soal
  const qIdToSub = new Map();
  const qTextToSub = new Map();
  const registerQuestionMeta = (idCandidates, qSub, qText) => {
    const cleanSub = String(qSub || "").trim();
    if (!cleanSub || cleanSub.toLowerCase() === "umum") return;
    for (const rawId of idCandidates) {
      const k = String(rawId ?? "").trim();
      if (k && !qIdToSub.has(k)) {
        qIdToSub.set(k, cleanSub);
      }
    }
    const ntxt = normalizeQuestionMatchTextForRepair(qText);
    if (ntxt && !qTextToSub.has(ntxt)) {
      qTextToSub.set(ntxt, cleanSub);
    }
  };

  for (const [qKey, qRow] of store.questions.entries()) {
    registerQuestionMeta(
      [qKey, qRow?.question_key, qRow?.raw_data?.id],
      resolveQuestionSubjectNonUmum(qRow),
      qRow?.raw_data?.question
    );
  }
  for (const rec of store.examResults) {
    if (rec && String(rec.student_nisn || "").trim() === "__CBT_QUESTION_ROW__") {
      registerQuestionMeta(
        [rec.exam_title, rec.raw_data?.id],
        resolveQuestionSubjectNonUmum(rec),
        rec.raw_data?.question
      );
    }
  }
  const stateQs = getStateValue(store, "cbt_questions");
  if (Array.isArray(stateQs)) {
    for (const sq of stateQs) {
      if (!sq || typeof sq !== "object") continue;
      registerQuestionMeta([sq.id], sq.subject, sq.question);
    }
  }

  for (const rec of store.examResults) {
    if (!rec) continue;
    const nisn = String(rec.student_nisn || "").trim();
    if (
      ["__CBT_STATE__", "__CBT_QUESTION_ROW__"].includes(nisn) ||
      String(rec.exam_title || "") === "__CBT_LIVE_SESSION__"
    ) {
      continue;
    }
    checkedCount++;
    const details = Array.isArray(rec.raw_data?.detailedAnswers)
      ? rec.raw_data.detailedAnswers
      : [];

    let totalMatched = 0;
    const countsById = new Map();
    for (const da of details) {
      const qid = String(da?.questionId ?? "").trim();
      if (!qid) continue;
      const qSub = qIdToSub.get(qid) || "";
      if (qSub && qSub.toLowerCase() !== "umum") {
        totalMatched++;
        countsById.set(qSub, (countsById.get(qSub) || 0) + 1);
      }
    }

    let trueSub = null;
    let topCnt = 0;
    if (totalMatched > 0) {
      for (const [subName, cnt] of Array.from(countsById.entries()).sort((a, b) =>
        b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])
      )) {
        trueSub = subName;
        topCnt = cnt;
        break;
      }
    } else if (details.length > 0) {
      const countsByTxt = new Map();
      for (const da of details) {
        const ntxt = normalizeQuestionMatchTextForRepair(da?.questionText);
        if (!ntxt) continue;
        const qSub = qTextToSub.get(ntxt);
        if (qSub) {
          totalMatched++;
          countsByTxt.set(qSub, (countsByTxt.get(qSub) || 0) + 1);
        }
      }
      for (const [subName, cnt] of Array.from(countsByTxt.entries()).sort((a, b) =>
        b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])
      )) {
        trueSub = subName;
        topCnt = cnt;
        break;
      }
    }

    if (trueSub && totalMatched > 0 && topCnt * 2 > totalMatched) {
      const oldSub = String(rec.subject || "").trim();
      if (
        oldSub.toLowerCase() !== trueSub.toLowerCase() &&
        (!oldSub || oldSub.toLowerCase() === "umum" || !cbtSubjectsEquivalent(oldSub, trueSub))
      ) {
        rec.subject = trueSub;
        if (rec.raw_data && typeof rec.raw_data === "object") {
          rec.raw_data.subject = trueSub;
        }

        const oldKey = `${nisn.toUpperCase()}__${oldSub.toLowerCase()}`;
        const newKey = `${nisn.toUpperCase()}__${trueSub.toLowerCase()}`;
        if (oldKey !== newKey) {
          const oldSess = store.studentSessions.get(oldKey);
          if (
            oldSess &&
            String(oldSess.status || "") === "completed" &&
            (String(oldSess.completed_at || "") === String(rec.completed_at || "") ||
              Number(oldSess.final_score ?? -1) === Number(rec.final_score ?? -2))
          ) {
            const newExists = store.studentSessions.has(newKey);
            const otherOldRes = store.examResults.filter(
              (r) =>
                String(r.student_nisn || "").trim().toUpperCase() === nisn.toUpperCase() &&
                String(r.subject || "").trim().toLowerCase() === oldSub.toLowerCase() &&
                !["__CBT_STATE__", "__CBT_QUESTION_ROW__"].includes(r.student_nisn) &&
                r.exam_title !== "__CBT_LIVE_SESSION__"
            ).length;
            if (otherOldRes === 0) {
              if (!newExists) {
                store.studentSessions.delete(oldKey);
                oldSess.session_key = newKey;
                oldSess.subject = trueSub;
                if (oldSess.raw_data && typeof oldSess.raw_data === "object") {
                  oldSess.raw_data.subject = trueSub;
                }
                store.studentSessions.set(newKey, oldSess);
              } else {
                store.studentSessions.delete(oldKey);
              }
            } else if (!newExists) {
              const cloned = deepClone(oldSess);
              cloned.session_key = newKey;
              cloned.subject = trueSub;
              if (cloned.raw_data && typeof cloned.raw_data === "object") {
                cloned.raw_data.subject = trueSub;
              }
              store.studentSessions.set(newKey, cloned);
            }
          }
        }
        repairedCount++;
      } else if (rec.subject && rec.raw_data && typeof rec.raw_data === "object" && rec.raw_data.subject !== rec.subject) {
        rec.raw_data.subject = rec.subject;
      }
    } else if (rec.subject && rec.raw_data && typeof rec.raw_data === "object" && rec.raw_data.subject !== rec.subject) {
      rec.raw_data.subject = rec.subject;
    }
  }

  return { success: true, repairedCount, checkedCount };
}

// =========================================================================
// RPC IMPLEMENTATIONS
// =========================================================================

function verifyTeacherPinInternal(store, identifier, pin) {
  const id = String(identifier || "").trim().toLowerCase();
  const pinStr = String(pin || "").trim();
  if (!id || !pinStr) {
    return { valid: false, message: "Username/NIP dan PIN wajib diisi." };
  }
  const teachers = getStateValue(store, "cbt_teachers_list");
  if (!Array.isArray(teachers) || teachers.length === 0) {
    return { valid: false, not_seeded: true };
  }

  const cfg = getStateValue(store, "cbt_config");
  const cfgPin =
    cfg && typeof cfg === "object" && cfg.adminPin
      ? String(cfg.adminPin).trim()
      : "";

  let found =
    teachers.find(
      (t) =>
        t &&
        String(t.nip || "").trim().toLowerCase() === id &&
        String(t.pin || "").trim() === pinStr
    ) ||
    teachers.find(
      (t) =>
        t &&
        String(t.id || "").trim().toLowerCase() === id &&
        String(t.pin || "").trim() === pinStr
    ) ||
    teachers.find(
      (t) =>
        t &&
        String(t.name || "").trim().toLowerCase() === id &&
        String(t.pin || "").trim() === pinStr
    ) ||
    null;

  let isAdmin = false;
  if (
    !found &&
    ["admin", "proktor", "superadmin", "198501012010011001"].includes(id)
  ) {
    found =
      teachers.find((t) => t && (t.role === "admin" || t.id === "admin")) ||
      null;
    isAdmin = true;
  }

  if (!found) {
    found =
      teachers.find(
        (t) =>
          t &&
          (String(t.nip || "").trim().toLowerCase() === id ||
            String(t.id || "").trim().toLowerCase() === id ||
            String(t.name || "").trim().toLowerCase() === id)
      ) || null;
  }

  if (!found) {
    return { valid: false, message: "Username / NIP tidak terdaftar." };
  }

  if (found.role === "admin" || found.id === "admin") isAdmin = true;
  const foundPin = String(found.pin || "").trim();
  if (pinStr === foundPin || (isAdmin && cfgPin && pinStr === cfgPin)) {
    const { pin: _drop, ...cleanTeacher } = found;
    return { valid: true, teacher: cleanTeacher };
  }

  return { valid: false, message: "PIN / Kata Sandi salah!" };
}

function rpcVerifyTeacherLogin(store, identifier, pin) {
  const res = verifyTeacherPinInternal(store, identifier, pin);
  if (res.valid) {
    return { success: true, teacher: res.teacher };
  }
  return {
    success: false,
    not_seeded: Boolean(res.not_seeded),
    message: res.message || "Username / NIP atau PIN salah.",
  };
}

function cleanMockNisn(raw) {
  return String(raw ?? "")
    .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, "")
    .trim()
    .replace(/^'+/, "")
    .replace(/\.0+$/, "")
    .replace(/[^A-Za-z0-9]/g, "")
    .toUpperCase();
}

function cleanMockStudentPassword(raw) {
  return String(raw ?? "")
    .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, "")
    .trim();
}

function rpcVerifyStudentLogin(store, nisn, password) {
  const cleanNisn = cleanMockNisn(nisn);
  const noZero = cleanNisn.replace(/^0+/, "");
  const cleanPass = cleanMockStudentPassword(password);
  if (!cleanNisn || !cleanPass) {
    return {
      success: false,
      message: "Harap lengkapi NISN dan kata sandi!",
    };
  }
  const students = getStateValue(store, "cbt_students_list");
  if (!Array.isArray(students) || students.length === 0) {
    return { success: false, not_seeded: true };
  }

  const exactMatches = students.filter(
    (s) => s && cleanMockNisn(s.nisn) === cleanNisn
  );
  let stu =
    exactMatches.find(
      (s) => (cleanMockStudentPassword(s.password) || "123") === cleanPass
    ) ||
    exactMatches[0] ||
    null;

  if (!stu && noZero) {
    const matches = students.filter(
      (s) => s && cleanMockNisn(s.nisn).replace(/^0+/, "") === noZero
    );
    if (matches.length === 1) {
      stu = matches[0];
    } else if (matches.length > 1) {
      const passMatches = matches.filter(
        (s) => (cleanMockStudentPassword(s.password) || "123") === cleanPass
      );
      if (passMatches.length >= 1) {
        stu = passMatches[0];
      } else {
        return {
          success: false,
          message:
            "Password akun siswa salah! Silakan periksa kartu peserta ujian Anda.",
        };
      }
    }
  }

  if (!stu) {
    return {
      success: false,
      message: "NISN tidak terdaftar di pangkalan data SMP NEGERI 2 PACET!",
    };
  }

  const expectedPass = cleanMockStudentPassword(stu.password) || "123";
  if (expectedPass !== cleanPass) {
    return {
      success: false,
      message:
        "Password akun siswa salah! Silakan periksa kartu peserta ujian Anda.",
    };
  }

  const room = String(
    stu.examRoom || stu.room || stu.ruang || ""
  ).trim();
  return {
    success: true,
    student: {
      nisn: String(stu.nisn || "").trim(),
      name: stu.name || "-",
      class: stu.class || "Umum",
      examRoom: room,
    },
  };
}

function rpcLookupStudentHint(store, nisn) {
  const cleanNisn = cleanMockNisn(nisn);
  const noZero = cleanNisn.replace(/^0+/, "");
  if (cleanNisn.length < 4) return { found: false };

  const students = getStateValue(store, "cbt_students_list");
  if (!Array.isArray(students)) return { found: false };

  let stu =
    students.find((s) => s && cleanMockNisn(s.nisn) === cleanNisn) || null;

  if (!stu && noZero.length >= 4) {
    const matches = students.filter(
      (s) => s && cleanMockNisn(s.nisn).replace(/^0+/, "") === noZero
    );
    if (matches.length === 1) stu = matches[0];
  }

  if (!stu) return { found: false };
  const room = String(
    stu.examRoom || stu.room || stu.ruang || ""
  ).trim();
  return {
    found: true,
    name: stu.name || "-",
    class: stu.class || "Umum",
    examRoom: room,
  };
}

function syncQuestionVaultInternal(
  store,
  actorRole,
  pQuestions = null,
  pDeleteKey = null,
  pReplaceAll = false
) {
  const role = String(actorRole || "guru").trim().toLowerCase();
  if (role !== "admin" && role !== "guru") {
    return {
      success: false,
      unauthorized: true,
      message: "Akses brankas soal & kunci jawaban tertutup untuk peran ini.",
    };
  }

  const nowIso = new Date().toISOString();

  if (
    pReplaceAll &&
    (!Array.isArray(pQuestions) || pQuestions.length === 0)
  ) {
    store.questionKeys.clear();
    store.questions.clear();
    emitCbtRealtimeEvent({ table: "cbt_questions", op: "CLEAR" });
    return { success: true, count: 0, cleared: true };
  }

  const delKey = String(pDeleteKey || "").trim();
  if (delKey) {
    store.questionKeys.delete(delKey);
    store.questions.delete(delKey);
    emitCbtRealtimeEvent({
      table: "cbt_questions",
      op: "DELETE",
      questionKey: delKey,
    });
    return { success: true, deleted: delKey };
  }

  if (Array.isArray(pQuestions)) {
    const incomingKeys = new Set();
    let count = 0;

    for (const item of pQuestions) {
      if (!item || typeof item !== "object") continue;
      const qRaw =
        item.raw_data && typeof item.raw_data === "object"
          ? item.raw_data
          : item;
      const qKey = String(item.question_key ?? qRaw.id ?? "").trim();
      if (!qKey) continue;

      incomingKeys.add(qKey);
      const qType = String(qRaw.type || "single").trim() || "single";
      const qSub = String(qRaw.subject || "Umum").trim() || "Umum";

      let corrAns = null;
      if (qRaw.correctAnswer !== undefined && qRaw.correctAnswer !== null) {
        if (Array.isArray(qRaw.correctAnswer)) {
          if (qRaw.correctAnswer.length > 0) corrAns = deepClone(qRaw.correctAnswer);
        } else if (String(qRaw.correctAnswer).trim() !== "") {
          corrAns = deepClone(qRaw.correctAnswer);
        }
      }

      let stmtsKeys = null;
      if (Array.isArray(qRaw.statements)) {
        const hasStmtKeys = qRaw.statements.some(
          (s) =>
            s &&
            s.correct !== undefined &&
            s.correct !== null &&
            String(s.correct).trim() !== ""
        );
        if (hasStmtKeys) {
          stmtsKeys = qRaw.statements.map((s) => ({
            id: s?.id,
            text: s?.text,
            correct: s?.correct,
          }));
        }
      }

      if (
        corrAns === null &&
        stmtsKeys === null &&
        qType.toLowerCase() !== "passage"
      ) {
        const normText = normalizeQuestionMatchText(qRaw.question);
        const optsSig = buildQuestionOptionsSig(qRaw);

        const existingKey = store.questionKeys.get(qKey);
        if (
          existingKey &&
          questionHasKey(qType, existingKey.correct_answer, existingKey.statements)
        ) {
          corrAns = existingKey.correct_answer;
          stmtsKeys = existingKey.statements;
        } else if (normText.length >= 6) {
          for (const [donorQKey, qRow] of store.questions.entries()) {
            const kRow = store.questionKeys.get(donorQKey);
            if (!kRow) continue;
            if (
              qRow.subject.trim().toLowerCase() === qSub.toLowerCase() &&
              String(qRow.raw_data?.type || qRow.q_type || "single")
                .trim()
                .toLowerCase() === qType.toLowerCase() &&
              normalizeQuestionMatchText(qRow.raw_data?.question) === normText &&
              questionHasKey(qType, kRow.correct_answer, kRow.statements)
            ) {
              corrAns = kRow.correct_answer;
              stmtsKeys = kRow.statements;
              break;
            }
          }
        }
        if (corrAns === null && stmtsKeys === null && optsSig.length >= 8) {
          for (const [donorQKey, qRow] of store.questions.entries()) {
            const kRow = store.questionKeys.get(donorQKey);
            if (!kRow) continue;
            if (
              qRow.subject.trim().toLowerCase() === qSub.toLowerCase() &&
              String(qRow.raw_data?.type || qRow.q_type || "single")
                .trim()
                .toLowerCase() === qType.toLowerCase() &&
              buildQuestionOptionsSig(qRow.raw_data) === optsSig &&
              questionHasKey(qType, kRow.correct_answer, kRow.statements)
            ) {
              corrAns = kRow.correct_answer;
              stmtsKeys = kRow.statements;
              break;
            }
          }
        }
      }

      if (corrAns !== null || stmtsKeys !== null) {
        const prevK = store.questionKeys.get(qKey);
        store.questionKeys.set(qKey, {
          question_key: qKey,
          q_type: qType,
          correct_answer:
            corrAns !== null ? deepClone(corrAns) : prevK?.correct_answer ?? null,
          statements:
            stmtsKeys !== null ? deepClone(stmtsKeys) : prevK?.statements ?? null,
          updated_at: nowIso,
        });
      }

      store.questions.set(qKey, {
        question_key: qKey,
        subject: qSub,
        class_level:
          String(qRaw.classLevel || "").trim() || "Semua Kelas",
        created_by: String(qRaw.createdBy || ""),
        q_type: qType,
        updated_at: nowIso,
        raw_data: stripQuestionKeys(qRaw),
      });
      count++;
    }

    if (pReplaceAll && incomingKeys.size > 0) {
      for (const existingKey of Array.from(store.questions.keys())) {
        if (!incomingKeys.has(existingKey)) store.questions.delete(existingKey);
      }
      for (const existingKey of Array.from(store.questionKeys.keys())) {
        if (!incomingKeys.has(existingKey)) {
          store.questionKeys.delete(existingKey);
        }
      }
    }

    emitCbtRealtimeEvent({ table: "cbt_questions", op: "UPSERT" });
    return { success: true, count };
  }

  // Read mode: merge raw_data + keys
  const sortedEntries = Array.from(store.questions.values()).sort((a, b) => {
    const sa = Number(a.raw_data?.sortOrder);
    const sb = Number(b.raw_data?.sortOrder);
    const na = Number.isFinite(sa) ? sa : 999999999;
    const nb = Number.isFinite(sb) ? sb : 999999999;
    if (na !== nb) return na - nb;
    return String(a.question_key).localeCompare(String(b.question_key));
  });

  const rows = sortedEntries.map((q) => {
    const raw = deepClone(q.raw_data);
    const k = store.questionKeys.get(q.question_key);
    if (!k) return raw;

    const qType = String(raw.type || q.q_type || "single");
    if (qType === "true_false") {
      const qStmts = Array.isArray(raw.statements) ? raw.statements : [];
      const kStmts = Array.isArray(k.statements) ? k.statements : [];
      raw.statements = qStmts.map((qs, idx) => {
        let matched =
          kStmts.find((ks) => ks?.id !== undefined && ks.id === qs?.id) ||
          kStmts.find(
            (ks) =>
              String(ks?.text || "").trim().toLowerCase() &&
              String(ks?.text || "").trim().toLowerCase() ===
                String(qs?.text || "").trim().toLowerCase()
          );
        if (!matched && kStmts.length === qStmts.length) {
          matched = kStmts[idx];
        }
        return {
          id: qs?.id,
          text: qs?.text,
          correct: matched?.correct ?? qs?.correct,
        };
      });
    } else if (k.correct_answer !== null && k.correct_answer !== undefined) {
      raw.correctAnswer = deepClone(k.correct_answer);
    }
    return raw;
  });

  return { success: true, rows };
}

function rpcGradeAndSubmitExam(store, payload = {}) {
  const student =
    payload.student && typeof payload.student === "object"
      ? payload.student
      : {};
  const examTitle = String(payload.examTitle || "Ujian CBT");
  let subject = String(payload.subject || "").trim() || "Umum";
  const attempt = Math.max(1, parseInt(String(payload.attemptNumber || 1), 10) || 1);
  const completedAt =
    String(payload.completedAt || "").trim() || formatWibCompletedAt();
  const durationUsed = Math.max(
    0,
    parseInt(String(payload.durationUsedSeconds || 0), 10) || 0
  );
  const cheatCount = Math.max(
    0,
    parseInt(String(payload.cheatCount || 0), 10) || 0
  );
  const cheatLogs = Array.isArray(payload.cheatLogs) ? payload.cheatLogs : [];
  const finishReason = String(
    payload.finishReason || "Selesai mandiri oleh peserta"
  );
  const qIds = Array.isArray(payload.questionIds) ? payload.questionIds : [];
  const answers =
    payload.answers && typeof payload.answers === "object"
      ? payload.answers
      : {};

  const nisn = String(student.nisn || "").trim();
  if (!nisn || nisn.length > 64) {
    return { success: false, message: "Identitas NISN peserta tidak valid." };
  }

  const studentsList = getStateValue(store, "cbt_students_list");
  if (Array.isArray(studentsList) && studentsList.length > 0) {
    const norm = (v) => String(v || "").trim().replace(/\s+/g, "").toUpperCase();
    const stuNorm = norm(nisn);
    const stuNoZero = stuNorm.replace(/^0+/, "");
    const foundStu = studentsList.some((s) => {
      const sn = norm(s?.nisn);
      return sn === stuNorm || (stuNoZero && sn.replace(/^0+/, "") === stuNoZero);
    });
    if (!foundStu) {
      return {
        success: false,
        message: "Peserta tidak terdaftar di daftar siswa sekolah.",
      };
    }
  }

  const resId =
    String(payload.id || "").trim() ||
    `RES_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`;

  // Idempotency check
  const existing = store.examResults.find(
    (r) =>
      r.student_nisn === nisn &&
      r.raw_data &&
      typeof r.raw_data === "object" &&
      r.raw_data.id === resId
  );
  if (existing) {
    const fsScore = Number(existing.final_score || 0);
    return {
      success: true,
      duplicate: true,
      receipt: {
        id: resId,
        student,
        examTitle,
        subject: String(existing.subject || "").trim() || subject,
        attemptNumber: attempt,
        completedAt: existing.completed_at || completedAt,
        totalQuestions: existing.total_questions ?? qIds.length,
        cheatCount: existing.cheat_count ?? cheatCount,
        finishReason: existing.finish_reason || finishReason,
        isRemedial: fsScore < 75,
        remedialStatus: fsScore < 75 ? "Remedial" : "Tidak Remedial",
      },
    };
  }

  // Guard Integritas Mapel: verifikasi mapel terhadap butir soal yang benar-benar dikerjakan siswa
  if (qIds.length > 0) {
    let totalQSubCnt = 0;
    const subCounts = new Map();
    const qSubByAnyId = new Map();
    for (const [qKey, qRow] of store.questions.entries()) {
      const qSub = resolveQuestionSubjectNonUmum(qRow);
      if (!qSub) continue;
      if (qKey && !qSubByAnyId.has(qKey)) qSubByAnyId.set(qKey, qSub);
      const rawId = String(qRow?.raw_data?.id ?? "").trim();
      if (rawId && !qSubByAnyId.has(rawId)) qSubByAnyId.set(rawId, qSub);
    }
    for (const rec of store.examResults) {
      if (rec && String(rec.student_nisn || "").trim() === "__CBT_QUESTION_ROW__") {
        const qSub = resolveQuestionSubjectNonUmum(rec);
        if (!qSub) continue;
        for (const cand of [rec.exam_title, rec.raw_data?.id]) {
          const cid = String(cand ?? "").trim();
          if (cid && !qSubByAnyId.has(cid)) qSubByAnyId.set(cid, qSub);
        }
      }
    }
    for (const qidRaw of qIds) {
      const qid = String(qidRaw ?? "").trim();
      const qSub = qSubByAnyId.get(qid) || "";
      if (qSub && qSub.toLowerCase() !== "umum") {
        totalQSubCnt++;
        subCounts.set(qSub, (subCounts.get(qSub) || 0) + 1);
      }
    }
    if (totalQSubCnt > 0) {
      const sortedSubs = Array.from(subCounts.entries()).sort((a, b) =>
        b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])
      );
      const [dominantSub, dominantCnt] = sortedSubs[0];
      if (dominantSub && dominantCnt * 2 > totalQSubCnt) {
        if (
          !subject ||
          subject.toLowerCase() === "umum" ||
          !cbtSubjectsEquivalent(subject, dominantSub)
        ) {
          subject = dominantSub;
        }
      }
    }
  }

  // Max attempts check
  const cfg = getStateValue(store, "cbt_config");
  const scheds = getStateValue(store, "cbt_exam_schedules");
  let maxAttempts = null;
  if (cfg && typeof cfg === "object") {
    if (cfg.subjectMaxAttempts && typeof cfg.subjectMaxAttempts === "object") {
      for (const [k, v] of Object.entries(cfg.subjectMaxAttempts)) {
        if (
          (k.trim().toLowerCase() === subject.trim().toLowerCase() ||
            cbtSubjectsEquivalent(k, subject)) &&
          /^\d+$/.test(String(v))
        ) {
          maxAttempts = Math.max(1, parseInt(String(v), 10));
          break;
        }
      }
    }
    if (!maxAttempts && /^\d+$/.test(String(cfg.maxAttempts || ""))) {
      maxAttempts = Math.max(1, parseInt(String(cfg.maxAttempts), 10));
    }
  }
  if (Array.isArray(scheds)) {
    for (const sch of scheds) {
      const isAct = Boolean(sch?.isActive ?? sch?.active);
      if (
        isAct &&
        (String(sch?.subject || "").trim().toLowerCase() ===
          subject.trim().toLowerCase() ||
          cbtSubjectsEquivalent(sch?.subject, subject)) &&
        /^\d+$/.test(String(sch?.maxAttempts || ""))
      ) {
        maxAttempts = Math.max(1, parseInt(String(sch.maxAttempts), 10));
        break;
      }
    }
  }
  maxAttempts = Math.max(1, maxAttempts || 1);

  const existingAttempts = store.examResults.filter(
    (r) =>
      String(r.student_nisn || "").trim().toUpperCase() === nisn.toUpperCase() &&
      (String(r.subject || "").trim().toLowerCase() ===
        subject.trim().toLowerCase() ||
        cbtSubjectsEquivalent(r.subject, subject)) &&
      !["__CBT_STATE__", "__CBT_QUESTION_ROW__"].includes(r.student_nisn) &&
      r.exam_title !== "__CBT_LIVE_SESSION__"
  ).length;

  if (existingAttempts >= maxAttempts) {
    return {
      success: false,
      maxAttemptsReached: true,
      message: `Batas percobaan ujian (${maxAttempts}x) untuk mata pelajaran "${subject}" telah tercapai.`,
    };
  }

  let totalEarned = 0;
  let maxPoints = 0;
  let correctCnt = 0;
  let incorrectCnt = 0;
  let unattemptedCnt = 0;
  let matchedCnt = 0;
  let idx = 0;
  const details = [];

  for (const qidRaw of qIds) {
    idx++;
    const qid = String(qidRaw ?? "").trim();
    const qRow = store.questions.get(qid);
    if (!qRow || !qRow.raw_data) continue;
    matchedCnt++;
    const qraw = qRow.raw_data;
    const kraw = store.questionKeys.get(qid);
    const qType = String(qraw.type || "single");
    const weight = Math.max(1, Number(qraw.weight ?? 10) || 10);
    maxPoints += weight;

    const ansObj = answers[qid];
    const stuAns = ansObj !== undefined && ansObj !== null ? ansObj.answer : null;

    let earned = 0;
    let isFullyCorrect = false;
    let status = "unattempted";
    let stuDisplay = "-";
    let corDisplay = "-";
    let corVal = null;

    if (qType === "single") {
      const corSingle = String(
        kraw?.correct_answer ?? qraw.correctAnswer ?? "-"
      );
      corVal = corSingle;
      corDisplay = corSingle || "-";
      const stuSingle =
        typeof stuAns === "string" ? stuAns : stuAns != null ? String(stuAns) : null;
      stuDisplay = stuSingle || "-";

      if (!stuSingle) {
        unattemptedCnt++;
        status = "unattempted";
      } else if (stuSingle === corSingle) {
        earned = weight;
        isFullyCorrect = true;
        correctCnt++;
        status = "correct";
      } else {
        incorrectCnt++;
        status = "incorrect";
      }
    } else if (qType === "multiple") {
      const rawCor = kraw?.correct_answer ?? qraw.correctAnswer ?? [];
      const corKeys = Array.isArray(rawCor)
        ? rawCor.map(String)
        : typeof rawCor === "string"
        ? [rawCor]
        : [];
      corVal = corKeys;
      const stuKeys = Array.isArray(stuAns) ? stuAns.map(String) : [];
      corDisplay = corKeys.length > 0 ? corKeys.join(",") : "-";
      stuDisplay = stuKeys.length > 0 ? stuKeys.join(",") : "-";

      if (stuKeys.length === 0) {
        unattemptedCnt++;
        status = "unattempted";
      } else {
        const corSelected = stuKeys.filter((k) => corKeys.includes(k)).length;
        const incSelected = stuKeys.filter((k) => !corKeys.includes(k)).length;
        if (
          corKeys.length > 0 &&
          corSelected === corKeys.length &&
          incSelected === 0
        ) {
          earned = weight;
          isFullyCorrect = true;
          correctCnt++;
          status = "correct";
        } else if (corKeys.length > 0 && corSelected > 0 && incSelected === 0) {
          earned = Math.round((corSelected / corKeys.length) * weight);
          if (earned > 0) correctCnt++;
          else incorrectCnt++;
          status = "incorrect";
        } else {
          incorrectCnt++;
          status = "incorrect";
        }
      }
    } else if (qType === "true_false") {
      const stmts = Array.isArray(kraw?.statements)
        ? kraw.statements
        : Array.isArray(qraw.statements)
        ? qraw.statements
        : [];
      const stmtLen = stmts.length;
      let stmtCorCnt = 0;
      let hasAnyTf = false;
      let allTfAnswered = stmtLen > 0;
      const corArr = [];
      const stuArr = [];

      for (const st of stmts) {
        const corV = String(st?.correct || "");
        const givenV =
          stuAns && typeof stuAns === "object"
            ? String(stuAns[st?.id] || "")
            : "";
        corArr.push(corV || "-");
        stuArr.push(givenV || "-");
        if (givenV) hasAnyTf = true;
        else allTfAnswered = false;
        if (givenV && givenV === corV) stmtCorCnt++;
      }

      corDisplay = corArr.length > 0 ? corArr.join(",") : "-";
      stuDisplay = hasAnyTf ? stuArr.join(",") : "-";
      corVal = corDisplay;

      if (!allTfAnswered) {
        unattemptedCnt++;
        status = "unattempted";
      } else {
        earned = Math.round((stmtCorCnt / stmtLen) * weight);
        if (stmtCorCnt === stmtLen) {
          isFullyCorrect = true;
          correctCnt++;
          status = "correct";
        } else {
          incorrectCnt++;
          status = "incorrect";
        }
      }
    }

    totalEarned += earned;
    details.push({
      questionNumber: idx,
      questionId: qraw.id,
      type: qType,
      questionText: qraw.question,
      studentAnswer: stuAns,
      correctAnswer: corVal,
      studentAnswerDisplay: stuDisplay,
      correctAnswerDisplay: corDisplay,
      status,
      earnedScore: earned,
      maxScore: weight,
      isFullyCorrect,
    });
  }

  if (qIds.length > 0 && matchedCnt === 0) {
    return {
      success: false,
      not_seeded: true,
      message: "Bank soal Cloud belum tersinkron.",
    };
  }

  const finalScore =
    maxPoints > 0 ? Math.round((totalEarned / maxPoints) * 100) : 0;

  const fullRecord = {
    id: resId,
    student,
    examTitle,
    subject,
    attemptNumber: attempt,
    completedAt,
    durationUsedSeconds: durationUsed,
    correctCount: correctCnt,
    incorrectCount: incorrectCnt,
    unattemptedCount: unattemptedCnt,
    totalQuestions: idx,
    totalEarnedPoints: totalEarned,
    maxPossiblePoints: maxPoints,
    finalScore,
    cheatCount,
    cheatLogs,
    finishReason,
    detailedAnswers: details,
  };

  const nowIso = new Date().toISOString();
  const rowId = store.nextResultId++;
  store.examResults.push({
    id: rowId,
    student_name: student.name || "-",
    student_nisn: nisn,
    student_class: student.class || "Umum",
    exam_title: examTitle,
    subject,
    final_score: finalScore,
    correct_count: correctCnt,
    incorrect_count: incorrectCnt,
    unattempted_count: unattemptedCnt,
    total_questions: idx,
    cheat_count: cheatCount,
    completed_at: completedAt,
    finish_reason: finishReason,
    raw_data: fullRecord,
    created_at: nowIso,
  });

  const sessKey = `${nisn.toUpperCase()}__${subject.trim().toLowerCase()}`;
  const prevSess = store.studentSessions.get(sessKey);
  const examRoom = String(
    student.examRoom || student.room || ""
  ).trim();
  const answeredCount = Math.max(0, idx - unattemptedCnt);
  store.studentSessions.set(sessKey, {
    session_key: sessKey,
    student_nisn: nisn,
    student_name: student.name || "-",
    student_class: student.class || "Umum",
    subject,
    status: "completed",
    attempt_number: attempt,
    answered_count: answeredCount,
    total_questions: idx,
    remaining_seconds: 0,
    cheat_count: cheatCount,
    final_score: finalScore,
    login_at: prevSess?.login_at || nowIso,
    started_at: prevSess?.started_at || nowIso,
    completed_at: completedAt,
    updated_at: nowIso,
    raw_data: {
      nisn,
      name: student.name || "-",
      class: student.class || "Umum",
      examRoom,
      subject,
      status: "completed",
      attemptNumber: attempt,
      answeredCount,
      totalQuestions: idx,
      remainingSeconds: 0,
      cheatCount,
      finalScore,
      finishReason,
      completedAt,
      updatedAt: nowIso,
    },
  });

  return {
    success: true,
    receipt: {
      id: resId,
      student,
      examTitle,
      subject,
      attemptNumber: attempt,
      completedAt,
      totalQuestions: idx,
      cheatCount,
      finishReason,
      isRemedial: finalScore < 75,
      remedialStatus: finalScore < 75 ? "Remedial" : "Tidak Remedial",
    },
  };
}

function rpcGetPublicExamConfig(store) {
  const cfg = getStateValue(store, "cbt_config");
  const schoolCfg = getStateValue(store, "cbt_school_config");
  const scheds = getStateValue(store, "cbt_exam_schedules");
  const migrated = getStateValue(store, "cbt_questions_migrated_v1");

  const state = {};
  if (schoolCfg && typeof schoolCfg === "object" && !Array.isArray(schoolCfg)) {
    state.cbt_school_config = sanitizeSchoolConfigForPublic(schoolCfg);
  }
  if (cfg && typeof cfg === "object" && !Array.isArray(cfg)) {
    state.cbt_config = sanitizeConfigObject(cfg);
  }
  if (Array.isArray(scheds)) {
    state.cbt_exam_schedules = sanitizeSchedulesArray(scheds);
  }
  if (migrated !== null && migrated !== undefined) {
    state.cbt_questions_migrated_v1 = deepClone(migrated);
  }
  return { success: true, state };
}

function syncTokenVaultInternal(
  store,
  actorRole,
  configToken = null,
  scheduleTokens = null,
  mode = "read"
) {
  const role = String(actorRole || "guru").trim().toLowerCase();
  if (!["admin", "guru", "pengawas"].includes(role)) {
    return {
      success: false,
      unauthorized: true,
      message: "Autentikasi staf gagal.",
    };
  }

  const nowIso = new Date().toISOString();
  if (String(mode || "read").toLowerCase() === "write") {
    if (role !== "admin") {
      return {
        success: false,
        unauthorized: true,
        message: "Hanya Admin yang dapat mengubah token ujian.",
      };
    }

    if (configToken && String(configToken).trim()) {
      store.examTokens.set("config", {
        token_key: "config",
        token_value: String(configToken).trim().toUpperCase(),
        updated_at: nowIso,
      });
    }

    if (Array.isArray(scheduleTokens)) {
      for (const k of Array.from(store.examTokens.keys())) {
        if (k.startsWith("schedule:")) store.examTokens.delete(k);
      }
      for (const item of scheduleTokens) {
        const sid = String(item?.id || "").trim();
        const tok = String(item?.token || "").trim().toUpperCase();
        if (sid && tok) {
          store.examTokens.set(`schedule:${sid}`, {
            token_key: `schedule:${sid}`,
            token_value: tok,
            updated_at: nowIso,
          });
        }
      }
    }

    const cfgRow = store.schoolState.get("cbt_config");
    if (cfgRow && cfgRow.value && typeof cfgRow.value === "object") {
      cfgRow.value = sanitizeConfigObject(cfgRow.value);
      cfgRow.updated_at = nowIso;
    }
    const schRow = store.schoolState.get("cbt_exam_schedules");
    if (schRow && Array.isArray(schRow.value)) {
      schRow.value = sanitizeSchedulesArray(schRow.value);
      schRow.updated_at = nowIso;
    }

    return { success: true };
  }

  let cfgToken = store.examTokens.get("config")?.token_value || "";
  if (!cfgToken) {
    const cfg = getStateValue(store, "cbt_config");
    cfgToken = String(cfg?.examToken || "").trim().toUpperCase();
  }

  const schedTokensObj = {};
  for (const [k, v] of store.examTokens.entries()) {
    if (k.startsWith("schedule:")) {
      const sid = k.slice("schedule:".length);
      if (sid) schedTokensObj[sid] = v.token_value;
    }
  }
  const scheds = getStateValue(store, "cbt_exam_schedules");
  if (Array.isArray(scheds)) {
    for (const item of scheds) {
      const sid = String(item?.id || "").trim();
      const tok = String(item?.token || "").trim().toUpperCase();
      if (sid && tok && !schedTokensObj[sid]) {
        schedTokensObj[sid] = tok;
      }
    }
  }

  return {
    success: true,
    configToken: cfgToken || "CBT80M",
    scheduleTokens: schedTokensObj,
  };
}

function rpcVerifyExamToken(
  store,
  token,
  scheduleId = null,
  studentClass = null
) {
  const inputTok = String(token || "").trim().toUpperCase();
  const schedId = String(scheduleId || "").trim();
  const stuClass = String(studentClass || "").trim();

  if (!inputTok) {
    return {
      success: false,
      valid: false,
      message: "Harap masukkan Token Ujian!",
    };
  }

  const cfg = getStateValue(store, "cbt_config") || {};
  const scheds = getStateValue(store, "cbt_exam_schedules");
  let cfgToken =
    store.examTokens.get("config")?.token_value ||
    String(cfg.examToken || "").trim().toUpperCase() ||
    "CBT80M";

  let hasActive = false;
  let selected = null;
  let explicitSched = null;
  let explicitTokOk = false;
  let matchedExactId = null;
  let matchedClass = null;
  let matchedAny = null;
  let matchedClassCount = 0;
  let matchedAnyCount = 0;

  if (Array.isArray(scheds)) {
    for (const sch of scheds) {
      if (!sch || typeof sch !== "object") continue;
      const isAct = Boolean(sch.isActive ?? sch.active);
      if (!isAct) continue;
      hasActive = true;
      const schClass =
        String(sch.classLevel || sch.targetClass || "").trim() ||
        "Semua Kelas";

      const sid = String(sch.id || "").trim();
      if (schedId && sid === schedId) {
        explicitSched = sch;
      }

      if (
        !selected ||
        (schedId && sid === schedId) ||
        (stuClass &&
          cbtMatchesClassLevel(schClass, stuClass) &&
          !schedId)
      ) {
        selected = sch;
      }

      let schTok =
        (sid && store.examTokens.get(`schedule:${sid}`)?.token_value) ||
        String(sch.token || "").trim().toUpperCase() ||
        cfgToken;

      if (schTok === inputTok) {
        if (schedId && sid === schedId) {
          explicitTokOk = true;
        }
        matchedAnyCount++;
        if (!matchedAny) matchedAny = sch;
        if (schedId && sid === schedId) {
          if (!stuClass || cbtMatchesClassLevel(schClass, stuClass)) {
            matchedExactId = sch;
          } else if (!matchedExactId) {
            matchedExactId = sch;
          }
        }
        if (stuClass && cbtMatchesClassLevel(schClass, stuClass)) {
          matchedClassCount++;
          if (!matchedClass || (schedId && sid === schedId)) {
            matchedClass = sch;
          }
        }
      }
    }
  }

  if (hasActive) {
    let matched = null;
    if (explicitSched) {
      if (!explicitTokOk) {
        return {
          success: false,
          valid: false,
          message: `Token ujian "${inputTok}" tidak cocok dengan jadwal ujian (${
            explicitSched.subject || "-"
          }). Periksa kembali atau pilih mata pelajaran yang sesuai!`,
        };
      }
      matched = explicitSched;
    } else {
      if (
        (matchedClass && matchedClassCount > 1) ||
        (!matchedClass && !matchedExactId && matchedAnyCount > 1)
      ) {
        return {
          success: false,
          valid: false,
          ambiguous: true,
          message:
            "Ada beberapa mata pelajaran aktif dengan token yang sama. Silakan pilih Mata Pelajaran Ujian terlebih dahulu pada daftar di atas!",
        };
      }
      matched = matchedClass || matchedExactId || matchedAny;
    }
    if (!matched) {
      return {
        success: false,
        valid: false,
        message: `Token ujian "${inputTok}" tidak cocok dengan jadwal ujian (${
          selected?.subject || "-"
        }). Periksa kembali atau tanyakan kepada Pengawas Ruang!`,
      };
    }

    const schClass = String(
      matched.classLevel || matched.targetClass || ""
    ).trim();
    if (
      stuClass &&
      schClass &&
      !cbtMatchesClassLevel(schClass, stuClass)
    ) {
      return {
        success: false,
        valid: false,
        message: `⛔ Ujian Ditolak: Jadwal "${
          matched.subject || "-"
        }" (${schClass}) bukan untuk Kelas ${stuClass}. Pilih mata pelajaran lain yang sesuai kelas Anda.`,
      };
    }

    const { token: _dropTok, ...cleanSched } = matched;
    return {
      success: true,
      valid: true,
      mode: "schedule",
      schedule: cleanSched,
    };
  }

  if (inputTok !== cfgToken.toUpperCase()) {
    return {
      success: false,
      valid: false,
      message:
        "Token ujian salah! Periksa kembali atau tanyakan kepada Pengawas Ruang / Proktor.",
    };
  }

  if (
    stuClass &&
    cfg.targetClass &&
    !cbtMatchesClassLevel(cfg.targetClass, stuClass)
  ) {
    return {
      success: false,
      valid: false,
      message: `⛔ Ujian Ditolak: Ujian "${
        cfg.subject || "-"
      }" saat ini dikhususkan untuk ${cfg.targetClass || "-"}.`,
    };
  }

  return { success: true, valid: true, mode: "manual" };
}

function migrateAndRemapQuestionKeysInternal(store, dryRun = false) {
  let totalQ = 0;
  let alreadyKeyed = 0;
  for (const [qKey, qRow] of store.questions.entries()) {
    const t = String(qRow.raw_data?.type || qRow.q_type || "single").toLowerCase();
    if (t === "passage") continue;
    totalQ++;
    const kRow = store.questionKeys.get(qKey);
    if (kRow && questionHasKey(t, kRow.correct_answer, kRow.statements)) {
      alreadyKeyed++;
    }
  }
  return {
    success: true,
    dryRun: Boolean(dryRun),
    totalQuestions: totalQ,
    alreadyKeyed,
    migratedEmbedded: 0,
    remappedById: 0,
    remappedByText: 0,
    remappedByOptions: 0,
    remappedByIndexShift: 0,
    totalRecovered: 0,
    remainingMissingKeys: Math.max(0, totalQ - alreadyKeyed),
  };
}

function resetStudentAttemptByStaff(store, actorRole, nisn, subject = null) {
  const role = String(actorRole || "").trim().toLowerCase();
  if (!["admin", "pengawas"].includes(role)) {
    return {
      success: false,
      unauthorized: true,
      message:
        "Hanya Admin atau Pengawas Ruang yang dapat mereset percobaan siswa.",
    };
  }
  const normNisn = (val) =>
    String(val || "")
      .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, "")
      .trim()
      .replace(/\.0+$/, "")
      .replace(/[^A-Za-z0-9]/g, "")
      .toUpperCase();
  const cleanNisn = normNisn(nisn);
  if (!cleanNisn) {
    return { success: false, message: "NISN siswa wajib diisi." };
  }
  const stripZeroNisn = cleanNisn.replace(/^0+/, "");
  const isNisnMatch = (raw) => {
    const k = normNisn(raw);
    if (!k) return false;
    if (k === cleanNisn) return true;
    const ks = k.replace(/^0+/, "");
    return Boolean(stripZeroNisn && ks && ks === stripZeroNisn);
  };
  const baseSub = (val) =>
    String(val || "")
      .trim()
      .toLowerCase()
      .replace(/\s*\([^)]*\)\s*$/, "")
      .trim();
  const cleanSub = String(subject || "").trim().toLowerCase();
  const cleanBaseSub = baseSub(subject);
  const isSubMatch = (rawSub) => {
    if (!cleanSub) return true;
    const rs = String(rawSub || "").trim().toLowerCase();
    return rs === cleanSub || (cleanBaseSub && baseSub(rs) === cleanBaseSub);
  };

  let delResults = 0;
  store.examResults = store.examResults.filter((r) => {
    const isReal =
      !["__CBT_STATE__", "__CBT_QUESTION_ROW__"].includes(r.student_nisn);
    const matchNisn = isNisnMatch(r.student_nisn);
    const matchSub = isSubMatch(r.subject);
    if (isReal && matchNisn && matchSub) {
      delResults++;
      return false;
    }
    return true;
  });

  let delSessions = 0;
  for (const [sKey, sRow] of Array.from(store.studentSessions.entries())) {
    const matchNisn = isNisnMatch(sRow.student_nisn);
    const matchSub = isSubMatch(sRow.subject);
    if (matchNisn && matchSub) {
      store.studentSessions.delete(sKey);
      delSessions++;
    }
  }

  return {
    success: true,
    deletedResults: delResults,
    deletedSessions: delSessions,
  };
}

// =========================================================================
// POSTGREST-COMPATIBLE QUERY ENGINE FOR IN-MEMORY TABLES
// =========================================================================

function coerceScalar(val, colType) {
  if (val === undefined || val === null) return null;
  if (colType === "integer") {
    const n = parseInt(String(val), 10);
    return Number.isFinite(n) ? n : null;
  }
  if (colType === "boolean") {
    if (typeof val === "boolean") return val;
    const s = String(val).trim().toLowerCase();
    return s === "true" || s === "1" || s === "t";
  }
  if (colType === "jsonb") {
    if (typeof val === "string") {
      try {
        return JSON.parse(val);
      } catch (e) {
        return val;
      }
    }
    return deepClone(val);
  }
  return typeof val === "string" ? val : String(val);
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
  if (cur.length > 0 || rawInner.endsWith(",")) items.push(cur);
  return items;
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

function getAllRowsForTable(store, table) {
  if (table === "cbt_exam_results") return store.examResults;
  if (table === "cbt_school_state") return Array.from(store.schoolState.values());
  if (table === "cbt_student_sessions") {
    return Array.from(store.studentSessions.values());
  }
  if (table === "cbt_questions") return Array.from(store.questions.values());
  return [];
}

function buildFilterPredicates(table, searchParams) {
  const schema = TABLE_SCHEMAS[table];
  const preds = [];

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

    if (expr.startsWith("eq.")) {
      const target = coerceScalar(expr.slice(3), colType);
      preds.push((row) => row[key] === target);
    } else if (expr.startsWith("neq.")) {
      const target = coerceScalar(expr.slice(4), colType);
      preds.push((row) => row[key] !== target);
    } else if (expr.startsWith("gt.")) {
      const target = coerceScalar(expr.slice(3), colType);
      preds.push((row) => row[key] != null && row[key] > target);
    } else if (expr.startsWith("gte.")) {
      const target = coerceScalar(expr.slice(4), colType);
      preds.push((row) => row[key] != null && row[key] >= target);
    } else if (expr.startsWith("lt.")) {
      const target = coerceScalar(expr.slice(3), colType);
      preds.push((row) => row[key] != null && row[key] < target);
    } else if (expr.startsWith("lte.")) {
      const target = coerceScalar(expr.slice(4), colType);
      preds.push((row) => row[key] != null && row[key] <= target);
    } else if (expr === "is.null") {
      preds.push((row) => row[key] === null || row[key] === undefined);
    } else if (expr === "is.true") {
      preds.push((row) => row[key] === true);
    } else if (expr === "is.false") {
      preds.push((row) => row[key] === false);
    } else if (expr.startsWith("in.(") && expr.endsWith(")")) {
      const inner = expr.slice(4, -1);
      const rawItems = inner.trim() === "" ? [] : parsePostgrestInList(inner);
      const set = new Set(rawItems.map((x) => coerceScalar(x, colType)));
      preds.push((row) => set.has(row[key]));
    } else {
      const err = new Error(`Unsupported filter operator on ${key}: ${expr}`);
      err.httpStatus = 400;
      throw err;
    }
  }
  return preds;
}

function sortRows(rows, table, orderRaw) {
  const schema = TABLE_SCHEMAS[table];
  const raw = String(orderRaw || "").trim();
  if (!raw) return rows;
  const specs = [];
  for (const part of raw.split(",").map((t) => t.trim()).filter(Boolean)) {
    const segs = part.split(".");
    const col = segs[0];
    if (!schema.cols[col]) continue;
    let dir = 1;
    let nullsFirst = null;
    for (let i = 1; i < segs.length; i++) {
      const flag = segs[i].toLowerCase();
      if (flag === "desc") dir = -1;
      else if (flag === "asc") dir = 1;
      else if (flag === "nullsfirst") nullsFirst = true;
      else if (flag === "nullslast") nullsFirst = false;
    }
    specs.push({ col, dir, nullsFirst });
  }
  if (specs.length === 0) return rows;

  return [...rows].sort((a, b) => {
    for (const s of specs) {
      const va = a[s.col];
      const vb = b[s.col];
      const aNull = va === null || va === undefined;
      const bNull = vb === null || vb === undefined;
      if (aNull && bNull) continue;
      if (aNull) return s.nullsFirst === true ? -1 : s.nullsFirst === false ? 1 : s.dir === -1 ? -1 : 1;
      if (bNull) return s.nullsFirst === true ? 1 : s.nullsFirst === false ? -1 : s.dir === -1 ? 1 : -1;
      if (va < vb) return -1 * s.dir;
      if (va > vb) return 1 * s.dir;
    }
    return 0;
  });
}

function projectRows(rows, table, selectRaw) {
  const schema = TABLE_SCHEMAS[table];
  const s = String(selectRaw || "*").trim();
  if (!s || s === "*") return { rows: rows.map(deepClone), countOnlyMode: false };
  if (s === "count") return { rows: [], countOnlyMode: true };

  const tokens = s.split(",").map((t) => t.trim()).filter(Boolean);
  const spec = [];
  for (const tok of tokens) {
    if (tok === "*") {
      spec.push({ kind: "all" });
      continue;
    }
    const jsonMatch = tok.match(
      /^([a-zA-Z0-9_]{1,64}):([a-zA-Z0-9_]{1,64})->>([a-zA-Z0-9_]{1,64})$/
    );
    if (jsonMatch) {
      const [, alias, jsonCol, jsonKey] = jsonMatch;
      if (schema.cols[jsonCol] !== "jsonb") {
        const err = new Error(`Column ${jsonCol} is not JSONB`);
        err.httpStatus = 400;
        throw err;
      }
      spec.push({ kind: "json", alias, jsonCol, jsonKey });
      continue;
    }
    if (schema.cols[tok]) {
      spec.push({ kind: "col", col: tok });
      continue;
    }
    const err = new Error(`Could not find column '${tok}' on '${table}'`);
    err.pgCode = "42703";
    err.httpStatus = 400;
    throw err;
  }

  const projected = rows.map((row) => {
    const out = {};
    for (const sp of spec) {
      if (sp.kind === "all") {
        Object.assign(out, deepClone(row));
      } else if (sp.kind === "col") {
        out[sp.col] = row[sp.col] !== undefined ? deepClone(row[sp.col]) : null;
      } else if (sp.kind === "json") {
        const jObj = row[sp.jsonCol];
        const val =
          jObj && typeof jObj === "object" ? jObj[sp.jsonKey] : undefined;
        out[sp.alias] =
          val === undefined || val === null ? null : String(val);
      }
    }
    return out;
  });

  return { rows: projected, countOnlyMode: false };
}

// =========================================================================
// MAIN REQUEST HANDLER (NO-DB IN-MEMORY FALLBACK)
// =========================================================================

export async function handleMockPgRestRequest({
  method,
  pathname,
  search,
  headers,
  bodyBuffer,
  res,
  req = null,
}) {
  const store = getMockStore();
  const cleanMethod = String(method || "GET").toUpperCase();
  const urlObj = new URL(pathname + (search || ""), "http://localhost");
  const searchParams = urlObj.searchParams;
  const clientIp = getClientIp(headers, req?.socket || null);
  const pgCache = getSharedPgCache();

  // 0a) Health Check
  if (
    cleanMethod === "GET" &&
    (pathname === "/" ||
      pathname === "/health" ||
      pathname === "/__cbt-health" ||
      pathname === "/__cbt-pg-health")
  ) {
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({
      ok: true,
      service: "cbt-in-memory-mock-backend",
      engine: "postgresql",
      mockMode: true,
      schemaVersion: CBT_PG_SCHEMA_VERSION,
      hasDatabaseUrl: true,
      sslEnabled: false,
      schemaReady: true,
    });
    return;
  }

  // 0b) Stats Proxy
  if (pathname === "/__cbt-egress-stats" || pathname === "/__quota") {
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({
      billingWindow: "in-memory-mock",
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
      persistentBackend: "in-memory-mock",
      topEndpoints: [],
      updatedAt: new Date().toISOString(),
    });
    return;
  }

  // 0c) Auth Me & Logout
  if (pathname === "/__cbt-auth-me" && cleanMethod === "GET") {
    res.setHeader("Cache-Control", "no-store");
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
    const staff = refreshVerifiedStaffAccountMock(store, session);
    if (!staff) {
      res.status(200).json({ authenticated: false, role: null, actor: null });
      return;
    }
    res.status(200).json({
      authenticated: true,
      role: staff.role,
      actor: staff.teacher,
    });
    return;
  }

  if (pathname === "/__cbt-auth-logout" && cleanMethod === "POST") {
    res.setHeader("Cache-Control", "no-store");
    appendSetCookie(res, buildSessionCookieHeader(headers, "", 0));
    res.status(200).json({ ok: true });
    return;
  }

  // 0d) PG Schema Init
  if (pathname === "/__cbt-pg-init") {
    res.setHeader("Cache-Control", "no-store");
    const { session, viaCookie } = await resolveVerifiedSessionFromHeaders(headers);
    if (viaCookie && !isAllowedCookieCsrfOrigin(headers)) {
      res.status(403).json({ ok: false, message: "Origin permintaan tidak diizinkan." });
      return;
    }
    if (isTeachersListSeededMock(store)) {
      const staff = session ? refreshVerifiedStaffAccountMock(store, session) : null;
      if (!staff || staff.role !== "admin") {
        res.status(403).json({
          ok: false,
          message:
            "Hanya Super Admin terautentikasi yang dapat menginisialisasi ulang schema PostgreSQL.",
        });
        return;
      }
    }
    res.status(200).json({ ok: true, alreadyReady: true, mockMode: true });
    return;
  }

  // 0e) Student Attempts
  if (pathname === "/__cbt-student-attempts" && cleanMethod === "GET") {
    res.setHeader("Cache-Control", "no-store");
    const { session } = await resolveVerifiedSessionFromHeaders(headers);
    if (!session) {
      res.status(401).json({
        success: false,
        message: "Sesi belum terautentikasi.",
        records: [],
      });
      return;
    }
    let targetNisn = "";
    if (session.role === "student") {
      targetNisn = session.actorId;
    } else {
      const staff = refreshVerifiedStaffAccountMock(store, session);
      if (!staff) {
        res.status(403).json({
          success: false,
          message: "Sesi staf tidak valid.",
          records: [],
        });
        return;
      }
      targetNisn = String(searchParams.get("nisn") || "").trim();
    }
    if (!targetNisn) {
      res.status(400).json({
        success: false,
        message: "NISN wajib diisi.",
        records: [],
      });
      return;
    }
    const targetNorm = targetNisn.trim().toUpperCase();
    const records = store.examResults
      .filter(
        (r) =>
          String(r.student_nisn || "").trim().toUpperCase() === targetNorm &&
          !["__CBT_STATE__", "__CBT_QUESTION_ROW__"].includes(r.student_nisn) &&
          r.exam_title !== "__CBT_LIVE_SESSION__"
      )
      .sort((a, b) => Number(b.id) - Number(a.id))
      .map((r) => ({
        _cloudRowId: r.id,
        id: r.raw_data?.id || r.id,
        student: {
          name: r.student_name,
          nisn: r.student_nisn,
          class: r.student_class,
        },
        subject: r.subject,
        completedAt: r.completed_at,
      }));
    res.status(200).json({ success: true, records });
    return;
  }

  // 0f) Student Cancel Confirm
  if (pathname === "/__cbt-student-cancel-confirm" && cleanMethod === "POST") {
    res.setHeader("Cache-Control", "no-store");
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
      const raw =
        bodyBuffer && bodyBuffer.length > 0 ? bodyBuffer.toString("utf8") : "{}";
      payload = JSON.parse(raw);
    } catch (e) {}

    let targetNisn = session.actorId;
    if (session.role !== "student") {
      const staff = refreshVerifiedStaffAccountMock(store, session);
      if (!staff) {
        res.status(403).json({ ok: false, message: "Sesi staf tidak valid." });
        return;
      }
      targetNisn = String(payload?.nisn || "").trim() || session.actorId;
    }
    const sub = String(payload?.subject || "").trim().toLowerCase();
    const nisnNorm = targetNisn.trim().toUpperCase();
    let cleared = 0;
    for (const [sKey, sRow] of Array.from(store.studentSessions.entries())) {
      if (
        String(sRow.student_nisn || "").trim().toUpperCase() === nisnNorm &&
        sRow.status === "logged_in" &&
        (!sub || String(sRow.subject || "").trim().toLowerCase() === sub)
      ) {
        store.studentSessions.delete(sKey);
        cleared++;
      }
    }
    if (cleared > 0) {
      emitCbtRealtimeEvent({
        table: "cbt_student_sessions",
        op: "DELETE",
        nisn: targetNisn,
        subject: payload?.subject || "",
      });
    }
    res.status(200).json({ ok: true, cleared });
    return;
  }

  // 0g) Monitoring Snapshot
  if (pathname === "/__cbt-monitoring-snapshot" && cleanMethod === "GET") {
    res.setHeader("Cache-Control", "no-store");
    const { session } = await resolveVerifiedSessionFromHeaders(headers);
    const staff = session
      ? refreshVerifiedStaffAccountMock(store, session)
      : null;
    if (!staff) {
      res.status(session ? 403 : 401).json({
        ok: false,
        message:
          "Hanya Admin, Guru Mapel, atau Pengawas Ruang yang dapat memantau sesi siswa.",
      });
      return;
    }

    const normNisnHelper = (val) =>
      String(val || "")
        .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, "")
        .trim()
        .replace(/\.0+$/, "")
        .replace(/[^A-Za-z0-9]/g, "")
        .toUpperCase();
    const studentRoomMap = new Map();
    const rosterVal = getStateValue(store, "cbt_students_list");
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
    const realResults = store.examResults
      .filter(
        (r) =>
          !["__CBT_STATE__", "__CBT_QUESTION_ROW__"].includes(r.student_nisn) &&
          r.exam_title !== "__CBT_LIVE_SESSION__"
      )
      .sort((a, b) => Number(b.id) - Number(a.id))
      .slice(0, 2500);

    const completedRefs = realResults.map((r) => {
      const key = `${String(r.student_nisn || "").trim().toUpperCase()}__${String(
        r.subject || ""
      )
        .trim()
        .toLowerCase()}`;
      const rawAtt = r.raw_data?.attemptNumber;
      const att = /^\d+$/.test(String(rawAtt ?? ""))
        ? parseInt(String(rawAtt), 10)
        : 1;
      const prev = completedByKey.get(key);
      if (
        !prev ||
        att > prev.attemptNumber ||
        (att === prev.attemptNumber && Number(r.id) > prev.id)
      ) {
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
        id: r.raw_data?.id || r.id,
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
        remedialStatus:
          staff.role === "pengawas"
            ? null
            : Number(r.final_score || 0) < 75
            ? "Remedial"
            : "Tidak Remedial",
        cheatCount: Number(r.cheat_count || 0),
        completedAt: r.completed_at,
        finishReason: r.finish_reason,
      };
    });

    const sessList = Array.from(store.studentSessions.values())
      .sort(
        (a, b) =>
          parseSessionTimeMsHelper(b.updated_at) -
          parseSessionTimeMsHelper(a.updated_at)
      )
      .slice(0, 1000);

    const sessions = sessList.map((row) => {
      const raw =
        row.raw_data && typeof row.raw_data === "object" ? row.raw_data : {};
      const key = `${String(row.student_nisn || "")
        .trim()
        .toUpperCase()}__${String(row.subject || "").trim().toLowerCase()}`;
      const matchedResult = completedByKey.get(key);
      let status = String(row.status || "logged_in");
      const att = Number(row.attempt_number || 1);
      let completedAt = row.completed_at || raw.completedAt || "";
      let finalScore =
        staff.role === "pengawas"
          ? null
          : row.final_score ?? raw.finalScore ?? null;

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
          if (
            staff.role !== "pengawas" &&
            matchedResult.finalScore !== null
          ) {
            finalScore = matchedResult.finalScore;
          }
          row.status = "completed";
          row.updated_at = new Date().toISOString();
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
        remainingSeconds: Number(
          row.remaining_seconds ?? raw.remainingSeconds ?? 0
        ),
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

    res.status(200).json({
      ok: true,
      serverNowMs: Date.now(),
      actorRole: staff.role,
      sessions,
      completedRefs,
    });
    return;
  }

  // 0h) Cleanup Stale Sessions
  if (pathname === "/__cbt-cleanup-stale-sessions" && cleanMethod === "POST") {
    res.setHeader("Cache-Control", "no-store");
    const { session, viaCookie } = await resolveVerifiedSessionFromHeaders(headers);
    if (viaCookie && !isAllowedCookieCsrfOrigin(headers)) {
      res.status(403).json({ ok: false, message: "Origin tidak diizinkan." });
      return;
    }
    const staff = session
      ? refreshVerifiedStaffAccountMock(store, session)
      : null;
    if (!staff) {
      res.status(session ? 403 : 401).json({ ok: false, message: "Akses ditolak." });
      return;
    }

    let body = {};
    try {
      const raw =
        bodyBuffer && bodyBuffer.length > 0 ? bodyBuffer.toString("utf8") : "{}";
      body = JSON.parse(raw);
    } catch (e) {}

    const mode = String(body?.mode || "cleanup").toLowerCase();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    let reconciledCompleted = 0;
    let removedStaleLogin = 0;
    let cleanedInProgress = 0;

    for (const [sKey, sRow] of Array.from(store.studentSessions.entries())) {
      const sNisn = String(sRow.student_nisn || "").trim().toUpperCase();
      const sSub = String(sRow.subject || "").trim().toLowerCase();
      const sAtt = Number(sRow.attempt_number || 1);

      if (sRow.status !== "completed") {
        const hasResult = store.examResults.some((r) => {
          if (
            ["__CBT_STATE__", "__CBT_QUESTION_ROW__"].includes(r.student_nisn) ||
            r.exam_title === "__CBT_LIVE_SESSION__"
          ) {
            return false;
          }
          const rAtt = /^\d+$/.test(String(r.raw_data?.attemptNumber ?? ""))
            ? parseInt(String(r.raw_data.attemptNumber), 10)
            : 1;
          return (
            String(r.student_nisn || "").trim().toUpperCase() === sNisn &&
            String(r.subject || "").trim().toLowerCase() === sSub &&
            rAtt >= sAtt
          );
        });
        if (hasResult) {
          sRow.status = "completed";
          sRow.updated_at = nowIso;
          reconciledCompleted++;
          continue;
        }
      }

      const updMs = parseSessionTimeMsHelper(sRow.updated_at || sRow.login_at);
      if (sRow.status === "logged_in" && updMs > 0 && nowMs - updMs > 10 * 60 * 1000) {
        store.studentSessions.delete(sKey);
        removedStaleLogin++;
        continue;
      }

      const remSec = Number(sRow.remaining_seconds || 0);
      if (mode === "purge") {
        if (
          ["in_progress", "disconnected", "expired"].includes(sRow.status) &&
          updMs > 0 &&
          ((remSec <= 0 && nowMs - updMs > 2 * 60 * 1000) ||
            (remSec > 0 && nowMs - updMs > remSec * 1000 + 3 * 60 * 1000) ||
            nowMs - updMs > 15 * 60 * 1000)
        ) {
          store.studentSessions.delete(sKey);
          cleanedInProgress++;
        }
      } else if (sRow.status === "in_progress" && updMs > 0) {
        const elapsedSec = Math.floor((nowMs - updMs) / 1000);
        if (
          nowMs - updMs > 10 * 60 * 1000 ||
          elapsedSec > Math.max(0, remSec) + 60
        ) {
          if (remSec <= 0 || elapsedSec > Math.max(0, remSec)) {
            sRow.status = "expired";
            sRow.remaining_seconds = 0;
          } else {
            sRow.status = "disconnected";
            sRow.remaining_seconds = Math.max(0, remSec - elapsedSec);
          }
          sRow.updated_at = nowIso;
          cleanedInProgress++;
        }
      }
    }

    emitCbtRealtimeEvent({
      table: "cbt_student_sessions",
      op: "CLEANUP",
      by: staff.role,
    });
    res.status(200).json({
      ok: true,
      reconciledCompleted,
      removedStaleLogin,
      cleanedInProgress,
    });
    return;
  }

  // 0h-2) Clear Monitoring History (Admin Only)
  if (pathname === "/__cbt-clear-monitoring-history" && cleanMethod === "POST") {
    res.setHeader("Cache-Control", "no-store");
    const { session, viaCookie } = await resolveVerifiedSessionFromHeaders(headers);
    if (viaCookie && !isAllowedCookieCsrfOrigin(headers)) {
      res.status(403).json({ ok: false, message: "Origin tidak diizinkan." });
      return;
    }
    const staff = session
      ? refreshVerifiedStaffAccountMock(store, session)
      : null;
    if (!staff || staff.role !== "admin") {
      res.status(session ? 403 : 401).json({
        ok: false,
        message:
          "Hanya Admin yang dapat menghapus seluruh riwayat monitoring ujian.",
      });
      return;
    }

    let body = {};
    try {
      const raw =
        bodyBuffer && bodyBuffer.length > 0 ? bodyBuffer.toString("utf8") : "{}";
      body = JSON.parse(raw);
    } catch (e) {}

    const rawSub = String(body?.subject || "").trim();
    const targetSubject =
      !rawSub || rawSub.toUpperCase() === "ALL" ? null : rawSub;
    const includeResults = Boolean(body?.includeResults);

    let deletedSessions = 0;
    if (targetSubject) {
      const subLow = targetSubject.toLowerCase();
      for (const [k, v] of Array.from(store.studentSessions.entries())) {
        if (String(v.subject || "").trim().toLowerCase() === subLow) {
          store.studentSessions.delete(k);
          deletedSessions++;
        }
      }
    } else {
      deletedSessions = store.studentSessions.size;
      store.studentSessions.clear();
    }

    let deletedResults = 0;
    if (includeResults) {
      const subLow = targetSubject ? targetSubject.toLowerCase() : null;
      store.examResults = store.examResults.filter((r) => {
        if (["__CBT_STATE__", "__CBT_QUESTION_ROW__"].includes(r.student_nisn)) {
          return true;
        }
        if (!subLow || String(r.subject || "").trim().toLowerCase() === subLow) {
          deletedResults++;
          return false;
        }
        return true;
      });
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
      deletedSessions,
      deletedResults,
    });
    return;
  }

  // 0i) Reset Student Attempt
  if (pathname === "/__cbt-reset-student-attempt" && cleanMethod === "POST") {
    res.setHeader("Cache-Control", "no-store");
    const { session, viaCookie } = await resolveVerifiedSessionFromHeaders(headers);
    if (viaCookie && !isAllowedCookieCsrfOrigin(headers)) {
      res.status(403).json({ success: false, message: "Origin tidak diizinkan." });
      return;
    }
    const staff = session
      ? refreshVerifiedStaffAccountMock(store, session)
      : null;
    if (!staff || (staff.role !== "admin" && staff.role !== "pengawas")) {
      res.status(session ? 403 : 401).json({
        success: false,
        message:
          "Hanya Admin atau Pengawas Ruang yang dapat mereset / mengizinkan ulang siswa.",
      });
      return;
    }
    let payload = {};
    try {
      const raw =
        bodyBuffer && bodyBuffer.length > 0 ? bodyBuffer.toString("utf8") : "{}";
      payload = JSON.parse(raw);
    } catch (e) {}
    const nisn = String(payload?.nisn || "").trim();
    const subject = payload?.subject ? String(payload.subject).trim() : null;
    if (!nisn) {
      res.status(400).json({ success: false, message: "NISN siswa wajib diisi." });
      return;
    }
    const out = resetStudentAttemptByStaff(store, staff.role, nisn, subject);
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
    return;
  }

  // 0j) SSE Realtime Stream
  if (pathname === "/__cbt-realtime-stream" && cleanMethod === "GET") {
    const { session } = await resolveVerifiedSessionFromHeaders(headers);
    const staff = session
      ? refreshVerifiedStaffAccountMock(store, session)
      : null;
    if (!staff) {
      res.setHeader("Cache-Control", "no-store");
      res.status(session ? 403 : 401).json({
        ok: false,
        message:
          "Autentikasi staf diperlukan untuk stream pantauan real-time.",
      });
      return;
    }

    if (!pgCache.realtimeEmitter) {
      const { EventEmitter } = await import("node:events");
      pgCache.realtimeEmitter = new EventEmitter();
      pgCache.realtimeEmitter.setMaxListeners(500);
    }

    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    if (typeof res.flushHeaders === "function") res.flushHeaders();
    res.write(
      `: connected\n\nevent: ready\ndata: ${JSON.stringify({
        ok: true,
        role: staff.role,
        serverNowMs: Date.now(),
      })}\n\n`
    );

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
      pgCache.realtimeEmitter.off("cbt_event", onEvent);
      try {
        res.end();
      } catch (e) {}
    };

    pgCache.realtimeEmitter.on("cbt_event", onEvent);
    res.on("close", cleanup);
    if (req && typeof req.on === "function") req.on("close", cleanup);
    return;
  }

  // 0k) Rescue & Diagnostics
  if (pathname === "/__cbt-pg-rescue") {
    res.setHeader("Cache-Control", "no-store");
    if (cleanMethod !== "POST") {
      res.status(405).json({
        ok: false,
        message: "Gunakan metode POST untuk diagnostik/pemulihan PostgreSQL.",
      });
      return;
    }
    let payload = {};
    try {
      const raw =
        bodyBuffer && bodyBuffer.length > 0 ? bodyBuffer.toString("utf8") : "{}";
      payload = JSON.parse(raw);
    } catch (e) {
      res.status(400).json({ ok: false, message: "Format JSON permintaan tidak valid." });
      return;
    }

    const identifier = String(payload?.identifier || "").trim();
    const pin = String(payload?.pin || "").trim();
    const action = String(payload?.action || "inspect").trim().toLowerCase();

    const { session, viaCookie } = await resolveVerifiedSessionFromHeaders(headers);
    if (viaCookie && !isAllowedCookieCsrfOrigin(headers)) {
      res.status(403).json({ ok: false, message: "Origin tidak diizinkan." });
      return;
    }

    const staff = session
      ? refreshVerifiedStaffAccountMock(store, session)
      : null;
    let isAdminAuthorized = Boolean(staff && staff.role === "admin");
    if (!isAdminAuthorized) {
      if (!identifier || !pin) {
        res.status(403).json({
          ok: false,
          message: "Sesi atau kredensial Super Admin wajib diisi.",
        });
        return;
      }
      const auth = verifyTeacherPinInternal(store, identifier, pin);
      const role = String(auth?.teacher?.role || auth?.teacher?.id || "").toLowerCase();
      isAdminAuthorized = Boolean(auth.valid && role === "admin");
    }

    if (!isAdminAuthorized) {
      res.status(403).json({
        ok: false,
        message: "Verifikasi Super Admin ke PostgreSQL ditolak.",
      });
      return;
    }

    if (action === "inspect") {
      const stateEntries = Array.from(store.schoolState.values())
        .filter((r) => r.key !== "__cbt_auth_secret")
        .map((r) => ({
          key: r.key,
          updated_at: r.updated_at,
          val_type: Array.isArray(r.value) ? "array" : typeof r.value,
          arr_len: Array.isArray(r.value) ? r.value.length : null,
        }))
        .sort((a, b) => a.key.localeCompare(b.key));

      const subCounts = new Map();
      let maxUpdated = null;
      for (const q of store.questions.values()) {
        const sub = q.subject || "-";
        subCounts.set(sub, (subCounts.get(sub) || 0) + 1);
        if (!maxUpdated || q.updated_at > maxUpdated) maxUpdated = q.updated_at;
      }

      const students = getStateValue(store, "cbt_students_list");
      const teachers = getStateValue(store, "cbt_teachers_list");
      const schoolCfg = getStateValue(store, "cbt_school_config");
      const cfg = getStateValue(store, "cbt_config");

      const studentsCount = Array.isArray(students) ? students.length : 0;
      const sampleStudentsLikely =
        studentsCount > 0 &&
        studentsCount <= 15 &&
        students.every((st) => /^00812345\d{2}$/.test(String(st?.nisn || "").trim()));

      res.status(200).json({
        ok: true,
        action: "inspect",
        report: {
          stateEntries,
          questionsTotal: store.questions.size,
          questionsUpdatedAt: maxUpdated,
          questionsBySubject: Array.from(subCounts.entries()).map(([subject, cnt]) => ({
            subject,
            cnt,
          })),
          questionKeysTotal: store.questionKeys.size,
          examTokensTotal: store.examTokens.size,
          studentSessionsTotal: store.studentSessions.size,
          resultsBreakdown: {
            real_results: store.examResults.filter(
              (r) =>
                !["__CBT_STATE__", "__CBT_QUESTION_ROW__"].includes(r.student_nisn) &&
                r.exam_title !== "__CBT_LIVE_SESSION__"
            ).length,
            fallback_state_rows: store.examResults.filter(
              (r) => r.student_nisn === "__CBT_STATE__"
            ).length,
            fallback_question_rows: store.examResults.filter(
              (r) => r.student_nisn === "__CBT_QUESTION_ROW__"
            ).length,
            fallback_session_rows: store.examResults.filter(
              (r) => r.exam_title === "__CBT_LIVE_SESSION__"
            ).length,
          },
          fallbackStateKeys: [],
          summary: {
            studentsCount,
            sampleStudentsLikely,
            teachersCount: Array.isArray(teachers) ? teachers.length : 0,
            schoolName: String(schoolCfg?.schoolName || ""),
            hasKop: Boolean(schoolCfg?.kopSuratImage || schoolCfg?.logoLeft),
            examTitle: String(cfg?.examTitle || ""),
          },
        },
      });
      return;
    }

    if (action === "recover_questions_and_fallback") {
      const vaultRead = syncQuestionVaultInternal(store, "admin", null, null, false);
      const questions = Array.isArray(vaultRead.rows) ? vaultRead.rows : [];
      res.status(200).json({
        ok: true,
        action: "recover_questions_and_fallback",
        questionsCount: questions.length,
        fallbackStateKeys: [],
        questions,
        fallbackState: {},
      });
      return;
    }

    if (action === "repair_question_keys_mirror") {
      const result = migrateAndRemapQuestionKeysInternal(store, false);
      res.status(200).json({
        ok: true,
        action: "repair_question_keys_mirror",
        result,
      });
      return;
    }

    if (action === "repair_mislabeled_results") {
      const result = repairMislabeledExamResults(store);
      res.status(200).json({
        ok: true,
        action: "repair_mislabeled_results",
        ...result,
      });
      return;
    }

    res.status(400).json({
      ok: false,
      message: "Aksi pemulihan PostgreSQL tidak dikenal.",
    });
    return;
  }

  const { session: reqSession, viaCookie } = await resolveVerifiedSessionFromHeaders(
    headers
  );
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

  // 1) RPC Routes
  const rpcMatch = pathname.match(/^\/rest\/v1\/rpc\/([a-zA-Z0-9_]+)$/);
  if (rpcMatch) {
    const fnName = rpcMatch[1];
    if (!RPC_NAMES.has(fnName)) {
      res.setHeader("Cache-Control", "no-store");
      res.status(404).json({
        code: "PGRST202",
        message: `Could not find the function public.${fnName} in the schema cache`,
      });
      return;
    }

    let paramsObj = {};
    if (cleanMethod === "GET") {
      for (const [k, v] of searchParams.entries()) paramsObj[k] = v;
    } else if (bodyBuffer && bodyBuffer.length > 0) {
      try {
        paramsObj = JSON.parse(bodyBuffer.toString("utf8") || "{}");
      } catch (e) {
        res.setHeader("Cache-Control", "no-store");
        res.status(400).json({ code: "PGRST102", message: "Invalid JSON body" });
        return;
      }
    }

    // Rate limiting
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
          message:
            "Silakan login sebagai peserta terlebih dahulu sebelum memverifikasi token.",
        });
        return;
      }
      const rl = checkAuthRateLimit(clientIp, `token:${reqSession.actorId}`);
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

    // Session-backed privileged RPCs
    if (
      fnName === "cbt_sync_question_vault" ||
      fnName === "cbt_sync_token_vault" ||
      fnName === "cbt_migrate_and_remap_question_keys"
    ) {
      const staff = reqSession
        ? refreshVerifiedStaffAccountMock(store, reqSession)
        : null;
      if (staff) {
        let result = null;
        if (fnName === "cbt_sync_question_vault") {
          result = syncQuestionVaultInternal(
            store,
            staff.role,
            paramsObj.p_questions ?? null,
            paramsObj.p_delete_key ?? null,
            Boolean(paramsObj.p_replace_all)
          );
        } else if (fnName === "cbt_sync_token_vault") {
          result = syncTokenVaultInternal(
            store,
            staff.role,
            paramsObj.p_config_token ?? null,
            paramsObj.p_schedule_tokens ?? null,
            String(paramsObj.p_mode || "read")
          );
        } else {
          if (staff.role === "pengawas") {
            result = {
              success: false,
              unauthorized: true,
              message:
                "Akun Pengawas Ruang tidak dapat menjalankan migrasi kunci soal.",
            };
          } else {
            result = migrateAndRemapQuestionKeysInternal(
              store,
              Boolean(paramsObj.p_dry_run)
            );
          }
        }
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Content-Type", "application/json");
        res.status(200).send(JSON.stringify(result));
        return;
      }

      const rl = checkAuthRateLimit(
        clientIp,
        `staff_rpc:${String(paramsObj.p_identifier || "").trim()}`
      );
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

    if (fnName === "cbt_grade_and_submit_exam") {
      if (!reqSession) {
        res.setHeader("Cache-Control", "no-store");
        res.status(401).json({
          success: false,
          message:
            "Sesi peserta telah berakhir atau belum terautentikasi. Harap login kembali.",
        });
        return;
      }
      const pNisn = String(paramsObj?.p_payload?.student?.nisn || "")
        .trim()
        .toUpperCase();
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
        const staff = refreshVerifiedStaffAccountMock(store, reqSession);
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

    let result = null;
    if (fnName === "cbt_verify_teacher_login") {
      result = rpcVerifyTeacherLogin(
        store,
        paramsObj.p_identifier,
        paramsObj.p_pin
      );
      const idKey = `teacher:${String(paramsObj.p_identifier || "").trim()}`;
      if (result.success && result.teacher) {
        clearAuthFailure(clientIp, idKey);
        const role = String(
          result.teacher.role || (result.teacher.id === "admin" ? "admin" : "guru")
        )
          .trim()
          .toLowerCase();
        const secret = getMockAuthSecret();
        const token = signTokenWithSecret(
          {
            role,
            actorId:
              result.teacher.id ||
              result.teacher.nip ||
              paramsObj.p_identifier,
            actorName: result.teacher.name || "",
            className: result.teacher.classLevel || "",
            examRoom: result.teacher.examRoom || "",
          },
          secret
        );
        appendSetCookie(res, buildSessionCookieHeader(headers, token));
        result = { ...result, _authToken: token };
      } else if (!result.not_seeded) {
        recordAuthFailure(clientIp, idKey);
      }
    } else if (fnName === "cbt_verify_student_login") {
      result = rpcVerifyStudentLogin(
        store,
        paramsObj.p_nisn,
        paramsObj.p_password
      );
      const idKey = `student:${String(paramsObj.p_nisn || "").trim()}`;
      if (result.success && result.student) {
        clearAuthFailure(clientIp, idKey);
        const stu = result.student;
        const secret = getMockAuthSecret();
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
    } else if (fnName === "cbt_lookup_student_hint") {
      result = rpcLookupStudentHint(store, paramsObj.p_nisn);
    } else if (fnName === "cbt_get_public_exam_config") {
      result = rpcGetPublicExamConfig(store);
    } else if (fnName === "cbt_verify_exam_token") {
      result = rpcVerifyExamToken(
        store,
        paramsObj.p_token,
        paramsObj.p_schedule_id,
        paramsObj.p_student_class
      );
      if (reqSession) {
        const actorBucket = `token:${reqSession.actorId}`;
        if (result.valid) clearAuthFailure(clientIp, actorBucket);
        else recordAuthFailure(clientIp, actorBucket);
      }
    } else if (fnName === "cbt_matches_class_level") {
      result = cbtMatchesClassLevel(
        paramsObj.p_sched_class,
        paramsObj.p_student_class
      );
    } else if (fnName === "cbt_expand_class_tokens") {
      result = cbtExpandClassTokens(paramsObj.p_raw);
    } else if (fnName === "cbt_sync_question_vault") {
      const auth = verifyTeacherPinInternal(
        store,
        paramsObj.p_identifier,
        paramsObj.p_pin
      );
      const idKey = `staff_rpc:${String(paramsObj.p_identifier || "").trim()}`;
      if (!auth.valid) {
        result = {
          success: false,
          unauthorized: !auth.not_seeded,
          not_seeded: Boolean(auth.not_seeded),
          message: auth.message || "Akses brankas soal ditolak.",
        };
        if (result.unauthorized) recordAuthFailure(clientIp, idKey);
      } else {
        clearAuthFailure(clientIp, idKey);
        const role = String(auth.teacher?.role || "guru").toLowerCase();
        result = syncQuestionVaultInternal(
          store,
          role,
          paramsObj.p_questions ?? null,
          paramsObj.p_delete_key ?? null,
          Boolean(paramsObj.p_replace_all)
        );
      }
    } else if (fnName === "cbt_sync_token_vault") {
      const auth = verifyTeacherPinInternal(
        store,
        paramsObj.p_identifier,
        paramsObj.p_pin
      );
      const idKey = `staff_rpc:${String(paramsObj.p_identifier || "").trim()}`;
      if (!auth.valid) {
        result = {
          success: false,
          unauthorized: true,
          message: auth.message || "Autentikasi staf gagal.",
        };
        recordAuthFailure(clientIp, idKey);
      } else {
        clearAuthFailure(clientIp, idKey);
        const role = String(auth.teacher?.role || "guru").toLowerCase();
        result = syncTokenVaultInternal(
          store,
          role,
          paramsObj.p_config_token ?? null,
          paramsObj.p_schedule_tokens ?? null,
          String(paramsObj.p_mode || "read")
        );
      }
    } else if (fnName === "cbt_migrate_and_remap_question_keys") {
      const auth = verifyTeacherPinInternal(
        store,
        paramsObj.p_identifier,
        paramsObj.p_pin
      );
      const idKey = `staff_rpc:${String(paramsObj.p_identifier || "").trim()}`;
      if (!auth.valid) {
        result = {
          success: false,
          unauthorized: true,
          message: auth.message || "Akses migrasi kunci ditolak.",
        };
        recordAuthFailure(clientIp, idKey);
      } else {
        clearAuthFailure(clientIp, idKey);
        const role = String(auth.teacher?.role || "guru").toLowerCase();
        if (role === "pengawas") {
          result = {
            success: false,
            unauthorized: true,
            message:
              "Akun Pengawas Ruang tidak dapat menjalankan migrasi kunci soal.",
          };
        } else {
          result = migrateAndRemapQuestionKeysInternal(
            store,
            Boolean(paramsObj.p_dry_run)
          );
        }
      }
    } else if (fnName === "cbt_grade_and_submit_exam") {
      result = rpcGradeAndSubmitExam(store, paramsObj.p_payload || {});
      if (result && result.success) {
        emitCbtRealtimeEvent({
          table: "cbt_exam_results",
          op: "INSERT",
          nisn: paramsObj?.p_payload?.student?.nisn || "",
          subject: paramsObj?.p_payload?.subject || "",
        });
      }
    }

    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "application/json");
    res.status(200).send(JSON.stringify(result));
    return;
  }

  // 2) Table REST Routes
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

  let verifiedActor = null;
  if (reqSession) {
    if (reqSession.role === "student") {
      verifiedActor = reqSession;
    } else {
      verifiedActor = refreshVerifiedStaffAccountMock(store, reqSession);
    }
  }
  const actorRole = verifiedActor ? verifiedActor.role : "anon";
  const isAdminOrGuru = actorRole === "admin" || actorRole === "guru";

  const deny = (statusCode, msg) => {
    res.setHeader("Cache-Control", "no-store");
    res.status(statusCode).json({
      code: statusCode === 401 ? "PGRST301" : "42501",
      message: msg,
    });
  };

  if (table === "cbt_exam_results") {
    if (!verifiedActor) {
      return deny(401, "Autentikasi diperlukan untuk mengakses hasil ujian.");
    }
    if (!isAdminOrGuru) {
      return deny(
        403,
        "Akses hasil ujian & analisis nilai dibatasi hanya untuk Admin dan Guru Mapel."
      );
    }
  } else if (table === "cbt_questions") {
    if (cleanMethod === "GET" || cleanMethod === "HEAD") {
      if (!verifiedActor) {
        return deny(401, "Harap login untuk mengakses naskah soal ujian.");
      }
      if (!["admin", "guru", "student"].includes(actorRole)) {
        return deny(403, "Akses butir soal ditutup untuk peran ini.");
      }
    } else {
      if (!verifiedActor) return deny(401, "Autentikasi diperlukan.");
      if (!isAdminOrGuru) {
        return deny(
          403,
          "Hanya Admin atau Guru Mapel yang dapat mengubah soal."
        );
      }
    }
  } else if (table === "cbt_student_sessions") {
    if (!verifiedActor) {
      return deny(401, "Harap login untuk mengakses status sesi ujian.");
    }
  } else if (table === "cbt_school_state") {
    if (cleanMethod !== "GET" && cleanMethod !== "HEAD") {
      if (isTeachersListSeededMock(store)) {
        if (!verifiedActor) return deny(401, "Autentikasi Admin diperlukan.");
        if (actorRole !== "admin") {
          return deny(
            403,
            "Hanya Super Admin yang dapat mengubah konfigurasi / roster sekolah."
          );
        }
      }
    }
  }

  const prefer = parsePreferHeader(headers["prefer"]);
  const acceptHdr = String(headers["accept"] || "").toLowerCase();
  const wantsSingle = acceptHdr.includes("application/vnd.pgrst.object+json");

  if (cleanMethod === "GET" || cleanMethod === "HEAD") {
    try {
      let rows = getAllRowsForTable(store, table);

      if (table === "cbt_student_sessions" && actorRole === "student") {
        const target = verifiedActor.actorId.trim().toUpperCase();
        rows = rows.filter(
          (r) =>
            String(r.student_nisn || "").trim().toUpperCase() === target
        );
      }
      if (table === "cbt_school_state") {
        rows = rows.filter((r) => r.key !== "__cbt_auth_secret");
        if (actorRole === "anon" || actorRole === "student") {
          rows = rows.filter((r) => PUBLIC_STATE_KEYS.has(r.key));
        } else if (actorRole === "pengawas") {
          rows = rows.filter(
            (r) => PUBLIC_STATE_KEYS.has(r.key) || r.key === "cbt_students_list"
          );
        } else if (actorRole === "guru") {
          rows = rows.filter(
            (r) =>
              PUBLIC_STATE_KEYS.has(r.key) ||
              r.key === "cbt_students_list" ||
              r.key === "cbt_teachers_list"
          );
        }
      }

      const preds = buildFilterPredicates(table, searchParams);
      for (const p of preds) rows = rows.filter(p);

      const totalCount =
        prefer.countExact || cleanMethod === "HEAD" ? rows.length : null;

      if (cleanMethod === "HEAD") {
        res.setHeader("Content-Range", `*/${totalCount ?? 0}`);
        res.setHeader("Cache-Control", "no-store");
        res.status(200).end();
        return;
      }

      rows = sortRows(rows, table, searchParams.get("order"));
      const { limit, offset } = parseRangeAndPagination(headers, searchParams);
      if (offset > 0) rows = rows.slice(offset);
      if (limit !== null) rows = rows.slice(0, limit);

      const { rows: projected, countOnlyMode } = projectRows(
        rows,
        table,
        searchParams.get("select")
      );

      let outRows = countOnlyMode
        ? [{ count: totalCount ?? 0 }]
        : projected;

      if (!countOnlyMode) {
        if (table === "cbt_school_state") {
          outRows = outRows
            .map((r) => sanitizeStateRowForRole(r, actorRole))
            .filter(Boolean);
        } else if (table === "cbt_questions" && actorRole === "student") {
          outRows = outRows.map((r) => {
            if (r && r.raw_data && typeof r.raw_data === "object") {
              return { ...r, raw_data: stripQuestionKeys(r.raw_data) };
            }
            return r;
          });
        } else if (
          table === "cbt_student_sessions" &&
          actorRole === "pengawas"
        ) {
          outRows = outRows.map((r) => ({ ...r, final_score: null }));
        }
      }

      if (totalCount !== null) {
        if (outRows.length > 0) {
          res.setHeader(
            "Content-Range",
            `${offset}-${offset + outRows.length - 1}/${totalCount}`
          );
        } else {
          res.setHeader("Content-Range", `*/${totalCount}`);
        }
      }

      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("X-CBT-Cache", "BYPASS");
      res.setHeader("Content-Type", "application/json");
      if (wantsSingle) {
        if (outRows.length === 0) {
          res.status(406).json({
            code: "PGRST116",
            message: "The result contains 0 rows",
          });
          return;
        }
        res.status(200).send(JSON.stringify(outRows[0]));
        return;
      }
      res.status(200).send(JSON.stringify(outRows));
    } catch (err) {
      res.setHeader("Cache-Control", "no-store");
      res.status(err?.httpStatus || 400).json({
        code: err?.pgCode || "XX000",
        message: err?.message || "Query error",
      });
    }
    return;
  }

  if (cleanMethod === "POST") {
    let bodyJson;
    try {
      const raw =
        bodyBuffer && bodyBuffer.length > 0 ? bodyBuffer.toString("utf8") : "{}";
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

    if (table === "cbt_school_state") {
      for (const item of rowList) {
        if (item && INTERNAL_BLOCKED_STATE_KEYS.has(String(item.key || ""))) {
          return deny(403, "Key state internal dilindungi.");
        }
      }
    } else if (table === "cbt_student_sessions" && actorRole === "student") {
      const allowedStatuses = new Set(["logged_in", "in_progress", "exited"]);
      for (const item of rowList) {
        if (!item || typeof item !== "object") continue;
        const itemNisn = String(item.student_nisn || "").trim().toUpperCase();
        if (
          !itemNisn ||
          itemNisn !== verifiedActor.actorId.trim().toUpperCase()
        ) {
          return deny(403, "Siswa hanya boleh memperbarui sesi miliknya sendiri.");
        }
        const st = String(item.status || "logged_in").trim().toLowerCase();
        if (!allowedStatuses.has(st)) {
          return deny(
            403,
            "Status 'completed' hanya dapat ditulis melalui server grading."
          );
        }
        delete item.final_score;
        if (item.raw_data && typeof item.raw_data === "object") {
          delete item.raw_data.finalScore;
        }
      }
    }

    const nowIso = new Date().toISOString();
    const returnedRows = [];

    for (const rawItem of rowList) {
      if (!rawItem || typeof rawItem !== "object") continue;
      const cleanItem = {};
      for (const [k, v] of Object.entries(rawItem)) {
        if (schema.cols[k]) cleanItem[k] = coerceScalar(v, schema.cols[k]);
      }
      if (Object.keys(cleanItem).length === 0) continue;

      if (table === "cbt_school_state") {
        const key = String(cleanItem.key || "");
        if (!key) continue;
        const exists = store.schoolState.has(key);
        if (exists && prefer.ignoreDuplicates) continue;
        const row = {
          key,
          value: cleanItem.value ?? {},
          updated_at: cleanItem.updated_at || nowIso,
        };
        store.schoolState.set(key, row);
        if (prefer.returnRep) returnedRows.push(deepClone(row));
      } else if (table === "cbt_student_sessions") {
        const sKey = String(cleanItem.session_key || "");
        if (!sKey) continue;
        const prev = store.studentSessions.get(sKey);
        if (prev && prefer.ignoreDuplicates) continue;
        if (prev && prefer.mergeDuplicates) {
          const guardOk =
            String(prev.status || "") !== "completed" ||
            String(cleanItem.status || "") === "completed" ||
            Number(cleanItem.attempt_number || 1) >
              Number(prev.attempt_number || 1);
          if (!guardOk) {
            if (prefer.returnRep) returnedRows.push(deepClone(prev));
            continue;
          }
        }
        const row = {
          session_key: sKey,
          student_nisn: cleanItem.student_nisn || prev?.student_nisn || "",
          student_name: cleanItem.student_name || prev?.student_name || "",
          student_class:
            cleanItem.student_class || prev?.student_class || "Umum",
          subject: cleanItem.subject || prev?.subject || "",
          status: cleanItem.status || prev?.status || "logged_in",
          attempt_number:
            cleanItem.attempt_number ?? prev?.attempt_number ?? 1,
          answered_count:
            cleanItem.answered_count ?? prev?.answered_count ?? 0,
          total_questions:
            cleanItem.total_questions ?? prev?.total_questions ?? 0,
          remaining_seconds:
            cleanItem.remaining_seconds ?? prev?.remaining_seconds ?? 0,
          cheat_count: cleanItem.cheat_count ?? prev?.cheat_count ?? 0,
          final_score:
            cleanItem.final_score !== undefined
              ? cleanItem.final_score
              : prev?.final_score ?? null,
          login_at: cleanItem.login_at || prev?.login_at || nowIso,
          started_at: cleanItem.started_at ?? prev?.started_at ?? null,
          completed_at: cleanItem.completed_at ?? prev?.completed_at ?? null,
          updated_at: cleanItem.updated_at || nowIso,
          raw_data:
            cleanItem.raw_data !== undefined
              ? cleanItem.raw_data
              : prev?.raw_data ?? null,
        };
        store.studentSessions.set(sKey, row);
        if (prefer.returnRep) returnedRows.push(deepClone(row));
      } else if (table === "cbt_questions") {
        const qKey = String(cleanItem.question_key || "");
        if (!qKey) continue;
        const prev = store.questions.get(qKey);
        if (prev && prefer.ignoreDuplicates) continue;
        const row = {
          question_key: qKey,
          subject: cleanItem.subject || prev?.subject || "Umum",
          class_level:
            cleanItem.class_level || prev?.class_level || "Semua Kelas",
          created_by: cleanItem.created_by ?? prev?.created_by ?? "",
          q_type: cleanItem.q_type || prev?.q_type || "single",
          updated_at: cleanItem.updated_at || nowIso,
          raw_data: stripQuestionKeys(
            cleanItem.raw_data ?? prev?.raw_data ?? {}
          ),
        };
        store.questions.set(qKey, row);
        if (prefer.returnRep) returnedRows.push(deepClone(row));
      } else if (table === "cbt_exam_results") {
        const id =
          cleanItem.id !== undefined && cleanItem.id !== null
            ? Number(cleanItem.id)
            : store.nextResultId++;
        const existingIdx = store.examResults.findIndex((r) => r.id === id);
        if (existingIdx >= 0 && prefer.ignoreDuplicates) continue;
        const row = {
          id,
          student_name: cleanItem.student_name || "-",
          student_nisn: cleanItem.student_nisn || "",
          student_class: cleanItem.student_class || "Umum",
          exam_title: cleanItem.exam_title || "Ujian CBT",
          subject: cleanItem.subject || "Umum",
          final_score: Number(cleanItem.final_score ?? 0),
          correct_count: Number(cleanItem.correct_count ?? 0),
          incorrect_count: Number(cleanItem.incorrect_count ?? 0),
          unattempted_count: Number(cleanItem.unattempted_count ?? 0),
          total_questions: Number(cleanItem.total_questions ?? 0),
          cheat_count: Number(cleanItem.cheat_count ?? 0),
          completed_at: cleanItem.completed_at || formatWibCompletedAt(),
          finish_reason: cleanItem.finish_reason || "Selesai",
          raw_data: cleanItem.raw_data ?? null,
          created_at: cleanItem.created_at || nowIso,
        };
        if (existingIdx >= 0 && prefer.mergeDuplicates) {
          store.examResults[existingIdx] = row;
        } else {
          store.examResults.push(row);
        }
        if (prefer.returnRep) returnedRows.push(deepClone(row));
      }
    }

    if (
      table === "cbt_student_sessions" ||
      table === "cbt_exam_results" ||
      table === "cbt_questions"
    ) {
      emitCbtRealtimeEvent({ table, op: "UPSERT" });
    }

    res.setHeader("Cache-Control", "no-store");
    if (prefer.returnRep) {
      res.setHeader("Content-Type", "application/json");
      res
        .status(201)
        .send(JSON.stringify(wantsSingle ? returnedRows[0] || null : returnedRows));
    } else {
      res.status(201).end();
    }
    return;
  }

  if (cleanMethod === "PATCH") {
    let bodyJson;
    try {
      const raw =
        bodyBuffer && bodyBuffer.length > 0 ? bodyBuffer.toString("utf8") : "{}";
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
    } else if (table === "cbt_student_sessions" && actorRole === "student") {
      const allowedStatuses = new Set(["logged_in", "in_progress", "exited"]);
      if (
        bodyJson.status !== undefined &&
        !allowedStatuses.has(String(bodyJson.status).toLowerCase())
      ) {
        return deny(
          403,
          "Status 'completed' tidak boleh diubah langsung oleh peserta."
        );
      }
      delete bodyJson.final_score;
      delete bodyJson.student_nisn;
    }

    const patchCols = Object.keys(bodyJson || {}).filter((k) =>
      Boolean(schema.cols[k])
    );
    if (patchCols.length === 0) {
      res.setHeader("Cache-Control", "no-store");
      res.status(204).end();
      return;
    }

    try {
      const preds = buildFilterPredicates(table, searchParams);
      const rows = getAllRowsForTable(store, table);
      const updated = [];

      for (const row of rows) {
        if (table === "cbt_school_state" && row.key === "__cbt_auth_secret") {
          continue;
        }
        if (
          table === "cbt_student_sessions" &&
          actorRole === "student" &&
          String(row.student_nisn || "").trim().toUpperCase() !==
            verifiedActor.actorId.trim().toUpperCase()
        ) {
          continue;
        }
        if (!preds.every((p) => p(row))) continue;

        for (const col of patchCols) {
          row[col] = coerceScalar(bodyJson[col], schema.cols[col]);
        }
        updated.push(deepClone(row));
      }

      if (
        table === "cbt_student_sessions" ||
        table === "cbt_exam_results" ||
        table === "cbt_questions"
      ) {
        emitCbtRealtimeEvent({ table, op: "UPDATE" });
      }

      res.setHeader("Cache-Control", "no-store");
      if (prefer.returnRep) {
        res.setHeader("Content-Type", "application/json");
        res.status(200).send(JSON.stringify(updated));
      } else {
        res.status(204).end();
      }
    } catch (err) {
      res.setHeader("Cache-Control", "no-store");
      res.status(err?.httpStatus || 400).json({
        code: err?.pgCode || "XX000",
        message: err?.message || "Update error",
      });
    }
    return;
  }

  if (cleanMethod === "DELETE") {
    try {
      const preds = buildFilterPredicates(table, searchParams);
      const deleted = [];
      const shouldKeep = (row) => {
        if (table === "cbt_school_state" && row.key === "__cbt_auth_secret") {
          return true;
        }
        if (
          table === "cbt_student_sessions" &&
          actorRole === "student" &&
          String(row.student_nisn || "").trim().toUpperCase() !==
            verifiedActor.actorId.trim().toUpperCase()
        ) {
          return true;
        }
        if (preds.every((p) => p(row))) {
          deleted.push(deepClone(row));
          return false;
        }
        return true;
      };

      if (table === "cbt_exam_results") {
        store.examResults = store.examResults.filter(shouldKeep);
      } else if (table === "cbt_school_state") {
        for (const [k, row] of Array.from(store.schoolState.entries())) {
          if (!shouldKeep(row)) store.schoolState.delete(k);
        }
      } else if (table === "cbt_student_sessions") {
        for (const [k, row] of Array.from(store.studentSessions.entries())) {
          if (!shouldKeep(row)) store.studentSessions.delete(k);
        }
      } else if (table === "cbt_questions") {
        for (const [k, row] of Array.from(store.questions.entries())) {
          if (!shouldKeep(row)) store.questions.delete(k);
        }
      }

      if (
        table === "cbt_student_sessions" ||
        table === "cbt_exam_results" ||
        table === "cbt_questions"
      ) {
        emitCbtRealtimeEvent({ table, op: "DELETE" });
      }

      res.setHeader("Cache-Control", "no-store");
      if (prefer.returnRep) {
        res.setHeader("Content-Type", "application/json");
        res.status(200).send(JSON.stringify(deleted));
      } else {
        res.status(204).end();
      }
    } catch (err) {
      res.setHeader("Cache-Control", "no-store");
      res.status(err?.httpStatus || 400).json({
        code: err?.pgCode || "XX000",
        message: err?.message || "Delete error",
      });
    }
    return;
  }

  res.setHeader("Cache-Control", "no-store");
  res.status(405).json({ message: "Method not allowed" });
}
