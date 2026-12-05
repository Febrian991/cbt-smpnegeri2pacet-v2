import { URL } from "node:url";
import { hasPgDatabase, handlePgRestRequest } from "./pg-backend.js";

export const config = {
  api: {
    bodyParser: false,
  },
};

function isAllowedCorsOrigin(originRaw, reqHeaders) {
  const origin = String(originRaw || "").trim();
  if (!origin) return false;
  try {
    const u = new URL(origin);
    const reqHost = String(reqHeaders["x-forwarded-host"] || reqHeaders["host"] || "")
      .split(",")[0]
      .trim()
      .toLowerCase();
    if (reqHost && u.host.toLowerCase() === reqHost) return true;
    const h = u.hostname.toLowerCase();
    if (h === "localhost" || h === "127.0.0.1" || h === "smpn2pacet.my.id" || h.endsWith(".smpn2pacet.my.id")) {
      return true;
    }
    if (h.endsWith(".vercel.app")) return true;
    const allowEnv = String(process.env.CBT_ALLOWED_ORIGINS || "").trim();
    if (allowEnv) {
      const items = allowEnv.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
      if (items.includes(origin.toLowerCase()) || items.includes(u.host.toLowerCase())) {
        return true;
      }
    }
    return false;
  } catch (e) {
    return false;
  }
}

function setCorsHeaders(req, res) {
  const reqHeaders = req.headers || {};
  const origin = reqHeaders["origin"];
  const reqAllow = reqHeaders["access-control-request-headers"];
  if (origin && isAllowedCorsOrigin(origin, reqHeaders)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    reqAllow ||
      "apikey, authorization, content-type, prefer, range, x-client-info, accept-profile, content-profile, x-cbt-bypass-cache, x-cbt-session"
  );
  res.setHeader(
    "Access-Control-Expose-Headers",
    "content-range, preference-applied, x-cbt-cache, x-cbt-proxy-backend"
  );
  res.setHeader("Access-Control-Max-Age", "86400");
  res.setHeader("X-CBT-Proxy-Backend", "vercel-postgres-v18");
  res.setHeader("X-Content-Type-Options", "nosniff");
}

function readRawBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (Buffer.isBuffer(req.body)) return Promise.resolve(req.body);
    if (typeof req.body === "string") return Promise.resolve(Buffer.from(req.body, "utf8"));
    return Promise.resolve(Buffer.from(JSON.stringify(req.body), "utf8"));
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    const MAX_BODY = 15 * 1024 * 1024;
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

function extractTargetPathAndQuery(req) {
  const rawUrl = req.url || "/api/supabase-proxy";
  const parsed = new URL(rawUrl, "http://localhost");
  let proxyPath = parsed.searchParams.get("__proxy_path") || "";
  if (proxyPath) {
    parsed.searchParams.delete("__proxy_path");
    parsed.searchParams.delete("path");
  } else if (req && req.query && req.query.__proxy_path !== undefined) {
    proxyPath = Array.isArray(req.query.__proxy_path)
      ? req.query.__proxy_path.join("/")
      : String(req.query.__proxy_path || "");
    parsed.searchParams.delete("__proxy_path");
    parsed.searchParams.delete("path");
  } else if (parsed.searchParams.has("path")) {
    proxyPath = parsed.searchParams.get("path") || "";
    parsed.searchParams.delete("path");
  } else {
    proxyPath = parsed.pathname.replace(/^\/api\/supabase-proxy\/?/, "");
  }
  const cleanPath = "/" + String(proxyPath || "").replace(/^\/+/, "");
  const qs = parsed.searchParams.toString();
  return {
    pathname: cleanPath,
    search: qs ? `?${qs}` : "",
  };
}

export default async function handler(req, res) {
  setCorsHeaders(req, res);
  const method = String(req.method || "GET").toUpperCase();

  if (method === "OPTIONS") {
    res.status(204).end();
    return;
  }

  const { pathname, search } = extractTargetPathAndQuery(req);

  let bodyBuf = Buffer.alloc(0);
  if (method !== "GET" && method !== "HEAD") {
    try {
      bodyBuf = await readRawBody(req);
    } catch (err) {
      res.status(413).json({ message: err?.message || "Payload terlalu besar" });
      return;
    }
  }

  if (hasPgDatabase()) {
    await handlePgRestRequest({
      method,
      pathname,
      search,
      headers: req.headers || {},
      bodyBuffer: bodyBuf,
      res,
      req,
    });
    return;
  }

  if (pathname === "/__cbt-egress-stats" || pathname === "/__quota") {
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({
      billingWindow: "postgresql-only",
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
      status: "POSTGRES_ONLY",
      warningMessage:
        "Koneksi Supabase & Cloudflare sudah diputus. Gunakan Database PostgreSQL melalui CBT_DATABASE_URL.",
      persistentBackend: "postgresql-v18-vpsmurah",
      topEndpoints: [],
      updatedAt: new Date().toISOString(),
    });
    return;
  }

  res.setHeader("Cache-Control", "no-store");
  res.status(503).json({
    ok: false,
    code: "PG_UNCONFIGURED",
    service: "cbt-vercel-postgres-backend",
    engine: "postgresql-unconfigured",
    hasDatabaseUrl: false,
    message:
      "Koneksi Supabase & Cloudflare sudah diputus. Pasang Environment Variable CBT_DATABASE_URL (URI PostgreSQL VPSMurah) di Vercel Dashboard (Production) lalu Redeploy.",
  });
}
