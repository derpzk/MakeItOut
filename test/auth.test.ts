import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { api } from "../src/api.js";
import { sqliteDatabase } from "../src/sqlite.js";

test("Discord login, guest plan linking, cross-device ownership and logout", async t => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  for (const file of ["0000_init.sql", "0001_discord.sql"])
    sql.exec(readFileSync(new URL("../../drizzle/" + file, import.meta.url), "utf8"));
  const db = sqliteDatabase(sql);
  const config = {
    DISCORD_CLIENT_ID: "test-client",
    DISCORD_CLIENT_SECRET: "test-secret",
    DISCORD_REDIRECT_URI: "https://example.test/api/auth/discord/callback",
  };
  const guest = crypto.randomUUID();
  const request = (path: string, cookie = "", body?: object, account = "", method = body ? "POST" : "GET") =>
    api(new Request("https://example.test/api/" + path, {
      method,
      headers: { cookie, "x-guest-key": guest, "x-mio-action": "logout",
        ...(account ? {"x-mio-account": account} : {}) },
      body: body ? JSON.stringify(body) : undefined,
    }), db, config);

  const original = await (await request("events", "", {
    title: "Dinner", date: "2027-05-01", time: "18:00", hostName: "Guest",
  })).json() as {id:string};
  const endpoint = "events/" + original.id;
  const calls = t.mock.method(globalThis, "fetch", async (input: string, options: RequestInit) => {
    if (input === "https://discord.com/api/oauth2/token") {
      assert.equal((options.body as URLSearchParams).get("client_secret"), "test-secret");
      return Response.json({access_token: "temporary"});
    }
    assert.equal(input, "https://discord.com/api/v10/users/@me");
    assert.deepEqual(options.headers, {Authorization: "Bearer temporary"});
    return Response.json({ id: "1234", username: "alex", global_name: "Alex", avatar: "a".repeat(32) });
  });

  async function signIn() {
    const start = await request("auth/discord?event=" + original.id);
    const url = new URL(start.headers.get("location")!);
    assert.equal(url.origin, "https://discord.com");
    assert.equal(url.searchParams.get("scope"), "identify");
    const state = url.searchParams.get("state");
    const cookie = start.headers.getSetCookie()[0].split(";")[0];
    const path = "auth/discord/callback?code=mock&state=" + state;
    const before = calls.mock.callCount();
    assert.match((await request(path)).headers.get("location")!, /login=failed/);
    assert.equal(calls.mock.callCount(), before);
    const result = await request(path, cookie);
    assert.equal(result.headers.get("location"), "/?event=" + original.id);
    assert.equal(result.headers.getSetCookie().length, 2);
    const session = result.headers.getSetCookie()[1];
    assert.match(session, /HttpOnly; SameSite=Lax; Max-Age=\d+; Secure/);
    assert.match((await request(path, cookie)).headers.get("location")!, /login=failed/);
    assert.equal(calls.mock.callCount(), before + 2);
    return session.split(";")[0];
  }

  const first = await signIn();
  const get = async (path: string, cookie: string) => (await request(path, cookie)).json() as Promise<any>;
  const session = await get("auth/session", first);
  assert.equal(session.account.name, "Alex");
  assert.equal(session.ids.length, 0);
  assert.equal((await get(endpoint, first)).isOwner, false);
  assert.equal((await request("auth/link", first, {}, "1234")).status, 200);
  const second = await signIn();
  assert.deepEqual((await get("auth/session", second)).ids, [original.id]);
  const plan = await get(endpoint, second);
  assert.equal(plan.isOwner, true);
  assert.match(plan.members[0].avatar, /^https:\/\/cdn.discordapp.com\/avatars\/1234\//);
  assert.equal((await get(endpoint, "")).isOwner, false);
  assert.equal((await request(endpoint, "", undefined, "1234")).status, 409);
  assert.equal((await request("auth/logout", first, {})).status, 200);
  assert.equal((await get("auth/session", first)).account, null);
  assert.equal((await get(endpoint, second)).isOwner, true);
  const guestRSVP = await request(endpoint + "/rsvp", "", { name: "Guest", status: "Going", ride: "All good" }, "", "PUT");
  assert.equal(guestRSVP.status, 200);
  assert.equal((await request("auth/link", second, {}, "1234")).status, 409);
  assert.equal((await get(endpoint, second)).members.length, 2);
});
