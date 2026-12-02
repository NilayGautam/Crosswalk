// Serves the built offline page on one port, as the command's page server will,
// so a test or a person can open it. It answers no API address.
import { readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../out-offline");
const port = Number(process.env.OFFLINE_PORT ?? 8877);
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".txt": "text/plain",
  ".json": "application/json",
  ".woff2": "font/woff2",
};

/** The bytes and type of the page for an address, or null when the folder holds none. */
function read(address) {
  let path;
  try {
    path = normalize(decodeURIComponent(new URL(address, "http://x").pathname));
  } catch {
    return null;
  }
  let file = join(root, path);
  if (file !== root && !file.startsWith(`${root}${sep}`)) {
    return null;
  }
  try {
    if (statSync(file).isDirectory()) {
      file = join(file, "index.html");
    }
    return { body: readFileSync(file), type: TYPES[extname(file)] ?? "application/octet-stream" };
  } catch {
    return null;
  }
}

createServer((request, response) => {
  const found = read(request.url ?? "/");
  if (found !== null) {
    response.writeHead(200, { "content-type": found.type });
    response.end(found.body);
    return;
  }
  const missing = read("/404.html");
  response.writeHead(404, { "content-type": "text/html; charset=utf-8" });
  response.end(missing?.body ?? "Not found.");
}).listen(port, "127.0.0.1", () => console.log(`http://127.0.0.1:${port}`));
