import http from "node:http";
import { URL } from "node:url";

// ============================================================================
// HUGGING FACE SPACES: SUPABASE REVERSE PROXY + 16GB RAM SHARED CACHE
// ============================================================================
// - Port default HF Spaces Docker: 7860 (process.env.PORT)
// - Unlimited bandwidth & tanpa batas 100.000 request/hari Cloudflare
// - Singleflight Request Coalescing: 250 siswa bersamaan = 1 request ke Supabase
// - Kompatibel penuh dengan endpoint Admin /__cbt-egress-stats
// ============================================================================

const PORT = Number(process.env.PORT || 7860);
const SUPABASE_ORIGIN = (
  process.env.SUPABASE_TARGET_URL || "https://ibmsfedjcathditbedpt.supabase.co"
)
  .trim()
  .replace(/\/+$/, "");
const SUPABASE_ANON_KEY = (
  process.env.SUPABASE_ANON_KEY || "sb_publishable_k_36nCyvisFcxpAN6okLHg_7076YXri"
).trim();
const HF_TOKEN = (process.env.HF_TOKEN || "").trim();
const HF_DATASET_REPO = (process.env.HF_DATASET_REPO || "").trim().replace(/^\/+|\/+$/g, "");
const HF_HUB_ORIGIN = (process.env.HF_HUB_ORIGIN || "https://huggingface.co").trim().replace(/\/+$/, "");

let lastHfBackupInfo = {
  lastBackupAt: null,
  lastBackupPath: null,
  lastBackupError: null,
};

const SUPABASE_EGRESS_QUOTA_GB = Math.max(
  1,
  Number(process.env.SUPABASE_EGRESS_QUOTA_GB || 5)
);
const EGRESS_WARNING_PCT = Number(process.env.EGRESS_WARNING_PCT || 70);
const EGRESS_CRITICAL_PCT = Number(process.env.EGRESS_CRITICAL_PCT || 90);
const BILLING_RESET_DAY = Number(process.env.BILLING_RESET_DAY || 14);
const INITIAL_EGRESS_MB = Math.max(0, Number(process.env.INITIAL_EGRESS_MB || 0));

const QUOTA_BYTES = SUPABASE_EGRESS_QUOTA_GB * 1024 * 1024 * 1024;
const MAX_CACHE_ENTRIES = 1000;
const MAX_CACHE_BYTES = 512 * 1024 * 1024; // 512 MB shared RAM cache (dari 16 GB RAM HF)
const MAX_SINGLE_ENTRY_BYTES = 16 * 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = Number(process.env.UPSTREAM_TIMEOUT_MS || 25000);

const MEM_CACHE = new Map();
const INFLIGHT = new Map();
let totalCacheBytes = 0;

const MEM_STATS = {
  billingWindow: "",
  egressBytes: Math.round(INITIAL_EGRESS_MB * 1024 * 1024),
  savedBytes: 0,
  upstreamHits: 0,
  cacheHits: 0,
  coalescedHits: 0,
  endpoints: {},
  updatedAt: new Date().toISOString(),
};

function buildCorsHeaders(reqHeaders) {
  const reqAllow = reqHeaders["access-control-request-headers"];
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      reqAllow ||
      "apikey, authorization, content-type, prefer, range, x-client-info, accept-profile, content-profile, x-cbt-bypass-cache",
    "Access-Control-Expose-Headers":
      "content-range, preference-applied, x-cbt-cache, x-cbt-proxy-backend, x-cbt-egress-bytes, x-cbt-saved-bytes, x-cbt-egress-percent, x-cbt-quota-status, x-cbt-quota-warning",
    "Access-Control-Max-Age": "86400",
    "X-CBT-Proxy-Backend": "hf-space-ram-16gb",
  };
}

function getBillingWindow(nowDate = new Date()) {
  const y = nowDate.getUTCFullYear();
  const m = nowDate.getUTCMonth();
  const d = nowDate.getUTCDate();
  const resetDay = Math.max(1, Math.min(28, BILLING_RESET_DAY));

  let startYear = y;
  let startMonth = m;
  if (d < resetDay) {
    startMonth -= 1;
    if (startMonth < 0) {
      startMonth = 11;
      startYear -= 1;
    }
  }
  let endYear = startYear;
  let endMonth = startMonth + 1;
  if (endMonth > 11) {
    endMonth = 0;
    endYear += 1;
  }
  const pad = (n) => String(n).padStart(2, "0");
  return `${startYear}-${pad(startMonth + 1)}-${pad(resetDay)}_to_${endYear}-${pad(endMonth + 1)}-${pad(resetDay)}`;
}

