import type { Database } from "./api.js";
import type { Account } from "./types.js";

export interface DiscordConfig {
  DISCORD_CLIENT_ID?: string;
  DISCORD_CLIENT_SECRET?: string;
  DISCORD_REDIRECT_URI?: string;
}

const sessionCookie = "mio_session";
const stateCookie = "mio_discord_state";
const sessionSeconds = 30 * 86400;
const stateSeconds = 600;
const now = () => Math.floor(Date.now() / 1000);

function cookie(req: Request, name: string) {
  const entry = req.headers.get("cookie")?.split(";").find(s => s.trim().startsWith(name + "="));
  return entry?.trim().slice(name.length + 1) ?? "";
}

function setCookie(name: string, value: string, seconds: number, secure: boolean) {
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${secure ? "; Secure" : ""}`;
}

function redirect(location: string, cookies: string[] = []) {
  const headers = new Headers({ Location: location, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  for (const value of cookies) headers.append("Set-Cookie", value);
  return new Response(null, { status: 303, headers });
}

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

// Only the opaque session cookie can establish a Discord identity. Browser
// guest keys use a different namespace and cannot impersonate Discord users.
export async function session(req: Request, db: Database): Promise<Account | null> {
  const token = cookie(req, sessionCookie);
  if (!token) return null;
  return db.prepare(`
    SELECT a.id, a.name, a.avatar FROM discord_sessions s
    JOIN discord_accounts a ON a.id = s.account_id
    WHERE s.token = ? AND s.expires > ?
  `).bind(token, String(now())).first<Account>();
}

export async function auth(req: Request, db: Database, config: DiscordConfig): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  const clientId = config.DISCORD_CLIENT_ID;
  const secret = config.DISCORD_CLIENT_SECRET;
  const callback = config.DISCORD_REDIRECT_URI;
  const configured = Boolean(clientId && secret && callback);
  const secure = callback?.startsWith("https:") ?? false;

  if (path === "/api/auth/session" && req.method === "GET") {
    const account = await session(req, db);
    const ids = account ? (await db.prepare(
      "SELECT event_id FROM responses WHERE guest_key = ?"
    ).bind("discord:" + account.id).all<{event_id: string}>()).results.map(r => r.event_id) : [];
    return json({ account, configured, ids });
  }

  if (path === "/api/auth/logout" && req.method === "POST") {
    if (req.headers.get("x-mio-action") !== "logout") return json({error: "Invalid request."}, 403);
    await db.prepare("DELETE FROM discord_sessions WHERE token = ?").bind(cookie(req, sessionCookie)).run();
    return jsonLogout(secure);
  }

  if (path === "/api/auth/link" && req.method === "POST") {
    const account = await session(req, db);
    const guest = req.headers.get("x-guest-key");
    if (!account || !guest || !/^[a-f0-9-]{36}$/.test(guest))
      return json({error: "Sign in to link guest plans."}, 403);
    if (req.headers.get("x-mio-account") !== account.id)
      return json({error: "Your sign-in changed. Reload the page."}, 409);
    const identity = "discord:" + account.id;
    // Both entries could have independent RSVPs for the same plan. Never
    // overwrite one of them. The unique constraint also protects concurrent links.
    const conflict = await db.prepare(`
      SELECT 1 FROM responses a JOIN responses b ON a.event_id = b.event_id
      WHERE a.guest_key = ? AND b.guest_key = ? LIMIT 1
    `).bind(guest, identity).first();
    if (conflict) return json({error: "Both identities have responded to the same plan. No plans were moved."}, 409);
    await db.batch([
      db.prepare("UPDATE events SET owner = ? WHERE owner = ?").bind(identity, guest),
      db.prepare("UPDATE responses SET guest_key = ? WHERE guest_key = ?").bind(identity, guest),
    ]);
    return json({ok: true});
  }

  if (!configured || !clientId || !secret || !callback) return json({error: "Discord login is not configured."}, 503);
  if (req.method !== "GET") return json({error: "Method not allowed."}, 405);

  if (path === "/api/auth/discord") {
    const event = url.searchParams.get("event");
    const destination = event && /^[a-f0-9-]{36}$/.test(event) ? "/?event=" + event : "/";
    const state = crypto.randomUUID();
    await db.batch([
      db.prepare("DELETE FROM discord_logins WHERE expires <= ?").bind(String(now())),
      db.prepare("INSERT INTO discord_logins VALUES (?, ?, ?)").bind(state, destination, String(now() + stateSeconds)),
    ]);
    const authorize = new URL("https://discord.com/oauth2/authorize");
    authorize.search = new URLSearchParams({
      client_id: clientId, response_type: "code", redirect_uri: callback, scope: "identify", state,
    }).toString();
    return redirect(authorize.href, [setCookie(stateCookie, state, stateSeconds, secure)]);
  }

  if (path !== "/api/auth/discord/callback") return json({error: "Not found."}, 404);
  const state = url.searchParams.get("state");
  const clear = setCookie(stateCookie, "", 0, secure);
  const fail = (destination = "/") => redirect(destination + (destination.includes("?") ? "&" : "?") + "login=failed", [clear]);
  if (!state || state !== cookie(req, stateCookie)) return fail();

  // Consume the one-time state before exchanging the code. A replay or a
  // callback from a different browser cannot create another session.
  const attempt = await db.prepare(
    "DELETE FROM discord_logins WHERE state = ? AND expires > ? RETURNING destination"
  ).bind(state, String(now())).first<{destination: string}>();
  if (!attempt) return fail();
  const code = url.searchParams.get("code");
  const issuer = url.searchParams.get("iss");
  if (!code || (issuer && issuer !== "https://discord.com")) return fail(attempt.destination);

  try {
    const exchange = await fetch("https://discord.com/api/oauth2/token", {
      method: "POST",
      body: new URLSearchParams({
        client_id: clientId, client_secret: secret, grant_type: "authorization_code",
        code, redirect_uri: callback,
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!exchange.ok) return fail(attempt.destination);
    const token = await exchange.json() as {access_token: string};
    const profile = await fetch("https://discord.com/api/v10/users/@me", {
      headers: {Authorization: "Bearer " + token.access_token},
      signal: AbortSignal.timeout(10000),
    });
    if (!profile.ok) return fail(attempt.destination);
    const user = await profile.json() as {id: string; global_name?: string; username: string; avatar?: string};
    if (!/^\d{1,20}$/.test(user.id) || !user.username) return fail(attempt.destination);
    const name = (user.global_name || user.username).slice(0, 40);
    const avatar = user.avatar && /^(a_)?[a-f0-9]{32}$/.test(user.avatar)
      ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=128` : "";
    // Discord tokens are used only to read the profile. Store a fresh local
    // session instead, so neither the OAuth token nor the secret reaches JS.
    const sessionId = crypto.randomUUID();
    await db.batch([
      db.prepare("INSERT INTO discord_accounts VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, avatar=excluded.avatar").bind(user.id, name, avatar),
      db.prepare("DELETE FROM discord_sessions WHERE expires <= ? OR token = ?").bind(String(now()), cookie(req, sessionCookie)),
      db.prepare("INSERT INTO discord_sessions VALUES (?, ?, ?)").bind(sessionId, user.id, String(now() + sessionSeconds)),
    ]);
    return redirect(attempt.destination, [clear, setCookie(sessionCookie, sessionId, sessionSeconds, secure)]);
  } catch {
    return fail(attempt.destination);
  }
}

function jsonLogout(secure: boolean) {
  return Response.json({ok: true}, { headers: {
    "Cache-Control": "no-store",
    "Set-Cookie": setCookie(sessionCookie, "", 0, secure),
  }});
}
