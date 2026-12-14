// Zero-dependency static file server for local testing — no npm install needed.
// Usage: node build/serve.js [port]   (default port 80 -> http://localhost/)
// Any other port works too, e.g. `node build/serve.js 8080` for http://localhost:8080/.
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
// 80 is the default so the app opens at a bare http://localhost/ — Windows does not reserve
// low ports for administrators, so this needs no elevation.
const PORT = Number(process.argv[2]) || 80;
const DISPLAY_PORT = PORT === 80 ? "" : ":" + PORT;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".mp3": "audio/mpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

http.createServer((req, res) => {
  const urlPath = decodeURIComponent(req.url.split("?")[0]);
  let filePath = path.join(ROOT, urlPath === "/" ? "/index.html" : urlPath);

  if (!filePath.startsWith(ROOT)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      if (urlPath === "/data/offline-manifest.json") {
        res.writeHead(200, { "Content-Type": MIME[".json"] });
        res.end("{}");
        return;
      }
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("404 Not Found: " + urlPath);
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
    res.end(data);
  });
}).listen(PORT, () => {
  console.log(`Mushaf Hifz jalan di http://localhost${DISPLAY_PORT}`);
});