function normalizeEndpointLabel(pathname) {
  if (pathname.startsWith("/rest/v1/rpc/")) {
    return "rpc/" + pathname.slice("/rest/v1/rpc/".length).split("/")[0];
  }
  if (pathname.startsWith("/rest/v1/")) {
    return "table/" + pathname.slice("/rest/v1/".length).split("/")[0];
  }
  return pathname || "/";
}

function resetStatsForWindow(win, initialBytes = 0) {
  MEM_STATS.billingWindow = win;
  MEM_STATS.egressBytes = Math.max(0, Math.round(initialBytes));
  MEM_STATS.savedBytes = 0;
  MEM_STATS.upstreamHits = 0;
  MEM_STATS.cacheHits = 0;
  MEM_STATS.coalescedHits = 0;
  MEM_STATS.endpoints = {};
  MEM_STATS.updatedAt = new Date().toISOString();
}

function recordTraffic(pathname, byteLen, isCacheServed, isCoalesced = false) {
  const win = getBillingWindow();
  if (!MEM_STATS.billingWindow) {
    MEM_STATS.billingWindow = win;
  } else if (MEM_STATS.billingWindow !== win) {
    resetStatsForWindow(win, 0);
  }

  const safeBytes = Math.max(0, Number(byteLen) || 0);
  const ep = normalizeEndpointLabel(pathname);
  if (!MEM_STATS.endpoints[ep]) {
    MEM_STATS.endpoints[ep] = { egressBytes: 0, savedBytes: 0, upstreamHits: 0, cacheHits: 0 };
  }
  if (isCacheServed) {
    MEM_STATS.savedBytes += safeBytes;
    MEM_STATS.cacheHits += 1;
    if (isCoalesced) MEM_STATS.coalescedHits += 1;
    MEM_STATS.endpoints[ep].savedBytes += safeBytes;
    MEM_STATS.endpoints[ep].cacheHits += 1;
  } else {
    MEM_STATS.egressBytes += safeBytes;
    MEM_STATS.upstreamHits += 1;
    MEM_STATS.endpoints[ep].egressBytes += safeBytes;
    MEM_STATS.endpoints[ep].upstreamHits += 1;
  }
  MEM_STATS.updatedAt = new Date().toISOString();
}

