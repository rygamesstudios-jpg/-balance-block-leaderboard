/**
 * Dünya rekor listesi — oyuncuların en iyi skorları.
 * GET  /api/leaderboard
 * POST /api/leaderboard  { playerId, name, score, height }
 * GET  /health
 * GET  /privacy
 *
 * Ortam:
 *   PORT              — dinleme portu (Render/Railway/Fly otomatik verir)
 *   LEADERBOARD_PORT  — yerel geliştirme (varsayılan 8787)
 *   DATA_DIR          — veri klasörü (kalıcı disk yolu; yoksa bu dosyanın yanı)
 *   CORS_ORIGIN       — örn. * veya https://senin-siten.com (varsayılan *)
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : __dirname;
const FILE = path.join(DATA_DIR, "leaderboard-data.json");
const PORT = Number(process.env.PORT || process.env.LEADERBOARD_PORT || 8787);
const HOST = process.env.HOST || "0.0.0.0";
const CORS_ORIGIN = process.env.CORS_ORIGIN || "*";
const MAX_KEEP = 200;
const MAX_SHOW = 25;
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_POST = 30;

/** @type {Map<string, { n: number, t: number }>} */
const rate = new Map();

function ensureDataDir() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  } catch {
    /* ignore */
  }
}

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, "utf8"));
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

function save(list) {
  ensureDataDir();
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2));
  fs.renameSync(tmp, FILE);
}

function cleanName(name) {
  return (
    String(name || "")
      .replace(/[<>&]/g, "")
      .trim()
      .slice(0, 20) || "Oyuncu"
  );
}

function cleanId(id) {
  const s = String(id || "").trim();
  if (!/^[a-zA-Z0-9_-]{8,80}$/.test(s)) return "";
  return s;
}

function ranked(list) {
  return [...list].sort(
    (a, b) => b.score - a.score || b.height - a.height || a.at - b.at,
  );
}

function clientIp(req) {
  const xf = req.headers["x-forwarded-for"];
  if (typeof xf === "string" && xf.length) return xf.split(",")[0].trim();
  return req.socket.remoteAddress || "unknown";
}

function allowPost(ip) {
  const now = Date.now();
  const cur = rate.get(ip);
  if (!cur || now - cur.t > RATE_WINDOW_MS) {
    rate.set(ip, { n: 1, t: now });
    return true;
  }
  if (cur.n >= RATE_MAX_POST) return false;
  cur.n += 1;
  return true;
}

function send(res, code, body) {
  const json = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(code, {
    "Content-Type":
      typeof body === "string"
        ? "text/plain; charset=utf-8"
        : "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": CORS_ORIGIN,
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Cache-Control": "no-store",
  });
  res.end(json);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > 4096) {
        reject(new Error("too big"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

ensureDataDir();
if (!fs.existsSync(FILE)) save([]);

const server = http.createServer(async (req, res) => {
  const url = req.url?.split("?")[0] || "";

  if (req.method === "OPTIONS") {
    send(res, 204, {});
    return;
  }

  if (url === "/health" || url === "/") {
    send(res, 200, { ok: true, service: "balance-block-leaderboard" });
    return;
  }

  if (url === "/privacy" || url === "/privacy.html") {
    try {
      const html = fs.readFileSync(path.join(__dirname, "privacy.html"), "utf8");
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "public, max-age=300",
      });
      res.end(html);
    } catch {
      send(res, 404, { error: "privacy missing" });
    }
    return;
  }

  if (url !== "/api/leaderboard") {
    send(res, 404, { error: "not found" });
    return;
  }

  if (req.method === "GET") {
    const list = ranked(load())
      .slice(0, MAX_SHOW)
      .map((e, i) => ({
        rank: i + 1,
        playerId: e.playerId,
        name: e.name,
        score: e.score,
        height: e.height,
        at: e.at,
      }));
    send(res, 200, { list });
    return;
  }

  if (req.method === "POST") {
    if (!allowPost(clientIp(req))) {
      send(res, 429, { error: "rate" });
      return;
    }
    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      const playerId = cleanId(body.playerId);
      const score = Math.max(
        0,
        Math.min(10_000_000, Math.floor(Number(body.score) || 0)),
      );
      const height = Math.max(
        0,
        Math.min(999, Math.round((Number(body.height) || 0) * 10) / 10),
      );
      if (!playerId || score <= 0) {
        send(res, 400, { error: "invalid" });
        return;
      }
      const name = cleanName(body.name);
      const list = load();
      const i = list.findIndex((e) => e.playerId === playerId);
      const next = { playerId, name, score, height, at: Date.now() };
      if (i < 0) list.push(next);
      else {
        const prev = list[i];
        list[i] = {
          playerId,
          name,
          score: Math.max(prev.score, score),
          height:
            score > prev.score
              ? height
              : score === prev.score
                ? Math.max(prev.height, height)
                : prev.height,
          at: Date.now(),
        };
      }
      save(ranked(list).slice(0, MAX_KEEP));
      send(res, 200, { ok: true });
    } catch {
      send(res, 400, { error: "bad request" });
    }
    return;
  }

  send(res, 405, { error: "method" });
});

server.listen(PORT, HOST, () => {
  console.log(`leaderboard http://${HOST}:${PORT}/api/leaderboard`);
  console.log(`health      http://${HOST}:${PORT}/health`);
  console.log(`data       ${FILE}`);
});
