import {
  statuses as statusOptions,
  rides as rideOptions,
  type Plan,
  type Account,
  type Member,
} from "./types.js";

// Static markup and the templates below provide these required controls.
const $ = <T extends HTMLElement = HTMLElement>(selector: string) =>
  document.querySelector<T>(selector)!;
const app = $("#app"),
  modal = $<HTMLDialogElement>("#modal");

// Escape user-entered text before interpolating it into HTML.
const esc = (v: unknown) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (c) =>
      (
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        }) as Record<string, string>
      )[c],
  );
// Use browser randomness even on local network pages without randomUUID.
const uuid = () =>
  crypto.randomUUID
    ? crypto.randomUUID()
    : [...crypto.getRandomValues(new Uint8Array(16))]
        .map((x) => x.toString(16).padStart(2, "0"))
        .join("")
        .replace(
          /^(........)(....)(....)(....)(............)$/,
          "$1-$2-$3-$4-$5",
        );
let key = localStorage.getItem("mio-key") || uuid();
localStorage.setItem("mio-key", key);
let account: Account | null = null;
let planStorage = "mio-events";
let ids: string[] = [];
let filter = "upcoming";
let toastTimer: number;

async function start() {
  const response = await fetch("/api/auth/session");
  if (!response.ok) throw Error("Couldn’t check your sign-in.");
  const session = await response.json() as { account: Account | null; configured: boolean; ids: string[] };
  account = session.account;
  if (account) planStorage += ":" + account.id;
  const remembered: string[] = JSON.parse(localStorage.getItem(planStorage) || "[]");
  ids = [...new Set([...session.ids, ...remembered])];

  const controls = $("#account");
  if (account) {
    controls.innerHTML = avatar(account.avatar) + '<strong>' + esc(account.name) +
      '</strong><button class="quiet" id="logout">Sign out</button>';
    $("#logout").onclick = () => accountAction("logout");
    const guestPlans: string[] = JSON.parse(localStorage.getItem("mio-events") || "[]");
    if (guestPlans.length) {
      controls.insertAdjacentHTML("beforeend", '<button class="quiet" id="link-plans">Link guest plans</button>');
      $("#link-plans").onclick = () => {
        if (confirm("Move your guest plans and RSVPs from this browser to your Discord account? You’ll need to sign in to manage them afterward.")) {
          accountAction("link");
        }
      };
    }
  } else {
    controls.innerHTML = '<button class="discord-login" id="login">Sign in with Discord</button>';
    $("#login").onclick = () => {
      if (!session.configured) {
        modal.innerHTML = '<div class="modal-head"><h2>Discord setup</h2><button class="close" id="close" aria-label="Close">×</button></div><p>Configure the Discord client ID, secret, and redirect URI on the server to enable login. You can continue as a guest.</p>';
        $("#close").onclick = () => modal.close();
        modal.showModal();
        return;
      }
      flushResponse?.();
      const event = new URLSearchParams(location.search).get("event");
      const destination = "/api/auth/discord" + (event ? "?event=" + encodeURIComponent(event) : "");
      pendingResponse.then(() => location.assign(destination));
    };
  }
  const url = new URL(location.href);
  if (url.searchParams.has("login")) {
    url.searchParams.delete("login");
    history.replaceState({}, "", url);
    toast("Discord sign-in didn’t finish. Try again.");
  }
  render();
}

async function accountAction(action: "logout" | "link") {
  flushResponse?.();
  await pendingResponse;
  try {
    const response = await fetch("/api/auth/" + action, {
      method: "POST",
      headers: { "x-mio-action": action, "x-guest-key": key, "x-mio-account": account!.id },
    });
    if (!response.ok) throw Error((await response.json()).error);
    if (action === "link") {
      localStorage.removeItem("mio-events");
      localStorage.removeItem("mio-key");
    }
    location.reload();
  } catch (error) {
    toast(error instanceof Error ? error.message : "Couldn’t update your account.");
  }
}