function computeQuotaSummary() {
  const win = getBillingWindow();
  if (!MEM_STATS.billingWindow) MEM_STATS.billingWindow = win;

  const pctRaw = QUOTA_BYTES > 0 ? (MEM_STATS.egressBytes / QUOTA_BYTES) * 100 : 0;
  const percentUsed = Number(pctRaw.toFixed(2));
  const totalReq = MEM_STATS.upstreamHits + MEM_STATS.cacheHits;
  const cacheHitRatePct = totalReq > 0 ? Number(((MEM_STATS.cacheHits / totalReq) * 100).toFixed(1)) : 0;
  const egressMB = Number((MEM_STATS.egressBytes / (1024 * 1024)).toFixed(2));
  const savedMB = Number((MEM_STATS.savedBytes / (1024 * 1024)).toFixed(2));
  const quotaMB = Number((QUOTA_BYTES / (1024 * 1024)).toFixed(0));

  let status = "OK";
  let warningMessage = "";
  if (pctRaw >= 100) {
    status = "EXCEEDED";
    warningMessage = `Kuota Egress Supabase ${SUPABASE_EGRESS_QUOTA_GB} GB telah terlampaui (${percentUsed}% / ${egressMB} MB).`;
  } else if (pctRaw >= EGRESS_CRITICAL_PCT) {
    status = "CRITICAL";
    warningMessage = `KRITIS: Pemakaian Egress Supabase mencapai ${percentUsed}% (${egressMB} MB dari ${SUPABASE_EGRESS_QUOTA_GB} GB).`;
  } else if (pctRaw >= EGRESS_WARNING_PCT) {
    status = "WARNING";
    warningMessage = `Peringatan Dini: Pemakaian Egress Supabase sudah ${percentUsed}% (${egressMB} MB dari ${SUPABASE_EGRESS_QUOTA_GB} GB).`;
  }

  const topEndpoints = Object.entries(MEM_STATS.endpoints || {})
    .map(([name, info]) => ({
      name,
      egressMB: Number(((info.egressBytes || 0) / (1024 * 1024)).toFixed(3)),
      savedMB: Number(((info.savedBytes || 0) / (1024 * 1024)).toFixed(3)),
      upstreamHits: info.upstreamHits || 0,
      cacheHits: info.cacheHits || 0,
    }))
    .sort((a, b) => b.egressMB + b.savedMB - (a.egressMB + a.savedMB))
    .slice(0, 8);

  return {
    billingWindow: MEM_STATS.billingWindow || win,
    quotaBytes: QUOTA_BYTES,
    quotaGB: SUPABASE_EGRESS_QUOTA_GB,
    quotaMB,
    egressBytes: MEM_STATS.egressBytes,
    savedBytes: MEM_STATS.savedBytes,
    egressMB,
    savedMB,
    percentUsed,
    warningThresholdPct: EGRESS_WARNING_PCT,
    criticalThresholdPct: EGRESS_CRITICAL_PCT,
    upstreamHits: MEM_STATS.upstreamHits,
    cacheHits: MEM_STATS.cacheHits,
    coalescedHits: MEM_STATS.coalescedHits,
    cacheHitRatePct,
    status,
    warningMessage,
    persistentBackend: "hf-space-ram-16gb",
    hfDatasetBackupConfigured: Boolean(HF_TOKEN && HF_DATASET_REPO),
    hfDatasetRepo: HF_DATASET_REPO || null,
    lastHfBackupAt: lastHfBackupInfo.lastBackupAt,
    ramCacheEntries: MEM_CACHE.size,
    ramCacheMB: Number((totalCacheBytes / (1024 * 1024)).toFixed(2)),
    topEndpoints,
    updatedAt: MEM_STATS.updatedAt,
  };
}

function attachQuotaHeaders(headersObj) {
  const s = computeQuotaSummary();
  headersObj["X-CBT-Egress-Bytes"] = String(s.egressBytes);
  headersObj["X-CBT-Saved-Bytes"] = String(s.savedBytes);
  headersObj["X-CBT-Egress-Percent"] = String(s.percentUsed);
  headersObj["X-CBT-Quota-Status"] = s.status;
  if (s.warningMessage) {
    headersObj["X-CBT-Quota-Warning"] = s.warningMessage;
  }
}

function getCacheTtlSeconds(method, pathname, bypass) {
  if (bypass) return 0;
  if (
    pathname.startsWith("/rest/v1/cbt_exam_results") ||
    pathname === "/rest/v1/rpc/cbt_grade_and_submit_exam" ||
    pathname === "/rest/v1/rpc/cbt_verify_student_login" ||
    pathname === "/rest/v1/rpc/cbt_verify_teacher_login" ||
    pathname === "/rest/v1/rpc/cbt_sync_token_vault" ||
    pathname === "/rest/v1/rpc/cbt_sync_question_vault"
  ) {
    return 0;
  }
  if (method === "GET" || method === "HEAD") {
    if (pathname === "/rest/v1/cbt_questions") return 3600;
    if (pathname === "/rest/v1/cbt_school_state") return 600;
    if (pathname === "/rest/v1/cbt_student_sessions") return 8;
  }
  if (method === "POST") {
    if (pathname === "/rest/v1/rpc/cbt_get_public_exam_config") return 600;
    if (pathname === "/rest/v1/rpc/cbt_lookup_student_hint") return 3600;
    if (pathname === "/rest/v1/rpc/cbt_verify_exam_token") return 15;
  }
  return 0;
}

