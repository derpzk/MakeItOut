import { assets } from "./assets.js";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { sqliteDatabase } from "./src/sqlite.js";
import { api } from "./src/api.js";
// Load local secrets only from the server-side environment.
const envFile = new URL("../.env", import.meta.url);
if (existsSync(envFile)) process.loadEnvFile(envFile.pathname);
mkdirSync(new URL("../data/", import.meta.url), { recursive: true });
const sqlite = new DatabaseSync(
  new URL("../data/makeitout.sqlite", import.meta.url).pathname,
);
const migrations = new URL("../drizzle/", import.meta.url);
for (const file of readdirSync(migrations).filter(f => f.endsWith(".sql")).sort()) {
  sqlite.exec(readFileSync(new URL(file, migrations), "utf8"));
}
const db = sqliteDatabase(sqlite);
// Forward API requests to the shared handler and serve only the listed assets.
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://localhost"),
      chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(chunk);
      if (chunks.reduce((s, c) => s + c.length, 0) > 100000) {
        res.writeHead(413);
        res.end();
        return;
      }
    }
    if (url.pathname.startsWith("/api/")) {
      const r = await api(
        new Request(url, {
          method: req.method,
          headers: req.headers as Record<string, string>,
          ...(["GET", "HEAD"].includes(req.method ?? "")
            ? {}
            : { body: Buffer.concat(chunks) }),
        }),
        db,
        { DISCORD_CLIENT_ID: process.env.DISCORD_CLIENT_ID,
          DISCORD_CLIENT_SECRET: process.env.DISCORD_CLIENT_SECRET,
          DISCORD_REDIRECT_URI: process.env.DISCORD_REDIRECT_URI },
      );
      const headers = Object.fromEntries(r.headers);
      const cookies = r.headers.getSetCookie();
      res.writeHead(r.status, { ...headers, ...(cookies.length ? { "set-cookie": cookies } : {}) });
      res.end(await r.text());
    } else {
      const asset = assets[url.pathname];
      if (!asset) {
        res.writeHead(404);
        res.end("Not found");
        return;
      }
      const [file, type] = asset;
      res.writeHead(200, {
        "Content-Type": type + "; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(readFileSync(new URL("../" + file, import.meta.url)));
    }
  } catch (e) {
    res.writeHead(500);
    res.end("Server error");
  }
});
server.listen(Number(process.env.PORT || 3000), "0.0.0.0", () =>
  console.log(
    "BerdSyndrome running on http://localhost:" + (process.env.PORT || 3000),
  ),
);