// Remember only plans this browser has opened or created.
const saveId = (id: string) => {
  if (!ids.includes(id)) {
    ids.unshift(id);
    localStorage.setItem(planStorage, JSON.stringify(ids));
  }
};
const forget = (id: string) => {
  ids = ids.filter((x) => x !== id);
  localStorage.setItem(planStorage, JSON.stringify(ids));
};
// Send the browser identity with each request so the API can identify the host.
const api = async (
  path: string,
  method = "GET",
  body?: object,
  signal?: AbortSignal,
): Promise<Plan> => {
  let res = await fetch("/api/events" + path, {
    method,
    signal,
    headers: {
      "x-guest-key": key,
      "x-mio-account": account?.id || "guest",
      "Content-Type": "application/json",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = (await res.json()) as Plan & { error?: string };
  if (!res.ok) throw Error(data.error || "Request failed.");
  return data;
};
const toast = (msg: string) => {
  let t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (t.hidden = true), 3200);
};
const dateObj = (d: string) => new Date(d + "T12:00:00"),
  day = (d: string) =>
    dateObj(d).toLocaleDateString(undefined, {
      weekday: "long",
      month: "long",
      day: "numeric",
    }),
  time = (t: string) => {
    let [h, m] = t.split(":").map(Number);
    return (
      (h % 12 || 12) +
      ":" +
      String(m).padStart(2, "0") +
      " " +
      (h < 12 ? "AM" : "PM")
    );
  };
const localDate = (d: Date) =>
  [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
const isPast = (e: Plan) => new Date(e.date + "T" + e.time) < new Date();
const pill = (s: string) =>
  '<span class="pill ' +
  (s === "Unavailable"
    ? "no"
    : s === "Don't know yet"
      ? "maybe"
      : s === "Going"
        ? ""
        : "neutral") +
  '">' +
  esc(s) +
  "</span>";
// Use the same placeholder in the plan summary and the RSVP list.
function avatar(url?: string, host = false) {
  const image = url ? '<img src="' + esc(url) + '" alt="" referrerpolicy="no-referrer">' : "";
  return '<span class="avatar' + (host ? " host-avatar" : "") + '" aria-hidden="true">' + image + "</span>";
}
const option = (v: string, selected: string) =>
  "<option " + (v === selected ? "selected" : "") + ">" + esc(v) + "</option>";
// Keep invite links and browser back/forward navigation in sync.
function route(id: string | null) {
  history.pushState(
    {},
    "",
    id ? "?event=" + encodeURIComponent(id) : location.pathname,
  );
  render();
}
$("#new-plan").onclick = () => planModal();
window.onpopstate = () => render();
// Finish pending writes before a refresh reads the plan again.
let pendingResponse = Promise.resolve();
let flushResponse: (() => void) | undefined;
let stopUpdates: (() => void) | undefined;

// Load a single invite or the saved plans, skipping deleted entries.
async function render() {
  stopUpdates?.();
  stopUpdates = undefined;
  flushResponse?.();
  flushResponse = undefined;
  const id = new URLSearchParams(location.search).get("event");
  if (account && $("#link-plans")) $("#link-plans").hidden = Boolean(id);
  $("#new-plan").hidden = Boolean(id);
  app.innerHTML = '<div class="empty">Loading plans…</div>';
  if (id) {
    try {
      await pendingResponse;
      let evt = await api("/" + id);
      if (new URLSearchParams(location.search).get("event") !== id) return;
      saveId(id);
      detail(evt);
    } catch (e) {
      app.innerHTML =
        '<button class="back" id="back">‹ All plans</button><div class="empty"><h3>Couldn’t open this plan</h3><p>' +
        esc(e instanceof Error ? e.message : "Request failed.") +
        '</p><button class="quiet" id="retry">Try again</button></div>';
      $("#back").onclick = () => route(null);
      $("#retry").onclick = render;
    }
    return;
  }
  let events = (
    await Promise.all(ids.map((id: string) => api("/" + id).catch(() => null)))
  ).filter((plan): plan is Plan => plan !== null);
  if (new URLSearchParams(location.search).has("event")) return;
  events.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  let visible = events.filter((e) =>
    filter === "past" ? isPast(e) : !isPast(e),
  );
  app.innerHTML =
    '<div class="section-head"><h2>My plans</h2><div class="tabs"><button class="tab ' +
    (filter === "upcoming" ? "active" : "") +
    '" data-filter="upcoming">Upcoming</button><button class="tab ' +
    (filter === "past" ? "active" : "") +
    '" data-filter="past">Past</button></div></div><div class="plan-list">' +
    (visible.length
      ? visible
          .map(
            (e) =>
              '<button class="plan" data-id="' +
              e.id +
              '"><div class="date-tile"><span>' +
              dateObj(e.date).toLocaleDateString(undefined, {
                month: "short",
              }) +
              "</span><strong>" +
              dateObj(e.date).getDate() +
              '</strong></div><div class="plan-info"><h3>' +
              esc(e.title) +
              '</h3><div class="meta">' +
              esc(day(e.date)) +
              " · " +
              esc(time(e.time)) +
              (e.location ? " · " + esc(e.location) : "") +
              '</div><div class="meta">' +
              e.members.filter((m) => m.status === "Going").length +
              " going · " +
              (e.isOwner ? "You’re hosting" : "Hosted by " + esc(e.hostName)) +
              "</div></div>" +
              (e.flex ? '<span class="pill flexible">Flexible</span>' : "") +
              "</button>",
          )
          .join("")
      : '<div class="empty"><div class="empty-icon">✳</div><h3>' +
        (filter === "past" ? "No past plans" : "No upcoming plans") +
        "</h3><p>" +
        (filter === "past"
          ? "Finished meetups will appear here."
          : "Create a plan to share an invite link.") +
        "</p>" +
        (filter === "past"
          ? ""
          : '<button class="secondary" id="empty-create">Create plan</button>') +
        "</div>") +
    "</div>";
  if ($("#empty-create")) $("#empty-create").onclick = () => planModal();
  document.querySelectorAll<HTMLElement>("[data-filter]").forEach(
    (b) =>
      (b.onclick = () => {
        filter = b.dataset.filter!;
        render();
      }),
  );
  document
    .querySelectorAll<HTMLElement>("[data-id]")
    .forEach((b) => (b.onclick = () => route(b.dataset.id!)));
}
const profileStatus = {
  Going: { emoji: "✅", color: "green" },
  "Don't know yet": { emoji: "🤔", color: "amber" },
  Unavailable: { emoji: "❌", color: "red" },
};

// Keep the profile row in sync with the same member snapshot as the lists.
// The accessible label includes the person's name and the full response.
function renderProfiles(members: Member[]) {
  const row = $(".profile-row");
  row.innerHTML = members.map(member => {
    const name = member.name + (member.isHost ? " (host)" : "");
    const label = esc(name + " · " + member.status);
    const picture = avatar(member.avatar, member.isHost);
    const { emoji, color } = profileStatus[member.status];
    const bubble = '<span class="status-bubble ' + color + '"><span aria-hidden="true">' + emoji + '</span>';
    if (member.message) {
      return '<button type="button" class="profile message-profile" aria-label="' +
        label + ' · ' + esc(member.message) + '">' + picture +
        bubble +
        '<span class="profile-message">' + esc(member.message) + '</span></span></button>';
    }
    return '<span class="profile" role="img" aria-label="' + label + '" title="' + label + '">' +
      picture + bubble + '</span></span>';
  }).join("");

  // Allow a long response to wrap without going offscreen near the right edge.
  row.querySelectorAll<HTMLButtonElement>(".message-profile").forEach(profile => {
    const bubble = profile.querySelector<HTMLElement>(".status-bubble")!;
    const position = () => {
      const available = row.getBoundingClientRect().right - profile.getBoundingClientRect().left;
      bubble.style.setProperty("--shift", Math.min(0, available - bubble.offsetWidth) + "px");
    };
    profile.onpointerenter = position;
    profile.onfocus = position;
    profile.onclick = () => {
      profile.focus({ preventScroll: true });
      position();
    };
    profile.onkeydown = event => {
      if (event.key === "Escape") profile.blur();
    };
  });
}

// Render the guest list and ride options without replacing the RSVP form.
function renderResponses(e: Plan, assign: (driverId: string, passengerId: string) => void) {
  const me = e.members.find((m) => m.isMe),
    going = e.members.filter((m) => m.status === "Going").length,
    maybe = e.members.filter((m) => m.status === "Don't know yet").length;
  const drivers = e.members.filter((m) => m.ride === "Driving"),
    looking = e.members.filter((m) => m.ride === "Looking for a ride");
  // Prioritize Going responses while preserving the order within each group.
  const members = [...e.members]
    .sort((a, b) => Number(b.status === "Going") - Number(a.status === "Going"))
    .map(
      (m) =>
        '<div class="person">' +
        avatar(m.avatar) +
        '<div class="person-info"><strong>' +
        esc(m.name) +
        (m.isMe ? " (you)" : "") +
        (m.isHost ? ' <span class="tiny">· Host</span>' : "") +
        '</strong><div class="meta">' +
        esc(m.ride) +
        (m.available ? " · " + esc(m.available) : "") +
        "</div>" +
        (m.message ? '<div class="person-message">' + esc(m.message) + "</div>" : "") +
        (m.alternative && e.flex
          ? '<div class="tiny">Suggests: ' + esc(m.alternative) + "</div>"
          : "") +
        "</div>" +
        pill(m.status) +
        "</div>",
    )
    .join("");
  const rideCards = drivers
    .map((d) => {
      const assigned = e.members.filter((m) => m.driverId === d.id),
        remain = Math.max(0, d.seats - assigned.length),
        allowed = e.isOwner || d.isMe;
      return (
        '<div class="ride-card"><strong>🚗 ' +
        esc(d.name) +
        " · " +
        remain +
        " seat" +
        (remain === 1 ? "" : "s") +
        ' open</strong><div class="tiny">' +
        (assigned.length
          ? "Riding with: " + assigned.map((m) => esc(m.name)).join(", ")
          : "No passengers yet") +
        "</div>" +
        (remain && allowed && looking.length
          ? '<select aria-label="Assign passenger to ' +
            esc(d.name) +
            '" data-driver="' +
            d.id +
            '"><option value="">Assign a passenger…</option>' +
            looking
              .map(
                (m) =>
                  '<option value="' + m.id + '">' + esc(m.name) + "</option>",
              )
              .join("") +
            "</select>"
          : remain && me?.ride === "Looking for a ride"
            ? '<button type="button" class="secondary full" style="margin-top:9px" data-join="' +
              d.id +
              '">Join ride</button>'
            : "") +
        "</div>"
      );
    })
    .join("");
  // Update the two lists independently so the ride controls keep their focus.
  $("#responses").innerHTML =
    '<section class="panel"><h2>Who’s coming?</h2>' +
    members +
    '<p class="tiny response-counts">' + going + " going · " + maybe + " maybe</p>" +
    "</section>";
  $("#rides").innerHTML =
    '<section class="panel"><h2>Rides</h2><div class="hint" style="margin-bottom:12px">' +
    looking.length +
    " looking for a ride · " +
    drivers.length +
    " driver" +
    (drivers.length === 1 ? "" : "s") +
    "</div>" +
    rideCards +
    (looking.length
      ? '<div class="meta">Looking for a ride: ' +
        looking.map((m) => esc(m.name)).join(", ") +
        "</div>"
      : "") +
    (!drivers.length && !looking.length
      ? '<p class="muted">Nobody needs a ride yet.</p>'
      : "") +
    "</section>";
  document
    .querySelectorAll<HTMLSelectElement>("[data-driver]")
    .forEach(
      (s) => (s.onchange = () => s.value && assign(s.dataset.driver!, s.value)),
    );
  document
    .querySelectorAll<HTMLElement>("[data-join]")
    .forEach((b) => (b.onclick = () => assign(b.dataset.join!, me!.id)));
}

// Rebuild only the response and ride lists after saving. Keeping the form
// mounted preserves focus, the cursor position and any edits still in progress.
function detail(e: Plan) {
  const me = e.members.find((m) => m.isMe);
  app.innerHTML =
    '<div class="plan-toolbar"><button class="back" id="back">‹ My plans</button>' +
    (e.isOwner
      ? '<div class="actions"><button class="quiet" id="edit">Edit plan</button><button class="primary" id="share">Copy invite link</button></div>'
      : "") +
    '</div><div class="detail-head"><div><h1>' +
    esc(e.title) +
    '</h1><p class="event-date">' +
    esc(day(e.date)) + " · " + esc(time(e.time)) +
    '</p>' +
    (e.flex ? '<span class="pill flexible">Proposed date and time</span>' : "") +
    '<p class="event-location">@ ' +
    esc(e.location || "TBD") +
    '</p><div class="profile-row"></div>' +
    (e.cost ? '<p class="event-cost">Expected cost · ' + esc(e.cost) + '</p>' : "") +
    (e.description ? '<p class="description">' + esc(e.description) + "</p>" : "") +
    "</div></div>" +
    '<form id="rsvp" class="columns"><section class="panel"><h2>' +
    (me ? "Your RSVP" : "You’re invited!") +
    '</h2><div><label for="guestname">Your name</label><input id="guestname" name="name" maxlength="40" required placeholder="Your name" value="' +
    esc(me?.name || account?.name || localStorage.getItem("mio-name") || "") +
    '"></div><div><label for="status">Are you coming?</label><select id="status" name="status">' +
    statusOptions.map((s) => option(s, me?.status || "Going")).join("") +
    '</select></div><div><label for="message">Message (optional)</label><input id="message" name="message" maxlength="100" placeholder="Add a note for the group" value="' +
    esc(me?.message || "") +
    '"></div><div><label for="availability">Available time (optional)</label><input name="available" id="availability" placeholder="e.g. After 6 PM" maxlength="80" value="' +
    esc(me?.available || "") +
    '"></div>' +
    (e.flex
      ? '<div><label for="alt">Suggest another time (optional)</label><input name="alternative" id="alt" maxlength="100" placeholder="e.g. Saturday at 4 PM" value="' +
        esc(me?.alternative || "") +
        '"></div>'
      : "") +
    '</section><div class="stack"><div id="responses"></div><section class="panel"><h2>Ride status</h2><div><label for="ride">Transportation</label><select name="ride" id="ride">' +
    rideOptions.map((s) => option(s, me?.ride || "All good")).join("") +
    '</select></div><div id="seatsWrap" ' +
    (me?.ride === "Driving" ? "" : "hidden") +
    '><label for="seats">Available passenger seats</label><input id="seats" name="seats" type="number" min="1" max="8" value="' +
    (me?.seats || 3) +
    '"></div><div class="tiny" role="status" id="rsvpStatus"></div></section><div id="rides"></div></div></form>';
  $("#back").onclick = () => route(null);
  if ($("#edit")) $("#edit").onclick = () => planModal(e);
  const share = async () => {
    let url = location.origin + location.pathname + "?event=" + e.id;
    try {
      await navigator.clipboard.writeText(url);
      toast("Invite link copied!");
    } catch {
      prompt("Copy this invite link:", url);
    }
  };
  if (e.isOwner) $("#share").onclick = share;
  const ride = $<HTMLSelectElement>("#ride");
  const updateSeats = () => {
    $("#seatsWrap").hidden = ride.value !== "Driving";
  };
  ride.onchange = updateSeats;
  const form = $<HTMLFormElement>("#rsvp");
  const message = $("#rsvpStatus");
  let timer: number | undefined;
  let revision = 0;

  // Only replace the lists when their data changes. In particular, an
  // unchanged poll should never close an open passenger assignment menu.
  let latest = e;
  let snapshot = "";
  let read: AbortController | undefined;
  let writes = 0;
  function updateLists(plan: Plan) {
    const next = JSON.stringify(plan.members);
    if (snapshot !== next) {
      renderProfiles(plan.members);
      renderResponses(plan, assign);
      snapshot = next;
    }
    latest = plan;
  }

  // A read started before a write must never replace its newer result.
  function write(path: string, data: object, onSaved: (plan: Plan) => void, onError: (reason: string) => void) {
    read?.abort();
    writes++;
    pendingResponse = pendingResponse.then(async () => {
      try {
        const plan = await api("/" + e.id + path, "PUT", data);
        if (!form.isConnected) return;
        updateLists(plan);
        onSaved(plan);
      } catch (error) {
        if (form.isConnected) onError(error instanceof Error ? error.message : "Request failed.");
      } finally {
        writes--;
      }
    });
  }

  function assign(driverId: string, passengerId: string) {
    const edit = revision;
    write("/ride", { driverId, passengerId }, plan => {
      const saved = plan.members.find(m => m.isMe);
      if (edit === revision && saved?.id === passengerId) {
        ride.value = saved.ride;
        updateSeats();
      }
      toast("Ride confirmed");
    }, toast);
  }

  // A passenger can be reassigned by another guest. Apply that change only
  // when the dropdown still matches the last saved choice, leaving drafts alone.
  async function refreshLists() {
    if (document.hidden || read || writes || !form.isConnected) return;
    const request = new AbortController();
    read = request;
    try {
      const plan = await api("/" + e.id, "GET", undefined, request.signal);
      if (request.signal.aborted || !form.isConnected) return;
      const previous = latest.members.find(m => m.isMe);
      const current = plan.members.find(m => m.isMe);
      updateLists(plan);
      if (previous && current && previous.ride !== current.ride && ride.value === previous.ride) {
        ride.value = current.ride;
        updateSeats();
        if (previous.driverId && current.ride === "Looking for a ride")
          toast("Your driver stopped driving. You’re looking for a ride again.");
      }
    } catch {
      // Keep the last good lists during a network outage and retry next tick.
    } finally {
      if (read === request) read = undefined;
    }
  }

  updateLists(e);
  let interval: number | undefined;
  function visibilityChanged() {
    window.clearInterval(interval);
    read?.abort();
    read = undefined;
    if (document.hidden) return;
    refreshLists();
    interval = window.setInterval(refreshLists, 10_000);
  }
  if (!document.hidden) interval = window.setInterval(refreshLists, 10_000);
  document.addEventListener("visibilitychange", visibilityChanged);
  stopUpdates = () => {
    window.clearInterval(interval);
    document.removeEventListener("visibilitychange", visibilityChanged);
    read?.abort();
  };

  // Send dropdown changes immediately. Wait briefly for typing to pause,
  // then queue a snapshot so an older request can never overwrite a newer one.
  function saveResponse() {
    window.clearTimeout(timer);
    timer = undefined;
    const data = Object.fromEntries(new FormData(form));
    if (!String(data.name).trim()) {
      message.textContent = "Enter your name to save your RSVP.";
      return;
    }
    if (!form.checkValidity()) {
      message.textContent = "Enter a valid number of seats (1–8).";
      return;
    }
    const edit = revision;
    message.textContent = "Saving…";
    write("/rsvp", data, current => {
      if (!account) localStorage.setItem("mio-name", String(data.name));
      if (edit !== revision) return;
      const saved = current.members.find(m => m.isMe);
      if (saved) ride.value = saved.ride;
      updateSeats();
      message.textContent = "RSVP saved";
    }, reason => {
      if (edit === revision) message.textContent = "Couldn’t save. " + reason;
    });
  }

  flushResponse = () => {
    if (timer !== undefined) saveResponse();
  };
  form.oninput = event => {
    // The driver assignment dropdown is a separate action, not an RSVP edit.
    if (event.target instanceof HTMLSelectElement && !event.target.name) return;
    revision++;
    window.clearTimeout(timer);
    if (event.target instanceof HTMLSelectElement) return;
    message.textContent = "";
    timer = window.setTimeout(saveResponse, 450);
  };
  // Change bubbles after the dropdown handlers update the dependent fields.
  form.onchange = event => {
    if (event.target instanceof HTMLSelectElement && !event.target.name) return;
    if (event.target instanceof HTMLSelectElement || timer !== undefined) saveResponse();
  };
  form.onsubmit = event => {
    event.preventDefault();
    flushResponse?.();
  };
}
// Use the same form for new plans and host edits.
function planModal(e?: Plan) {
  let today = new Date();
  today.setDate(today.getDate() + 1);
  modal.innerHTML =
    '<div class="modal-head"><h2>' +
    (e ? "Edit plan" : "Make a plan") +
    '</h2><button class="close" aria-label="Close" id="close">×</button></div><form id="planForm"><div><label for="title">What’s the plan?</label><input name="title" id="title" required maxlength="80" placeholder="Tacos on Friday, movie night…" value="' +
    esc(e?.title || "") +
    '"></div><div><label>Date type</label><div class="choice-row"><button class="choice ' +
    (!e?.flex ? "selected" : "") +
    '" type="button" data-flex="false">Set date<small>It’s happening then</small></button><button class="choice ' +
    (e?.flex ? "selected" : "") +
    '" type="button" data-flex="true">Flexible<small>Open to suggestions</small></button></div><input name="flex" type="hidden" value="' +
    !!e?.flex +
    '"></div><div class="two"><div><label for="date">Date</label><input id="date" name="date" type="date" required value="' +
    esc(e?.date || localDate(today)) +
    '"></div><div><label for="time">Time</label><input id="time" name="time" type="time" required value="' +
    esc(e?.time || "18:00") +
    '"></div></div><div><label for="location">Location</label><input name="location" id="location" maxlength="160" placeholder="Place, address, or TBD" value="' +
    esc(e?.location || "") +
    '"></div><div><label for="description">Details (optional)</label><textarea id="description" name="description" maxlength="1000" placeholder="Anything friends should know?">' +
    esc(e?.description || "") +
    '</textarea></div><div class="two"><div><label for="cost">Expected cost (optional)</label><input id="cost" name="cost" maxlength="80" placeholder="e.g. $15 each" value="' +
    esc(e?.cost || "") +
    '"></div><div><label for="hostName">Your name</label><input id="hostName" name="hostName" maxlength="40" required placeholder="Name" value="' +
    esc(e?.hostName || account?.name || localStorage.getItem("mio-name") || "") +
    '"></div></div><div id="planError" class="error" hidden></div><div class="modal-actions">' +
    (e
      ? '<button type="button" class="danger" id="delete">Delete</button>'
      : "") +
    '<button class="primary" type="submit">' +
    (e ? "Save changes" : "Create plan") +
    "</button></div></form>";
  modal.showModal();
  $("#close").onclick = () => modal.close();
  document.querySelectorAll<HTMLElement>("[data-flex]").forEach(
    (b) =>
      (b.onclick = () => {
        document
          .querySelectorAll<HTMLElement>("[data-flex]")
          .forEach((x) => x.classList.toggle("selected", x === b));
        $<HTMLInputElement>("#planForm [name=flex]").value =
          b.dataset.flex!;
      }),
  );
  if (e)
    $("#delete").onclick = async () => {
      if (!confirm("Delete this plan and all RSVPs?")) return;
      try {
        await api("/" + e.id, "DELETE");
        forget(e.id);
        modal.close();
        route(null);
        toast("Plan deleted");
      } catch (err) {
        toast(err instanceof Error ? err.message : "Request failed.");
      }
    };
  $<HTMLFormElement>("#planForm").onsubmit = async (ev) => {
    ev.preventDefault();
    let data = Object.fromEntries(
      new FormData(ev.currentTarget as HTMLFormElement),
    );
    // FormData stores the hidden date choice as a string.
    const plan = { ...data, flex: data.flex === "true" };
    let btn = (
      ev.currentTarget as HTMLFormElement
    ).querySelector<HTMLButtonElement>("[type=submit]")!;
    btn.disabled = true;
    try {
      let evt = await api(e ? "/" + e.id : "", e ? "PUT" : "POST", plan);
      if (!account) localStorage.setItem("mio-name", String(data.hostName));
      saveId(evt.id);
      modal.close();
      route(evt.id);
      toast(e ? "Plan updated!" : "Plan created! Share it with your friends.");
    } catch (err) {
      $("#planError").textContent =
        err instanceof Error ? err.message : "Request failed.";
      $("#planError").hidden = false;
      btn.disabled = false;
    }
  };
}
start().catch(() => {
  app.textContent = "Couldn’t load your session. Reload the page to try again.";
});
