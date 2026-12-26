import { assets as files } from "./assets.js";
import { readFileSync, writeFileSync, mkdirSync, cpSync } from "node:fs";
mkdirSync("dist/server", { recursive: true });
// Embed browser assets in the Worker and ship the shared API alongside it.
const assets: Record<string, { body: string; type: string }> = {};
for (const [path, [file, type]] of Object.entries(files))
  assets[path] = { body: readFileSync(file, "utf8"), type };
for (const file of ["api.js", "types.js", "auth.js"])
  cpSync("dist/src/" + file, "dist/server/" + file);
writeFileSync(
  "dist/server/index.js",
  'import { api } from "./api.js";' +
    "\nconst assets=" +
    JSON.stringify(assets) +
    ';\nexport default {async fetch(req,env){let p=new URL(req.url).pathname;if(p.startsWith("/api/"))return api(req,env.DB,env);let a=assets[p];return a?new Response(a.body,{headers:{"Content-Type":a.type+"; charset=utf-8"}}):new Response("Not found",{status:404})}};',
);
cpSync("drizzle", "dist/drizzle", { recursive: true });
cpSync(".openai/hosting.json", "dist/hosting.json");
