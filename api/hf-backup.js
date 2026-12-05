import { URL } from "node:url";
import {
  hasPgDatabase,
  verifyTeacherAdminPg,
  resolveVerifiedSessionFromHeaders,
  refreshVerifiedStaffAccount,
  getClientIp,
} from "./pg-backend.js";

const HF_TOKEN = (process.env.HF_TOKEN || "").trim();
const HF_DATASET_REPO = (
  process.env.HF_DATASET_REPO || "Febrian1919/cbt-smpn2-pacet-storage"
)
  .trim()
  .replace(/^\/+|\/+$/g, "");
const HF_HUB_ORIGIN = (process.env.HF_HUB_ORIGIN || "https://huggingface.co")
  .trim()
  .replace(/\/+$/, "");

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

function setCors(req, res) {
  const reqHeaders = req.headers || {};
  const origin = reqHeaders["origin"];
  if (origin && isAllowedCorsOrigin(origin, reqHeaders)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "apikey, authorization, content-type, x-cbt-session"
  );
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) {
    return req.body;
  }
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return JSON.parse(raw || "{}");
}

export default async function handler(req, res) {
  setCors(req, res);
  const method = String(req.method || "GET").toUpperCase();
  if (method === "OPTIONS") {
    res.status(204).end();
    return;
  }

  if (method === "GET") {
    res.status(200).json({
      configured: Boolean(HF_TOKEN && HF_DATASET_REPO),
      datasetRepo: HF_DATASET_REPO || null,
    });
    return;
  }

  if (method !== "POST") {
    res.status(405).json({ ok: false, message: "Method not allowed" });
    return;
  }

  if (!HF_TOKEN || !HF_DATASET_REPO) {
    res.status(400).json({
      ok: false,
      message:
        "Environment Variable HF_TOKEN belum diisi di Vercel Dashboard (Settings -> Environment Variables). Isi dengan token CBT-SMPN2-PACET-STORAGE Anda lalu redeploy.",
    });
    return;
  }

  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (e) {
    res.status(400).json({ ok: false, message: "Format payload backup tidak valid." });
    return;
  }

  const action = String(payload?.action || "upload").trim().toLowerCase();
  const identifier = String(payload?.identifier || "").trim();
  const pin = String(payload?.pin || "").trim();
  if (action === "upload") {
    const backupObj = payload?.backup;
    if (!backupObj || typeof backupObj !== "object") {
      res.status(400).json({ ok: false, message: "Data backup belum lengkap." });
      return;
    }
  }

  if (!hasPgDatabase()) {
    res.status(503).json({
      ok: false,
      message:
        "Database PostgreSQL belum aktif. Pasang CBT_DATABASE_URL di Vercel Environment Variables (Production) lalu Redeploy.",
    });
    return;
  }

  try {
    const { session } = await resolveVerifiedSessionFromHeaders(req.headers || {});
    const staff = session ? await refreshVerifiedStaffAccount(session) : null;
    let isVerifiedAdmin = Boolean(staff && staff.role === "admin");

    if (!isVerifiedAdmin) {
      if (!identifier || !pin) {
        res.status(403).json({
          ok: false,
          message: "Sesi atau kredensial Super Admin wajib dilengkapi untuk mengakses backup.",
        });
        return;
      }
      const clientIp = getClientIp(req.headers || {}, req?.socket || null);
      const pgAuth = await verifyTeacherAdminPg(identifier, pin, clientIp);
      if (pgAuth.rateLimited) {
        res.status(429).json({
          ok: false,
          message: pgAuth.data?.message || "Terlalu banyak percobaan otorisasi gagal.",
        });
        return;
      }
      isVerifiedAdmin = Boolean(pgAuth && pgAuth.ok);
    }

    if (!isVerifiedAdmin) {
      res.status(403).json({
        ok: false,
        message:
          "Hanya Super Admin terverifikasi yang dapat mengakses arsip backup Hugging Face Dataset.",
      });
      return;
    }
  } catch (authErr) {
    res.status(502).json({
      ok: false,
      message: "Gagal memverifikasi Admin ke PostgreSQL: " + (authErr?.message || "Connection error"),
    });
    return;
  }

  if (action === "list") {
    try {
      const treeRes = await fetch(
        `${HF_HUB_ORIGIN}/api/datasets/${HF_DATASET_REPO}/tree/main/backups?recursive=true`,
        {
          method: "GET",
          headers: {
            authorization: `Bearer ${HF_TOKEN}`,
          },
          signal: AbortSignal.timeout(20000),
        }
      );

      if (treeRes.status === 404) {
        res.status(200).json({
          ok: true,
          datasetRepo: HF_DATASET_REPO,
          files: [],
          message: "Belum ada folder backups/ di Hugging Face Dataset (belum pernah diarsipkan).",
        });
        return;
      }

      const rawTree = await treeRes.text();
      if (!treeRes.ok) {
        res.status(treeRes.status).json({
          ok: false,
          message: `Gagal membaca daftar snapshot Hugging Face (${treeRes.status}).`,
          detail: rawTree.slice(0, 200),
        });
        return;
      }

      let entries = [];
      try {
        entries = JSON.parse(rawTree || "[]");
      } catch (e) {
        entries = [];
      }

      const files = (Array.isArray(entries) ? entries : [])
        .filter(
          (item) =>
            item &&
            item.type === "file" &&
            typeof item.path === "string" &&
            (item.path === "backups/cbt-backup-latest.json" ||
              /^backups\/snapshots\/cbt-backup-[A-Za-z0-9_.-]+\.json$/.test(item.path))
        )
        .map((item) => ({
          path: item.path,
          size: Number(item.size || 0),
          oid: String(item.oid || ""),
        }))
        .sort((a, b) => {
          if (a.path === "backups/cbt-backup-latest.json") return -1;
          if (b.path === "backups/cbt-backup-latest.json") return 1;
          return b.path.localeCompare(a.path);
        });

      res.status(200).json({
        ok: true,
        datasetRepo: HF_DATASET_REPO,
        files,
      });
    } catch (hfErr) {
      res.status(502).json({
        ok: false,
        message: "Gagal menghubungi Hugging Face Hub: " + (hfErr?.message || "Network error"),
      });
    }
    return;
  }

  if (action === "restore") {
    const requestedPath = String(payload?.snapshotPath || "backups/cbt-backup-latest.json").trim();
    const isAllowedPath =
      requestedPath === "backups/cbt-backup-latest.json" ||
      /^backups\/snapshots\/cbt-backup-[A-Za-z0-9_.-]+\.json$/.test(requestedPath);

    if (!isAllowedPath) {
      res.status(400).json({ ok: false, message: "Path file snapshot Hugging Face tidak valid." });
      return;
    }

    try {
      const fileRes = await fetch(
        `${HF_HUB_ORIGIN}/datasets/${HF_DATASET_REPO}/resolve/main/${requestedPath}`,
        {
          method: "GET",
          headers: {
            authorization: `Bearer ${HF_TOKEN}`,
          },
          signal: AbortSignal.timeout(25000),
        }
      );

      if (fileRes.status === 404) {
        res.status(404).json({
          ok: false,
          message: `Snapshot "${requestedPath}" belum ditemukan di Hugging Face Dataset (${HF_DATASET_REPO}).`,
        });
        return;
      }

      const rawText = await fileRes.text();
      if (!fileRes.ok) {
        res.status(fileRes.status).json({
          ok: false,
          message: `Gagal mengunduh snapshot dari Hugging Face (${fileRes.status}).`,
          detail: rawText.slice(0, 200),
        });
        return;
      }

      let backupJson = null;
      try {
        backupJson = JSON.parse(rawText);
      } catch (parseErr) {
        res.status(502).json({
          ok: false,
          message: "Isi snapshot dari Hugging Face bukan format JSON backup yang valid.",
        });
        return;
      }

      res.status(200).json({
        ok: true,
        datasetRepo: HF_DATASET_REPO,
        path: requestedPath,
        backup: backupJson,
      });
    } catch (hfErr) {
      res.status(502).json({
        ok: false,
        message:
          "Gagal mengunduh snapshot dari Hugging Face Hub: " + (hfErr?.message || "Network error"),
      });
    }
    return;
  }

  if (action !== "upload") {
    res.status(400).json({ ok: false, message: "Aksi HF Backup tidak dikenal." });
    return;
  }

  const backupObj = payload.backup;
  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const snapshotPath = `backups/snapshots/cbt-backup-${stamp}.json`;
    const jsonB64 = Buffer.from(JSON.stringify(backupObj, null, 2), "utf8").toString("base64");
    const ndjson = [
      JSON.stringify({ key: "header", value: { summary: `CBT Backup Snapshot (${stamp})` } }),
      JSON.stringify({
        key: "file",
        value: { content: jsonB64, path: "backups/cbt-backup-latest.json", encoding: "base64" },
      }),
      JSON.stringify({
        key: "file",
        value: { content: jsonB64, path: snapshotPath, encoding: "base64" },
      }),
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
      res.status(hfRes.status).json({
        ok: false,
        message: `Gagal mengunggah ke Hugging Face Dataset (${hfRes.status}). Pastikan dataset privat ${HF_DATASET_REPO} sudah dibuat & token CBT-SMPN2-PACET-STORAGE punya izin Write.`,
        detail: hfText.slice(0, 200),
      });
      return;
    }

    let hfData = {};
    try {
      hfData = JSON.parse(hfText || "{}");
    } catch (e) {}

    res.status(200).json({
      ok: true,
      datasetRepo: HF_DATASET_REPO,
      path: snapshotPath,
      latestPath: "backups/cbt-backup-latest.json",
      savedAt: new Date().toISOString(),
      commitUrl:
        hfData.commitUrl || `https://huggingface.co/datasets/${HF_DATASET_REPO}/tree/main/backups`,
    });
  } catch (hfErr) {
    res.status(502).json({
      ok: false,
      message: "Gagal menghubungi Hugging Face Hub: " + (hfErr?.message || "Network error"),
    });
  }
}
