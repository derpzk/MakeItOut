import { auth, session, type DiscordConfig } from "./auth.js";
import {
  statuses,
  rides,
  type Plan,
  type PlanDetails,
  type RSVP,
} from "./types.js";

interface Statement {
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}

// Only the operations used by the API are required from a database.
export interface Database {
  prepare(sql: string): { bind(...args: string[]): Statement };
  batch(statements: Statement[]): Promise<unknown>;
}
interface EventRow {
  id: string;
  owner: string;
  body: string;
  created: string;
}
interface ResponseRow {
  avatar: string | null;
  username: string | null;
  guest_key: string;
  body: string;
}
type Input = Record<string, unknown>;
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
const trim = (v: unknown, n: number) =>
  typeof v === "string" ? v.trim().slice(0, n) : "";
const validKey = (k: unknown): k is string =>
  typeof k === "string" && /^[a-f0-9-]{36}$/.test(k);
// Validate the calendar fields and limit the size of stored text.
function cleanEvent(x: Input, username?: string): PlanDetails {
  const title = trim(x.title, 80),
    date = trim(x.date, 10),
    time = trim(x.time, 5);
  if (!title) throw Error("Give your plan a name.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)))
    throw Error("Choose a valid date.");
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw Error("Choose a time.");
  const location = trim(x.location, 160);
  return {
    title,
    date,
    time,
    flex: !!x.flex,
    location,
    description: trim(x.description, 1000),
    cost: trim(x.cost, 80),
    hostName: username || trim(x.hostName, 40) || "Host",
  };
}
// Only drivers offer seats and only flexible plans accept alternative times.
function cleanResponse(x: Input, flex: boolean, username?: string): Omit<RSVP, "id" | "driverId"> {
  let name = username || trim(x.name, 40),
    status = x.status,
    ride = x.ride;
  if (!name) throw Error("Enter your name.");
  if (
    !statuses.some((choice) => choice === status) ||
    !rides.some((choice) => choice === ride)
  )
    throw Error("Select a valid status.");
  let seats =
    ride === "Driving"
      ? Math.min(8, Math.max(1, parseInt(String(x.seats)) || 1))
      : 0;
  return {
    name,
    status: status as RSVP["status"],
    message: trim(x.message, 100),
    ride: ride as RSVP["ride"],
    seats,
    available: trim(x.available, 80),
    alternative: flex ? trim(x.alternative, 100) : "",
  };
}
// Build a viewer-specific plan without exposing private guest keys.
async function readEvent(
  db: Database,
  id: string,
  key: string,
): Promise<Plan | null> {
  const row = await db
    .prepare("SELECT * FROM events WHERE id=?")
    .bind(id)
    .first<EventRow>();
  if (!row) return null;
  const rows = (
    await db
      .prepare(`SELECT r.guest_key, r.body, a.avatar, COALESCE(n.nickname, a.name) AS username FROM responses r
        LEFT JOIN discord_accounts a ON r.guest_key = 'discord:' || a.id
        LEFT JOIN discord_nicknames n ON n.account_id = a.id
        WHERE r.event_id=?`)
      .bind(id)
      .all<ResponseRow>()
  ).results;
  const members = rows.map((r) => {
    // Old custom responses contain a note but no explicit attendance choice.
    // Preserve the note without treating it as a commitment to attend.
    const { custom, ...p } = JSON.parse(r.body);
    const status = p.status === "Lazy bum" ? "Unavailable"
      : p.status === "Maybe" || p.status === "Custom" ? "Don't know yet"
      : p.status;
    return {
      ...p,
      name: r.username || p.name,
      // Older plans used All good for people who didn't need a ride.
      ride: p.ride === "All good" ? "Got a ride" : p.ride,
      status,
      message: p.message ?? (p.status === "Custom" ? custom || "" : ""),
      avatar: r.avatar || undefined,
      isHost: r.guest_key === row.owner,
      isMe: r.guest_key === key,
    };
  });
  const details: PlanDetails = JSON.parse(row.body);
  return {
    id: row.id,
    ...details,
    hostName: members.find(m => m.isHost)?.name || details.hostName,
    created: row.created,
    isOwner: row.owner === key,
    members,
  };
}
// A driver leaving the plan or changing their ride releases only their own passengers.
function releasePassengers(db: Database, eventId: string, driverId: string) {
  return db.prepare(`
    UPDATE responses
    SET body = json_set(body, '$.ride', 'Looking for a ride', '$.driverId', '')
    WHERE event_id = ? AND json_extract(body, '$.driverId') = ?
  `).bind(eventId, driverId);
}

export async function api(req: Request, db: Database, config: DiscordConfig = {}): Promise<Response> {
  const url = new URL(req.url),
    method = req.method,
    parts = url.pathname.split("/").filter(Boolean);
  try {
    if (url.pathname.startsWith("/api/auth/")) return await auth(req, db, config);
    const account = await session(req, db);
    const guest = req.headers.get("x-guest-key");
    const expected = req.headers.get("x-mio-account");
    if (expected !== null && expected !== (account?.id || "guest"))
      return json({error: "Your sign-in changed. Reload the page."}, 409);
    const key = account ? "discord:" + account.id : validKey(guest) ? guest : null;
    if (!key) return json({ error: "Missing guest identity." }, 400);
    if (parts.length === 2 && parts[1] === "events" && method === "POST") {
      const body = cleanEvent(await req.json(), account?.nickname || account?.name),
        id = crypto.randomUUID(),
        created = new Date().toISOString();
      await db
        .prepare("INSERT INTO events VALUES (?,?,?,?)")
        .bind(id, key, JSON.stringify(body), created)
        .run();
      const host: RSVP = {
        id: crypto.randomUUID(),
        name: body.hostName,
        status: "Going",
        message: "",
        ride: "Got a ride",
        seats: 0,
        available: "",
        alternative: "",
        driverId: "",
      };
      await db
        .prepare("INSERT INTO responses VALUES (?,?,?)")
        .bind(id, key, JSON.stringify(host))
        .run();
      return json(await readEvent(db, id, key), 201);
    }
    if (parts[1] !== "events" || !validKey(parts[2]))
      return json({ error: "Not found." }, 404);
    const id = parts[2],
      evt = await readEvent(db, id, key);
    if (!evt) return json({ error: "Plan not found." }, 404);
    if (parts.length === 3 && method === "GET") return json(evt);
    if (parts.length === 3 && method === "PUT") {
      if (!evt.isOwner)
        return json({ error: "Only the host can edit this plan." }, 403);
      const body = cleanEvent(await req.json(), account?.nickname || account?.name);
      await db
        .prepare("UPDATE events SET body=? WHERE id=?")
        .bind(JSON.stringify(body), id)
        .run();
      return json(await readEvent(db, id, key));
    }
    if (parts.length === 3 && method === "DELETE") {
      if (!evt.isOwner)
        return json({ error: "Only the host can delete this plan." }, 403);
      await db.batch([
        db.prepare("DELETE FROM responses WHERE event_id=?").bind(id),
        db.prepare("DELETE FROM events WHERE id=?").bind(id),
      ]);
      return json({ ok: true });
    }
    if (parts.length === 5 && parts[3] === "members" && method === "DELETE") {
      if (!evt.isOwner) return json({ error: "Only the host can remove attendees." }, 403);
      const member = evt.members.find(m => m.id === parts[4]);
      if (!member) return json({ error: "Attendee not found." }, 404);
      if (member.isHost) return json({ error: "The host cannot be removed." }, 403);

      // Match the public member ID within this event, never a guest key supplied by a client.
      const remove = db.prepare(`
        DELETE FROM responses
        WHERE event_id = ? AND guest_key <> ? AND json_extract(body, '$.id') = ?
      `).bind(id, key, member.id);
      await db.batch([remove, releasePassengers(db, id, member.id)]);
      return json(await readEvent(db, id, key));
    }
    if (parts[3] === "rsvp" && method === "PUT") {
      const input: Input = await req.json();
      const response = cleanResponse(input, evt.flex, account?.nickname || account?.name),
        old = evt.members.find((m) => m.isMe);
      // A stale autosave must not recreate an RSVP the host just removed.
      if (input.memberId && input.memberId !== old?.id)
        return json({ error: "Your response was removed. Reload to respond again." }, 409);
      // A passenger with an older page may autosave "Got a ride" after
      // their driver stopped driving. Keep the released status in that case.
      if (input.rideChanged !== "true" && response.ride === "Got a ride" && old?.ride === "Looking for a ride")
        response.ride = old.ride;
      const value: RSVP = {
        ...response,
        id: old?.id || crypto.randomUUID(),
        driverId: response.ride === "Got a ride" ? old?.driverId || "" : "",
      };
      const save = db
        .prepare(
          "INSERT INTO responses VALUES (?,?,?) ON CONFLICT(event_id,guest_key) DO UPDATE SET body=excluded.body",
        )
        .bind(id, key, JSON.stringify(value));

      if (old?.ride === "Driving" && value.ride !== "Driving") {
        await db.batch([save, releasePassengers(db, id, old.id)]);
      } else {
        await save.run();
      }
      return json(await readEvent(db, id, key));
    }
    // A host, driver or passenger can assign a seat. Reassignments exclude the passenger’s current seat.
    if (parts[3] === "ride" && method === "PUT") {
      const { passengerId, driverId } = await req.json(),
        driver = evt.members.find((m) => m.id === driverId),
        passenger = evt.members.find((m) => m.id === passengerId),
        me = evt.members.find((m) => m.isMe);
      if (
        !passenger ||
        !driver ||
        driver.ride !== "Driving" ||
        passenger.id === driver.id ||
        (!evt.isOwner && me?.id !== driver.id && me?.id !== passenger.id)
      )
        return json({ error: "You cannot assign that ride." }, 403);
      if (!["Looking for a ride", "Got a ride"].includes(passenger.ride))
        return json({ error: "Passenger is not looking for a ride." }, 400);
      if (
        evt.members.filter(
          (m) => m.driverId === driverId && m.id !== passengerId,
        ).length >= driver.seats
      )
        return json({ error: "That car is full." }, 409);
      const rows = (
        await db
          .prepare("SELECT guest_key,body FROM responses WHERE event_id=?")
          .bind(id)
          .all<ResponseRow>()
      ).results;
      const row = rows.find((r) => JSON.parse(r.body).id === passengerId);
      if (!row) return json({ error: "Passenger not found." }, 404);
      // Recheck the driver when writing. A request started before a driver
      // stopped driving must not put a passenger back in the cancelled ride.
      await db.prepare(`
        UPDATE responses
        SET body = json_set(body, '$.driverId', ?, '$.ride', 'Got a ride')
        WHERE event_id = ? AND guest_key = ? AND EXISTS (
          SELECT 1 FROM responses AS driver
          WHERE driver.event_id = ? AND json_extract(driver.body, '$.id') = ?
            AND json_extract(driver.body, '$.ride') = 'Driving'
        )
      `).bind(driverId, id, row.guest_key, id, driverId).run();
      const updated = await readEvent(db, id, key);
      if (updated?.members.find(m => m.id === passengerId)?.driverId !== driverId)
        return json({ error: "That ride is no longer available." }, 409);
      return json(updated);
    }
    return json({ error: "Not found." }, 404);
  } catch (e) {
    return json(
      { error: (e instanceof Error && e.message) || "Something went wrong." },
      400,
    );
  }
}
