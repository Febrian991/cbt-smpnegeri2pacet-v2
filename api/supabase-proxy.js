import { URL } from "node:url";
import { hasPgDatabase, handlePgRestRequest } from "./pg-backend.js";

export const config = {
  api: {
    bodyParser: false,
  },
};

const SUPABASE_ORIGIN = (
  process.env.SUPABASE_TARGET_URL || "https://ibmsfedjcathditbedpt.supabase.co"
)
  .trim()
  .replace(/\/+$/, "");
const SUPABASE_ANON_KEY = (process.env.SUPABASE_ANON_KEY || "").trim();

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

function setCorsHeaders(req, res, isPostgresMode = false) {
  const reqAllow = req.headers["access-control-request-headers"];
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    reqAllow ||
      "apikey, authorization, content-type, prefer, range, x-client-info, accept-profile, content-profile, x-cbt-bypass-cache"
  );
  res.setHeader(
    "Access-Control-Expose-Headers",
    "content-range, preference-applied, x-cbt-cache, x-cbt-proxy-backend"
  );
  res.setHeader("Access-Control-Max-Age", "86400");
  res.setHeader("X-CBT-Proxy-Backend", isPostgresMode ? "vercel-postgres-v18" : "vercel-free-proxy");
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
  } else if (req && req.query && req.query.__proxy_path !== undefined) {
    proxyPath = Array.isArray(req.query.__proxy_path)
      ? req.query.__proxy_path.join("/")
      : String(req.query.__proxy_path || "");
    parsed.searchParams.delete("__proxy_path");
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
  const pgActive = hasPgDatabase();
  setCorsHeaders(req, res, pgActive);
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

  if (pgActive) {
    await handlePgRestRequest({
      method,
      pathname,
      search,
      headers: req.headers || {},
      bodyBuffer: bodyBuf,
      res,
    });
    return;
  }

  if (method === "GET" && (pathname === "/" || pathname === "/health" || pathname === "/__cbt-health")) {
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({
      ok: true,
      service: "cbt-vercel-proxy",
      engine: "supabase-proxy",
      hasDatabaseUrl: false,
      target: SUPABASE_ORIGIN,
    });
    return;
  }

  if (pathname === "/__cbt-egress-stats" || pathname === "/__quota") {
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({
      billingWindow: "vercel-hobby-free",
      quotaBytes: 5 * 1024 * 1024 * 1024,
      quotaGB: 5,
      quotaMB: 5120,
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
      persistentBackend: "vercel-edge-cdn",
      topEndpoints: [],
      updatedAt: new Date().toISOString(),
    });
    return;
  }

  const upstreamUrl = new URL(pathname + search, SUPABASE_ORIGIN);
  const fwdHeaders = {};
  for (const [k, v] of Object.entries(req.headers || {})) {
    const lk = k.toLowerCase();
    if (
      lk === "host" ||
      lk === "connection" ||
      lk === "content-length" ||
      lk === "accept-encoding" ||
      lk.startsWith("x-vercel-") ||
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

  try {
    const upstreamRes = await fetch(upstreamUrl.toString(), {
      method,
      headers: fwdHeaders,
      body: method === "GET" || method === "HEAD" ? undefined : bodyBuf,
      signal: AbortSignal.timeout(22000),
    });

    const arrBuf = method === "HEAD" ? new ArrayBuffer(0) : await upstreamRes.arrayBuffer();
    const outBuf = Buffer.from(arrBuf);

    upstreamRes.headers.forEach((value, key) => {
      const lk = key.toLowerCase();
      if (!HOP_OR_ENCODING_HEADERS.has(lk)) {
        res.setHeader(lk, value);
      }
    });

    const bypass =
      req.headers["x-cbt-bypass-cache"] === "1" ||
      String(req.headers["cache-control"] || "").toLowerCase().includes("no-cache");
    const isCacheableTable =
      !bypass &&
      method === "GET" &&
      upstreamRes.ok &&
      (pathname === "/rest/v1/cbt_questions" || pathname === "/rest/v1/cbt_school_state");

    if (isCacheableTable) {
      res.setHeader("Cache-Control", "public, s-maxage=300, stale-while-revalidate=600");
      res.setHeader("X-CBT-Cache", "VERCEL-CDN-EDGE");
    } else {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-CBT-Cache", "BYPASS");
    }

    res.status(upstreamRes.status);
    if (method === "HEAD") {
      res.end();
    } else {
      res.setHeader("Content-Length", String(outBuf.byteLength));
      res.end(outBuf);
    }
  } catch (err) {
    res.setHeader("Cache-Control", "no-store");
    res.status(502).json({
      message: "Vercel Proxy upstream error: " + (err?.message || "Network error"),
    });
  }
}
