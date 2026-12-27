import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { sqliteDatabase } from "../src/sqlite.js";
import type { Plan } from "../src/types.js";
import { api } from "../src/api.js";
test("A host creates a plan, guests RSVP, rides are assigned, and host alone can edit or delete", async () => {
  const sql = new DatabaseSync(":memory:");
  sql.exec(
    readFileSync(
      new URL("../../drizzle/0000_init.sql", import.meta.url),
      "utf8",
    ),
  );
  sql.exec(readFileSync(new URL("../../drizzle/0001_discord.sql", import.meta.url), "utf8"));
  sql.exec(readFileSync(new URL("../../drizzle/0002_nicknames.sql", import.meta.url), "utf8"));
  const db = sqliteDatabase(sql);
  const host = crypto.randomUUID(),
    guest = crypto.randomUUID(),
    stranger = crypto.randomUUID();
  const request = async (
    key: string,
    path = "",
    method = "GET",
    body?: object,
  ): Promise<[number, Plan]> => {
    let r = await api(
      new Request("http://localhost/api/events" + path, {
        method,
        headers: { "x-guest-key": key, "Content-Type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
      db,
    );
    return [r.status, (await r.json()) as Plan];
  };
  const plan = {
    title: "New Year’s tacos",
    date: "2027-01-02",
    time: "18:00",
    flex: true,
    location: "Taco spot",
    hostName: "Alex",
    cost: "$15",
    description: "Bring friends",
  };
  let [status, event] = await request(host, "", "POST", plan);
  assert.equal(status, 201);
  assert.equal(event.title, plan.title);
  assert.equal(event.members.length, 1);
  assert.equal(event.members[0].isHost, true);
  assert.equal(event.members[0].ride, "Got a ride");
  sql.prepare("UPDATE responses SET body=json_set(body, '$.ride', 'All good') WHERE event_id=?")
    .run(event.id);
  let path = "/" + event.id;
  let [, view] = await request(guest, path);
  assert.equal(view.isOwner, false);
  assert.equal(view.members[0].ride, "Got a ride");
  assert.equal(view.members[0].isMe, false);
  assert.equal("guest_key" in view.members[0], false);
  assert.equal((await request(guest, path, "PUT", plan))[0], 403);
  assert.equal((await request(guest, path, "DELETE"))[0], 403);
  let [result, updated] = await request(guest, path + "/rsvp", "PUT", {
    name: "Sam",
    status: "Don't know yet",
    ride: "Looking for a ride",
    alternative: "Sunday afternoon",
    message: "  Coming after work  ",
  });
  assert.equal(result, 200);
  assert.equal(updated.members.length, 2);
  assert.equal(
    updated.members.find((m) => m.isMe)!.alternative,
    "Sunday afternoon",
  );
  let [, driverEdit] = await request(host, path + "/rsvp", "PUT", {
    name: "Alex",
    status: "Going",
    ride: "Driving",
    seats: 1,
  });
  const driver = driverEdit.members.find((m) => m.isHost)!,
    passenger = driverEdit.members.find((m) => !m.isHost)!;
  assert.equal(
    (
      await request(stranger, path + "/ride", "PUT", {
        driverId: driver.id,
        passengerId: passenger.id,
      })
    )[0],
    403,
  );
  let [assigned, riding] = await request(host, path + "/ride", "PUT", {
    driverId: driver.id,
    passengerId: passenger.id,
  });
  assert.equal(assigned, 200);
  assert.equal(
    riding.members.find((m) => m.id === passenger.id)!.driverId,
    driver.id,
  );
  // A second driver and passenger must keep their ride when Alex stops driving.
  const otherGuest = crypto.randomUUID();
  const extra = crypto.randomUUID();
  const respond = (key: string, name: string, ride: string, seats = 0) =>
    request(key, path + "/rsvp", "PUT", { name, status: "Going", ride, seats });
  const [, otherDriver] = await respond(stranger, "Jo", "Driving", 1);
  const jo = otherDriver.members.find(m => m.isMe)!;
  const [, otherPassenger] = await respond(otherGuest, "Lee", "Looking for a ride");
  const lee = otherPassenger.members.find(m => m.isMe)!;
  assert.equal((await request(stranger, path + "/ride", "PUT", {
    driverId: jo.id, passengerId: lee.id,
  }))[0], 200);

  const [, expanded] = await respond(host, "Alex", "Driving", 2);
  assert.equal(expanded.members.find(m => m.id === passenger.id)!.driverId, driver.id);
  const [, extraPassenger] = await respond(extra, "Pat", "Looking for a ride");
  const pat = extraPassenger.members.find(m => m.isMe)!;
  assert.equal((await request(host, path + "/ride", "PUT", {
    driverId: driver.id, passengerId: pat.id,
  }))[0], 200);

  const [stopped, released] = await respond(host, "Alex", "Got a ride");
  assert.equal(stopped, 200);
  for (const id of [passenger.id, pat.id]) {
    const member = released.members.find(m => m.id === id)!;
    assert.equal(member.ride, "Looking for a ride");
    assert.equal(member.driverId, "");
  }
  const [, passengerView] = await request(guest, path);
  const sam = passengerView.members.find(m => m.isMe)!;
  assert.equal(sam.ride, "Looking for a ride");
  assert.equal(sam.message, "Coming after work");
  assert.equal(sam.alternative, "Sunday afternoon");
  assert.equal(sam.status, "Don't know yet");
  assert.equal(released.members.find(m => m.id === lee.id)!.driverId, jo.id);
  assert.equal(released.members.find(m => m.id === lee.id)!.ride, "Got a ride");
  assert.equal((await request(guest, path + "/ride", "PUT", {
    driverId: driver.id, passengerId: passenger.id,
  }))[0], 403);

  const [, staleSave] = await respond(extra, "Pat", "Got a ride");
  assert.equal(staleSave.members.find(m => m.isMe)!.ride, "Looking for a ride");
  const [, chosen] = await request(extra, path + "/rsvp", "PUT", {
    name: "Pat", status: "Going", ride: "Got a ride", rideChanged: "true",
  });
  assert.equal(chosen.members.find(m => m.isMe)!.ride, "Got a ride");
  assert.equal(chosen.members.find(m => m.isMe)!.driverId, "");

  // An old custom response becomes a message, without assuming attendance.
  const legacy = { ...sam, status: "Custom", custom: "After the game", message: undefined };
  sql.prepare("UPDATE responses SET body=? WHERE event_id=? AND guest_key=?")
    .run(JSON.stringify(legacy), event.id, guest);
  const [, migrated] = await request(guest, path);
  assert.equal(migrated.members.find(m => m.isMe)!.message, "After the game");
  assert.equal(migrated.members.find(m => m.isMe)!.status, "Don't know yet");
  assert.equal((await respond(guest, "Sam", "Got a ride"))[0], 200);
  const [, cleared] = await request(guest, path);
  assert.equal(cleared.members.find(m => m.isMe)!.message, "");
  assert.equal((await request(guest, path + "/rsvp", "PUT", {
    name: "Sam", status: "Custom", ride: "Got a ride",
  }))[0], 400);

  const remove = (key: string, memberId: string) =>
    request(key, path + "/members/" + memberId, "DELETE");
  assert.equal((await remove(guest, jo.id))[0], 403);
  assert.equal((await remove(host, driver.id))[0], 403);
  const [removed, afterRemoval] = await remove(host, jo.id);
  assert.equal(removed, 200);
  assert.equal(afterRemoval.members.some(m => m.id === jo.id), false);
  const releasedLee = afterRemoval.members.find(m => m.id === lee.id)!;
  assert.equal(releasedLee.ride, "Looking for a ride");
  assert.equal(releasedLee.driverId, "");
  assert.equal((await remove(host, jo.id))[0], 404);
  assert.equal((await request(stranger, path + "/rsvp", "PUT", {
    name: "Jo", status: "Going", ride: "Driving", memberId: jo.id,
  }))[0], 409);
  assert.equal((await remove(host, pat.id))[0], 200);

  let [, modified] = await request(host, path, "PUT", {
    ...plan,
    title: "Tacos and games",
    location: "Main & First, Springfield",
    flex: false,
  });
  const [, refreshed] = await request(guest, path);
  assert.equal(refreshed.location, "Main & First, Springfield");
  assert.equal(modified.title, "Tacos and games");
  assert.equal((await request(host, path, "DELETE"))[0], 200);
  assert.equal((await request(guest, path))[0], 404);
  sql.close();
});