function invalidateCacheForPath(pathname) {
  let prefixes = [];
  if (pathname.includes("cbt_questions") || pathname.includes("cbt_sync_question_vault")) {
    prefixes = ["/rest/v1/cbt_questions"];
  } else if (pathname.includes("cbt_school_state") || pathname.includes("cbt_sync_token_vault") || pathname.includes("cbt_exam_tokens")) {
    prefixes = [
      "/rest/v1/cbt_school_state",
      "/rest/v1/rpc/cbt_get_public_exam_config",
      "/rest/v1/rpc/cbt_lookup_student_hint",
      "/rest/v1/rpc/cbt_verify_exam_token",
    ];
  } else if (pathname.includes("cbt_student_sessions")) {
    prefixes = ["/rest/v1/cbt_student_sessions"];
  }
  if (prefixes.length === 0) return;

  for (const [key, entry] of MEM_CACHE.entries()) {
    if (prefixes.some((p) => key.includes("|" + p + "|") || key.includes("|" + p + "?"))) {
      totalCacheBytes = Math.max(0, totalCacheBytes - entry.size);
      MEM_CACHE.delete(key);
    }
  }
}

function setMemCache(key, entry) {
  if (entry.size > MAX_SINGLE_ENTRY_BYTES) return;
  const old = MEM_CACHE.get(key);
  if (old) {
    totalCacheBytes = Math.max(0, totalCacheBytes - old.size);
    MEM_CACHE.delete(key);
  }
  while (
    (MEM_CACHE.size >= MAX_CACHE_ENTRIES || totalCacheBytes + entry.size > MAX_CACHE_BYTES) &&
    MEM_CACHE.size > 0
  ) {
    const oldestKey = MEM_CACHE.keys().next().value;
    const oldest = MEM_CACHE.get(oldestKey);
    MEM_CACHE.delete(oldestKey);
    if (oldest) totalCacheBytes = Math.max(0, totalCacheBytes - oldest.size);
  }
  MEM_CACHE.set(key, entry);
  totalCacheBytes += entry.size;
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    const MAX_BODY = 25 * 1024 * 1024;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function sendJson(res, reqHeaders, statusCode, payload) {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  const outHeaders = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": String(body.byteLength),
    ...buildCorsHeaders(reqHeaders),
  };
  attachQuotaHeaders(outHeaders);
  res.writeHead(statusCode, outHeaders);
  res.end(body);
}

const HOP_OR_ENCODING_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "content-encoding",
  "content-length",
  "set-cookie",
]);

function extractSafeResponseHeaders(upstreamHeaders) {
  const out = {};
  upstreamHeaders.forEach((value, key) => {
    const lk = key.toLowerCase();
    if (!HOP_OR_ENCODING_HEADERS.has(lk)) {
      out[lk] = value;
    }
  });
  return out;
}

