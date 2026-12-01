import { hasPgDatabase, verifyTeacherAdminPg } from "./pg-backend.js";

const SUPABASE_ORIGIN = (
  process.env.SUPABASE_TARGET_URL || "https://ibmsfedjcathditbedpt.supabase.co"
)
  .trim()
  .replace(/\/+$/, "");
const SUPABASE_ANON_KEY = (
  process.env.SUPABASE_ANON_KEY || "sb_publishable_k_36nCyvisFcxpAN6okLHg_7076YXri"
).trim();
const HF_TOKEN = (process.env.HF_TOKEN || "").trim();
const HF_DATASET_REPO = (
  process.env.HF_DATASET_REPO || "Febrian1919/cbt-smpn2-pacet-storage"
)
  .trim()
  .replace(/^\/+|\/+$/g, "");
const HF_HUB_ORIGIN = (process.env.HF_HUB_ORIGIN || "https://huggingface.co")
  .trim()
  .replace(/\/+$/, "");

function setCors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "apikey, authorization, content-type");
  res.setHeader("Cache-Control", "no-store");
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
  setCors(res);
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

  const identifier = String(payload?.identifier || "").trim();
  const pin = String(payload?.pin || "").trim();
  const backupObj = payload?.backup;
  if (!identifier || !pin || !backupObj || typeof backupObj !== "object") {
    res.status(400).json({ ok: false, message: "Kredensial Admin atau data backup belum lengkap." });
    return;
  }

  const apiKeyToUse = String(req.headers["apikey"] || SUPABASE_ANON_KEY || "").trim();
  try {
    let isVerifiedAdmin = false;
    if (hasPgDatabase()) {
      const pgAuth = await verifyTeacherAdminPg(identifier, pin);
      isVerifiedAdmin = Boolean(pgAuth && pgAuth.ok);
    } else {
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
        res.status(403).json({ ok: false, message: "Verifikasi Admin ke database gagal." });
        return;
      }
      const authJson = await authRes.json();
      const role = String(
        authJson?.teacher?.role || authJson?.teacher?.id || authJson?.role || ""
      ).toLowerCase();
      isVerifiedAdmin = Boolean((authJson?.success || authJson?.ok) && role === "admin");
    }
    if (!isVerifiedAdmin) {
      res.status(403).json({
        ok: false,
        message: "Hanya Super Admin terverifikasi yang dapat mengarsipkan backup ke Hugging Face Dataset.",
      });
      return;
    }
  } catch (authErr) {
    res.status(502).json({
      ok: false,
      message: "Gagal memverifikasi Admin: " + (authErr?.message || "Network error"),
    });
    return;
  }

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
      commitUrl: hfData.commitUrl || `https://huggingface.co/datasets/${HF_DATASET_REPO}/tree/main/backups`,
    });
  } catch (hfErr) {
    res.status(502).json({
      ok: false,
      message: "Gagal menghubungi Hugging Face Hub: " + (hfErr?.message || "Network error"),
    });
  }
}
