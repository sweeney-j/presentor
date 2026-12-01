import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadDeckFromDirectory } from "../dist/manifest/load-deck.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(currentDir, "..");
const distRoot = path.join(repoRoot, "dist");
const demoRoot = path.join(currentDir, "demo");
const port = Number(process.env.PRESENTOR_DEMO_PORT ?? "45199");

const MIME_BY_EXT = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

function getMime(filePath) {
  return MIME_BY_EXT[path.extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

async function loadDemoDecks() {
  const [skills, tracer] = await Promise.all([
    loadDeckFromDirectory(path.join(repoRoot, "examples", "skills-lead-the-way")),
    loadDeckFromDirectory(path.join(repoRoot, "tests", "fixtures", "tracer-deck")),
  ]);
  return { skills, tracer };
}

function resolveContainedPath(baseDir, requestSubPath) {
  const safeSubPath = decodeURIComponent(requestSubPath).replace(/^\/+/, "");
  const resolved = path.resolve(baseDir, safeSubPath);
  if (resolved !== baseDir && !resolved.startsWith(`${baseDir}${path.sep}`)) {
    return null;
  }
  return resolved;
}

const decks = await loadDemoDecks();

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
  const pathname = url.pathname;

  if (pathname === "/health") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (pathname === "/api/decks") {
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(decks));
    return;
  }

  if (pathname === "/" || pathname === "/index.html") {
    try {
      const html = await fs.readFile(path.join(demoRoot, "index.html"), "utf8");
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(html);
    } catch (err) {
      res.writeHead(500);
      res.end(String(err));
    }
    return;
  }

  if (pathname === "/app.js") {
    try {
      const js = await fs.readFile(path.join(demoRoot, "app.js"), "utf8");
      res.writeHead(200, {
        "Content-Type": "application/javascript; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(js);
    } catch (err) {
      res.writeHead(500);
      res.end(String(err));
    }
    return;
  }

  if (pathname.startsWith("/dist/")) {
    const filePath = resolveContainedPath(distRoot, pathname.slice("/dist/".length));
    if (!filePath) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }
    try {
      const data = await fs.readFile(filePath);
      res.writeHead(200, {
        "Content-Type": getMime(filePath),
        "Cache-Control": "no-store",
      });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end("Not Found");
    }
    return;
  }

  res.writeHead(404);
  res.end("Not Found");
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Presentor live nested demo listening on http://127.0.0.1:${port}/`);
});

function shutdown() {
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 250).unref();
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