const server = http.createServer(async (req, res) => {
  const reqHeaders = req.headers || {};
  const method = String(req.method || "GET").toUpperCase();

  if (method === "OPTIONS") {
    res.writeHead(204, buildCorsHeaders(reqHeaders));
    res.end();
    return;
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(req.url || "/", "http://localhost");
  } catch (e) {
    sendJson(res, reqHeaders, 400, { message: "URL tidak valid" });
    return;
  }

  const pathname = parsedUrl.pathname;

  // Healthcheck root untuk Hugging Face Spaces & verifikasi cepat
  if (method === "GET" && (pathname === "/" || pathname === "/health" || pathname === "/__cbt-health")) {
    sendJson(res, reqHeaders, 200, {
      ok: true,
      service: "cbt-hf-proxy",
      target: SUPABASE_ORIGIN,
      hfDatasetBackupConfigured: Boolean(HF_TOKEN && HF_DATASET_REPO),
      hfDatasetRepo: HF_DATASET_REPO || null,
      lastHfBackupAt: lastHfBackupInfo.lastBackupAt,
      ramCacheEntries: MEM_CACHE.size,
      ramCacheMB: Number((totalCacheBytes / (1024 * 1024)).toFixed(2)),
      inflightCount: INFLIGHT.size,
      uptimeSeconds: Math.round(process.uptime()),
    });
    return;
  }

  // Status & Arsip Backup Permanen ke Hugging Face Dataset (memakai Secret HF_TOKEN di Space)
  if (pathname === "/__cbt-hf-backup/status" && method === "GET") {
    sendJson(res, reqHeaders, 200, {
      configured: Boolean(HF_TOKEN && HF_DATASET_REPO),
      datasetRepo: HF_DATASET_REPO || null,
      lastBackupAt: lastHfBackupInfo.lastBackupAt,
      lastBackupPath: lastHfBackupInfo.lastBackupPath,
      lastBackupError: lastHfBackupInfo.lastBackupError,
    });
    return;
  }

  if (pathname === "/__cbt-hf-backup" && method === "POST") {
    if (!HF_TOKEN || !HF_DATASET_REPO) {
      sendJson(res, reqHeaders, 400, {
        ok: false,
        message: "Secret HF_TOKEN atau HF_DATASET_REPO belum diatur di Settings -> Variables & Secrets Space Hugging Face.",
      });
      return;
    }

    let payload;
    try {
      const rawBuf = await readRequestBody(req);
      payload = JSON.parse(rawBuf.toString("utf8") || "{}");
    } catch (err) {
      sendJson(res, reqHeaders, 400, { ok: false, message: "Format payload backup tidak valid." });
      return;
    }

    const identifier = String(payload?.identifier || "").trim();
    const pin = String(payload?.pin || "").trim();
    const backupObj = payload?.backup;
    if (!identifier || !pin || !backupObj || typeof backupObj !== "object") {
      sendJson(res, reqHeaders, 400, { ok: false, message: "Kredensial Admin atau data backup belum lengkap." });
      return;
    }

    const apiKeyToUse = String(reqHeaders["apikey"] || SUPABASE_ANON_KEY || "").trim();
    if (!apiKeyToUse) {
      sendJson(res, reqHeaders, 500, { ok: false, message: "API Key Supabase belum tersedia untuk verifikasi Admin." });
      return;
    }

    try {
      const authRes = await fetch(`${SUPABASE_ORIGIN}/rest/v1/rpc/cbt_verify_teacher_login`, {
        method: "POST",
        headers: {
          apikey: apiKeyToUse,
          authorization: `Bearer ${apiKeyToUse}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ p_identifier: identifier, p_pin: pin }),
        signal: AbortSignal.timeout(12000),
      });
      if (!authRes.ok) {
        sendJson(res, reqHeaders, 403, { ok: false, message: "Verifikasi Admin ke Supabase gagal." });
        return;
      }
      const authJson = await authRes.json();
      if (!authJson || !authJson.ok || String(authJson.role || "").toLowerCase() !== "admin") {
        sendJson(res, reqHeaders, 403, { ok: false, message: "Hanya Super Admin terverifikasi yang dapat mengarsipkan backup ke Hugging Face Dataset." });
        return;
      }
    } catch (authErr) {
      sendJson(res, reqHeaders, 502, { ok: false, message: "Gagal memverifikasi Admin: " + (authErr?.message || "Network error") });
      return;
    }

    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const snapshotPath = `backups/snapshots/cbt-backup-${stamp}.json`;
      const jsonB64 = Buffer.from(JSON.stringify(backupObj, null, 2), "utf8").toString("base64");
      const ndjson = [
        JSON.stringify({ key: "header", value: { summary: `CBT Backup Snapshot (${stamp})` } }),
        JSON.stringify({ key: "file", value: { content: jsonB64, path: "backups/cbt-backup-latest.json", encoding: "base64" } }),
        JSON.stringify({ key: "file", value: { content: jsonB64, path: snapshotPath, encoding: "base64" } }),
      ].join("\n");

      const hfRes = await fetch(`${HF_HUB_ORIGIN}/api/datasets/${HF_DATASET_REPO}/commit/main`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${HF_TOKEN}`,
          "content-type": "application/x-ndjson",
        },
        body: ndjson,
        signal: AbortSignal.timeout(25000),
      });

      const hfText = await hfRes.text();
      if (!hfRes.ok) {
        lastHfBackupInfo.lastBackupError = `HTTP ${hfRes.status}: ${hfText.slice(0, 200)}`;
        sendJson(res, reqHeaders, hfRes.status, {
          ok: false,
          message: `Gagal mengunggah ke Hugging Face Dataset (${hfRes.status}). Pastikan token CBT-SMPN2-PACET-STORAGE memiliki izin Write ke dataset ${HF_DATASET_REPO}.`,
          detail: hfText.slice(0, 200),
        });
        return;
      }

      let hfData = {};
      try {
        hfData = JSON.parse(hfText || "{}");
      } catch (e) {}

      lastHfBackupInfo = {
        lastBackupAt: new Date().toISOString(),
        lastBackupPath: snapshotPath,
        lastBackupError: null,
      };
      sendJson(res, reqHeaders, 200, {
        ok: true,
        datasetRepo: HF_DATASET_REPO,
        path: snapshotPath,
        latestPath: "backups/cbt-backup-latest.json",
        savedAt: lastHfBackupInfo.lastBackupAt,
        commitUrl: hfData.commitUrl || `https://huggingface.co/datasets/${HF_DATASET_REPO}/tree/main/backups`,
      });
    } catch (hfErr) {
      lastHfBackupInfo.lastBackupError = hfErr?.message || "HF Hub error";
      sendJson(res, reqHeaders, 502, {
        ok: false,
        message: "Gagal menghubungi Hugging Face Hub: " + lastHfBackupInfo.lastBackupError,
      });
    }
    return;
  }

  // Endpoint Admin untuk monitor & kalibrasi Egress
  if (pathname === "/__cbt-egress-stats" || pathname === "/__quota") {
    if (method === "POST") {
      try {
        const rawBuf = await readRequestBody(req);
        const cmd = JSON.parse(rawBuf.toString("utf8") || "{}");
        if (cmd.action === "reset") {
          resetStatsForWindow(getBillingWindow(), 0);
        } else if (cmd.action === "set_initial_mb") {
          const mb = Math.max(0, Number(cmd.mb || 0));
          MEM_STATS.egressBytes = Math.round(mb * 1024 * 1024);
          MEM_STATS.updatedAt = new Date().toISOString();
        }
      } catch (e) {}
    }
    sendJson(res, reqHeaders, 200, computeQuotaSummary());
    return;
  }

  let bodyBuf = Buffer.alloc(0);
  if (method !== "GET" && method !== "HEAD") {
    try {
      bodyBuf = await readRequestBody(req);
    } catch (err) {
      sendJson(res, reqHeaders, 413, { message: err.message || "Payload terlalu besar" });
      return;
    }
  }

  const bypass =
    reqHeaders["x-cbt-bypass-cache"] === "1" ||
    String(reqHeaders["cache-control"] || "").toLowerCase().includes("no-cache");

  const ttl = getCacheTtlSeconds(method, pathname, bypass);

  if (ttl === 0 && (method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE")) {
    invalidateCacheForPath(pathname);
  }

  const bodyTextForKey = ttl > 0 && bodyBuf.byteLength > 0 ? bodyBuf.toString("utf8") : "";
  const apiKeyHint = String(reqHeaders["apikey"] || "").slice(-10);
  const memKey =
    ttl > 0
      ? [
          method,
          pathname + parsedUrl.search,
          reqHeaders["range"] || "",
          reqHeaders["prefer"] || "",
          reqHeaders["accept"] || "",
          apiKeyHint,
          bodyTextForKey,
        ].join("|")
      : null;

  let staleEntry = null;
  if (memKey) {
    const cached = MEM_CACHE.get(memKey);
    if (cached) {
      if (cached.expiresAt > Date.now()) {
        recordTraffic(pathname, method === "HEAD" ? 0 : cached.size, true, false);
        const hitHeaders = {
          ...cached.headers,
          ...buildCorsHeaders(reqHeaders),
          "X-CBT-Cache": "HIT-MEM",
          "Content-Length": method === "HEAD" ? "0" : String(cached.size),
        };
        attachQuotaHeaders(hitHeaders);
        res.writeHead(cached.status, hitHeaders);
        res.end(method === "HEAD" ? undefined : cached.body);
        return;
      }
      staleEntry = cached;
    }
  }

  const performUpstreamFetch = async () => {
    const upstreamUrl = new URL(pathname + parsedUrl.search, SUPABASE_ORIGIN);
    const fwdHeaders = {};
    for (const [k, v] of Object.entries(reqHeaders)) {
      const lk = k.toLowerCase();
      if (
        lk === "host" ||
        lk === "connection" ||
        lk === "content-length" ||
        lk === "accept-encoding" ||
        lk.startsWith("cf-") ||
        lk.startsWith("x-forwarded-")
      ) {
        continue;
      }
      if (Array.isArray(v)) fwdHeaders[k] = v.join(", ");
      else if (v !== undefined) fwdHeaders[k] = String(v);
    }

    if (SUPABASE_ANON_KEY) {
      fwdHeaders["apikey"] = SUPABASE_ANON_KEY;
      const authHdr = fwdHeaders["authorization"] || "";
      if (!authHdr || authHdr.toLowerCase().startsWith("bearer ")) {
        fwdHeaders["authorization"] = "Bearer " + SUPABASE_ANON_KEY;
      }
    }

    const upstreamRes = await fetch(upstreamUrl.toString(), {
      method,
      headers: fwdHeaders,
      body: method === "GET" || method === "HEAD" ? undefined : bodyBuf,
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });

    const arrBuf = method === "HEAD" ? new ArrayBuffer(0) : await upstreamRes.arrayBuffer();
    const outBuf = Buffer.from(arrBuf);
    const safeHeaders = extractSafeResponseHeaders(upstreamRes.headers);

    return {
      status: upstreamRes.status,
      ok: upstreamRes.ok,
      headers: safeHeaders,
      body: outBuf,
      size: outBuf.byteLength,
    };
  };

  try {
    let result;
    let isCoalescedFollower = false;

    if (memKey && method !== "HEAD") {
      let inflightPromise = INFLIGHT.get(memKey);
      if (inflightPromise) {
        isCoalescedFollower = true;
        result = await inflightPromise;
      } else {
        inflightPromise = performUpstreamFetch();
        INFLIGHT.set(memKey, inflightPromise);
        try {
          result = await inflightPromise;
          if (result.ok) {
            setMemCache(memKey, {
              expiresAt: Date.now() + ttl * 1000,
              status: result.status,
              headers: result.headers,
              body: result.body,
              size: result.size,
            });
          }
        } finally {
          INFLIGHT.delete(memKey);
        }
      }
    } else {
      result = await performUpstreamFetch();
    }

    if (!result.ok && staleEntry && result.status >= 400) {
      recordTraffic(pathname, method === "HEAD" ? 0 : staleEntry.size, true, false);
      const staleHeaders = {
        ...staleEntry.headers,
        ...buildCorsHeaders(reqHeaders),
        "X-CBT-Cache": "STALE-FALLBACK",
        "Content-Length": method === "HEAD" ? "0" : String(staleEntry.size),
      };
      attachQuotaHeaders(staleHeaders);
      res.writeHead(staleEntry.status, staleHeaders);
      res.end(method === "HEAD" ? undefined : staleEntry.body);
      return;
    }

    if (isCoalescedFollower) {
      recordTraffic(pathname, result.size, true, true);
    } else {
      const approxHeaderBytes = 350;
      recordTraffic(pathname, result.size + approxHeaderBytes, false, false);
    }

    const outHeaders = {
      ...result.headers,
      ...buildCorsHeaders(reqHeaders),
      "X-CBT-Cache": isCoalescedFollower ? "COALESCE-HIT" : ttl > 0 ? "MISS" : "BYPASS",
      "Content-Length": method === "HEAD" ? "0" : String(result.size),
    };
    attachQuotaHeaders(outHeaders);
    res.writeHead(result.status, outHeaders);
    res.end(method === "HEAD" ? undefined : result.body);
  } catch (err) {
    if (staleEntry) {
      recordTraffic(pathname, method === "HEAD" ? 0 : staleEntry.size, true, false);
      const staleHeaders = {
        ...staleEntry.headers,
        ...buildCorsHeaders(reqHeaders),
        "X-CBT-Cache": "STALE-FALLBACK",
        "Content-Length": method === "HEAD" ? "0" : String(staleEntry.size),
      };
      attachQuotaHeaders(staleHeaders);
      res.writeHead(staleEntry.status, staleHeaders);
      res.end(method === "HEAD" ? undefined : staleEntry.body);
      return;
    }
    sendJson(res, reqHeaders, 502, {
      message: "HF Proxy upstream error: " + (err && err.message ? err.message : "Network error"),
    });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`CBT Hugging Face Proxy listening on port ${PORT} -> ${SUPABASE_ORIGIN}`);
});
