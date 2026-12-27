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
let guestName = localStorage.getItem("mio-name")?.trim() || "";
// Older visits could save the generated guest label as a name.
if (guestName === "Guest " + key.slice(0, 4)) guestName = "";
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
    controls.innerHTML = '<button id="account-profile" aria-label="Profile">' +
      avatar(account.avatar) + '<strong>' + esc(account.name) +
      '</strong></button>';
    $("#account-profile").onclick = () => {
      modal.innerHTML = '<div class="modal-head"><h2>Profile</h2>' +
        '<button class="close" id="close" aria-label="Close">×</button></div>' +
        '<div class="account-details">' + avatar(account!.avatar) +
        '<div><strong>' + esc(account!.name) + '</strong><div class="meta">Signed in with Discord</div></div></div>' +
        '<div class="profile-actions">' +
        '<button class="quiet" id="edit-nickname">Set nickname</button>' +
        '<button class="quiet" id="logout">Sign out</button></div>';
      $("#close").onclick = () => modal.close();
      $("#edit-nickname").onclick = editNickname;
      $("#logout").onclick = () => logout();
      modal.showModal();
    };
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
  controls.insertAdjacentHTML("afterbegin", '<button id="my-plans" hidden><span aria-hidden="true">‹</span> My plans</button>');
  const myPlans = $("#my-plans");
  let lastScroll = window.scrollY;
  window.addEventListener("scroll", () => {
    const current = Math.max(0, window.scrollY);
    if (current !== lastScroll) myPlans.classList.toggle("scrolling-up", current < lastScroll);
    lastScroll = current;
  }, { passive: true });
  myPlans.onclick = () => {
    if (new URLSearchParams(location.search).has("event")) route(null);
    window.scrollTo(0, 0);
  };
  const url = new URL(location.href);
  if (url.searchParams.has("login")) {
    url.searchParams.delete("login");
    history.replaceState({}, "", url);
    toast("Discord sign-in didn’t finish. Try again.");
  }
  if (!account && !guestName) promptForName(session.configured);
  else render();
}

function promptForName(discordEnabled: boolean) {
  modal.innerHTML = `
    <form id="guest-setup">
      <h2 id="guest-title">Enter your name</h2>
      <p class="muted">People on your plans will see this name. We’ll remember it in this browser.</p>
      <input id="guest-name" aria-label="Your name" autocomplete="name"
        placeholder="Your name" required maxlength="40" autofocus>
      <button type="submit" class="primary">Continue</button>
      ${discordEnabled ? '<button type="button" id="guest-login" class="discord-login">Sign in with Discord</button>' : ""}
    </form>`;
  modal.setAttribute("aria-labelledby", "guest-title");
  const input = $<HTMLInputElement>("#guest-name");
  input.oninput = () => input.setCustomValidity("");
  const preventDismiss = (event: Event) => event.preventDefault();
  modal.addEventListener("cancel", preventDismiss);
  if (discordEnabled) $("#guest-login").onclick = () => $("#login").click();
  $("#guest-setup").onsubmit = event => {
    event.preventDefault();
    const name = input.value.trim();
    if (!name) {
      input.setCustomValidity("Enter your name.");
      input.reportValidity();
      return;
    }
    guestName = name;
    localStorage.setItem("mio-name", name);
    modal.removeEventListener("cancel", preventDismiss);
    modal.removeAttribute("aria-labelledby");
    modal.close();
    render();
  };
  modal.showModal();
}

function editNickname() {
  if (!account) return;
  const user = account;
  modal.innerHTML = `
    <div class="modal-head"><h2>Set nickname</h2>
      <button class="close" id="close" aria-label="Close">×</button>
    </div>
    <form id="nickname-form">
      <div><label for="nickname">Nickname</label>
        <input id="nickname" maxlength="40" placeholder="${esc(user.name)}" value="${esc(user.nickname || "")}">
      </div>
      <div class="muted">This name appears on your plans. Leave it blank to use your Discord username.</div>
      <div id="nickname-error" role="alert" hidden></div>
      <button class="primary" type="submit">Save nickname</button>
    </form>`;
  $("#close").onclick = () => modal.close();
  const input = $<HTMLInputElement>("#nickname");
  input.focus();
  const form = $<HTMLFormElement>("#nickname-form");
  form.onsubmit = async event => {
    event.preventDefault();
    const save = $<HTMLButtonElement>("#nickname-form button");
    save.disabled = true;
    try {
      const result = await fetch("/api/auth/nickname", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-mio-account": user.id },
        body: JSON.stringify({nickname: input.value}),
      });
      const data = await result.json();
      if (!result.ok) throw Error(data.error || "Couldn’t save nickname.");
      user.nickname = data.nickname;
      if (form.isConnected) modal.close();
      const name = document.querySelector(".rsvp-name strong");
      if (name) {
        name.textContent = responseName();
        // The regular event refresh updates the guest list and profile bubbles.
      }
      else render();
      toast("Nickname saved");
    } catch (error) {
      if (!form.isConnected) return;
      save.disabled = false;
      $("#nickname-error").hidden = false;
      $("#nickname-error").textContent = error instanceof Error ? error.message : "Couldn’t save nickname.";
    }
  };
}

async function logout() {
  flushResponse?.();
  await pendingResponse;
  try {
    const response = await fetch("/api/auth/logout", {
      method: "POST",
      headers: { "x-mio-action": "logout" },
    });
    if (!response.ok) throw Error((await response.json()).error);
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
// Use the same placeholder in the plan summary and the RSVP list.
function avatar(url?: string, host = false) {
  const image = url ? '<img src="' + esc(url) + '" alt="" referrerpolicy="no-referrer">' : "";
  return '<span class="avatar' + (host ? " host-avatar" : "") + '" aria-hidden="true">' + image + "</span>";
}
// Keep invite links and browser back/forward navigation in sync.
function route(id: string | null) {
  window.scrollTo(0, 0);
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
  if (!account && !guestName) return;
  stopUpdates?.();
  stopUpdates = undefined;
  flushResponse?.();
  flushResponse = undefined;
  const id = new URLSearchParams(location.search).get("event");
  document.body.classList.toggle("event-page", Boolean(id));
  $("#my-plans").hidden = !id;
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

const rideIcons = {
  "Looking for a ride": { emoji: "🙋", color: "amber" },
  Driving: { emoji: "🚗", color: "blue" },
  "Got a ride": { emoji: "✅", color: "green" },
};

// Native radios keep keyboard navigation and the existing autosave form.
function choiceBar<T extends string>(
  name: "status" | "ride",
  legend: string,
  options: readonly T[],
  icons: Record<T, { emoji: string; color: string }>,
  selected?: T,
) {
  const choices = options.map(value => {
    const { emoji, color } = icons[value];
    return '<label class="' + color + '"><input type="radio" name="' + name +
      '" value="' + esc(value) + '"' + (selected === value ? " checked" : "") +
      '><span class="attendance-choice"><span aria-hidden="true">' + emoji +
      '</span>' + esc(value) + '</span></label>';
  }).join("");
  return '<fieldset class="attendance"><legend>' + legend +
    '</legend><div class="attendance-options ' + name + '-options">' +
    choices + '</div></fieldset>';
}

// Keep the profile row in sync with the same member snapshot as the lists.
// The accessible label includes the person's name and the full response.
// Listen once across profile refreshes. Let the tapped control handle its own action.
document.addEventListener("pointerdown", event => {
  if (!(event.target instanceof Node)) return;
  const open = document.querySelector<HTMLButtonElement>(".message-profile.is-open");
  if (open && !open.contains(event.target)) {
    open.classList.remove("is-open");
    open.blur();
  }
}, true);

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
    // Touch browsers can retain :hover after a tap. Track mouse hover separately.
    profile.onpointerenter = event => {
      if (event.pointerType !== "mouse") return;
      profile.classList.add("is-hovered");
      position();
    };
    profile.onpointerleave = event => {
      if (event.pointerType === "mouse") profile.classList.remove("is-hovered");
    };
    profile.onfocus = position;
    profile.onblur = () => profile.classList.remove("is-open");
    profile.onclick = event => {
      if (event.detail > 0 && profile.classList.contains("is-hovered")) return;
      profile.classList.add("is-open");
      profile.focus({ preventScroll: true });
      position();
    };
    profile.onkeydown = event => {
      if (event.key === "Escape") {
        profile.classList.remove("is-open", "is-hovered");
        profile.blur();
      }
    };
  });
}

// Render the guest list and ride options without replacing the RSVP form.
function renderResponses(
  e: Plan,
  assign: (driverId: string, passengerId: string) => void,
  remove: (member: Member) => void,
) {
  const me = e.members.find((m) => m.isMe),
    going = e.members.filter((m) => m.status === "Going").length,
    maybe = e.members.filter((m) => m.status === "Don't know yet").length;
  const drivers = e.members.filter((m) => m.ride === "Driving"),
    looking = e.members.filter((m) => m.ride === "Looking for a ride");
  // A guest may have arranged a ride outside the plan. Only group passengers
  // under a driver when there is an explicit assignment to that driver.
  const unassigned = e.members.filter(m =>
    m.ride === "Got a ride" && !drivers.some(d => d.id === m.driverId)
  );
  const availablePassengers = [...looking, ...unassigned];
  // Prioritize Going responses while preserving the order within each group.
  const members = [...e.members]
    .sort((a, b) => Number(b.status === "Going") - Number(a.status === "Going"))
    .map(m => {
      const name = m.name + (m.isMe ? " (you)" : "") + (m.isHost ? " · Host" : "");
      const details = [m.status, m.available, m.message,
        e.flex && m.alternative ? "Suggests: " + m.alternative : ""].filter(Boolean);
      const summary = [name, ...details].join(" · ");
      return '<button type="button" class="person" data-member="' + esc(m.id) +
        '" title="' + esc(summary) + '" aria-label="' + esc(summary) + '">' +
        avatar(m.avatar, m.isHost) +
        '<span class="person-info"><strong>' + esc(name) + '</strong>' +
        (details.length > 1 ? ' · ' + esc(details.slice(1).join(" · ")) : "") +
        '</span>' +
        '<span class="status-bubble ' + profileStatus[m.status].color + '" aria-hidden="true">' +
        profileStatus[m.status].emoji + '</span></button>';
    })
    .join("");
  const rideCards = drivers
    .map((d) => {
      const assigned = e.members.filter(m => m.ride === "Got a ride" && m.driverId === d.id),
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
          ? "Passengers: " + assigned.map(m => esc(m.name)).join(", ")
          : "No passengers yet") +
        "</div>" +
        (remain && allowed && availablePassengers.length
          ? '<select aria-label="Assign passenger to ' +
            esc(d.name) +
            '" data-driver="' +
            d.id +
            '"><option value="">Assign a passenger…</option>' +
            availablePassengers
              .map(
                (m) =>
                  '<option value="' + m.id + '">' + esc(m.name) + "</option>",
              )
              .join("") +
            "</select>"
          : remain && me && availablePassengers.includes(me)
            ? '<button type="button" class="secondary full" style="margin-top:9px" data-join="' +
              d.id +
              '">Join ride</button>'
            : "") +
        "</div>"
      );
    })
    .join("");
  // Update the two lists independently so the ride controls keep their focus.
  const scrollTop = document.querySelector(".guest-list")?.scrollTop ?? 0;
  $("#responses").innerHTML =
    '<section class="panel"><h2 id="guest-heading">Who’s coming?</h2>' +
    '<div class="guest-list" role="region" aria-labelledby="guest-heading" tabindex="0">' +
    members +
    '</div><p class="tiny response-counts">' + going + " going · " + maybe + " maybe</p>" +
    "</section>";
  $(".guest-list").scrollTop = scrollTop;
  // A narrow row can truncate long notes. Tap or press Enter for the full text.
  document.querySelectorAll<HTMLButtonElement>("[data-member]").forEach(button => {
    button.onclick = () => {
      const member = e.members.find(m => m.id === button.dataset.member)!;
      modal.innerHTML = '<div class="modal-head"><h2>' + esc(member.name) +
        '</h2><button type="button" class="close" aria-label="Close" id="close">×</button></div>' +
        '<div class="guest-details">' + esc(member.status) +
        (member.available ? '<p>Available ' + esc(member.available) + '</p>' : "") +
        (member.message ? '<p>' + esc(member.message) + '</p>' : "") +
        (e.flex && member.alternative ? '<p>Suggests: ' + esc(member.alternative) + '</p>' : "") +
        '</div>' +
        (e.isOwner && !member.isHost
          ? '<div class="profile-actions"><button type="button" class="danger" id="remove-member">Remove attendee</button><div role="alert" id="remove-error" hidden></div></div>'
          : "");
      $("#close").onclick = () => modal.close();
      if (e.isOwner && !member.isHost) $("#remove-member").onclick = () => remove(member);
      modal.showModal();
    };
  });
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
    (unassigned.length
      ? '<div class="meta">Got a ride · No driver selected: ' +
        unassigned.map(m => esc(m.name)).join(", ") + "</div>"
      : "") +
    (!drivers.length && !looking.length && !unassigned.length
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
    '<header class="event-hero"><div class="event-title-row"><h1>' +
    esc(e.title) +
    '</h1>' +
    (e.isOwner
      ? '<div class="actions"><button class="quiet" id="edit">Edit plan</button><button class="primary" id="share">Copy invite link</button></div>'
      : "") +
    '</div><p class="event-date">' +
    esc(day(e.date)) + " · " + esc(time(e.time)) +
    '</p>' +
    (e.flex ? '<span class="pill flexible">Proposed date and time</span>' : "") +
    '<p class="event-location">@ ' +
    esc(e.location || "TBD") +
    '</p><div class="profile-row"></div>' +
    (e.cost ? '<p class="event-cost">Expected cost · ' + esc(e.cost) + '</p>' : "") +
    (e.description ? '<p class="description">' + esc(e.description) + "</p>" : "") +
    "</header>" +
    '<form id="rsvp" class="columns"><section class="panel">' +
    choiceBar("status", "Are you coming?", statusOptions, profileStatus, me?.status) +
    '<p class="rsvp-name">Responding as <strong>' + esc(responseName()) + '</strong></p>' +
    '<div><label for="message">Message (optional)</label><input id="message" name="message" maxlength="100" placeholder="Add a note for the group" value="' +
    esc(me?.message || "") +
    '"></div><div><label for="availability">Available time (optional)</label><input name="available" id="availability" placeholder="e.g. After 6 PM" maxlength="80" value="' +
    esc(me?.available || "") +
    '"></div>' +
    (e.flex
      ? '<div><label for="alt">Suggest another time (optional)</label><input name="alternative" id="alt" maxlength="100" placeholder="e.g. Saturday at 4 PM" value="' +
        esc(me?.alternative || "") +
        '"></div>'
      : "") +
    '</section><div id="responses"></div><section class="panel">' +
    choiceBar("ride", "Ride status", rideOptions, rideIcons, me?.ride || "Got a ride") +
    '<div id="seatsWrap" ' +
    (me?.ride === "Driving" ? "" : "hidden") +
    '><label for="seats">Available passenger seats</label><input id="seats" name="seats" type="number" min="1" max="8" value="' +
    (me?.seats || 3) +
    '"></div><div class="tiny" role="status" id="rsvpStatus"></div></section><div id="rides"></div></form>';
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
  const form = $<HTMLFormElement>("#rsvp");
  const ride = form.elements.namedItem("ride") as RadioNodeList;
  const updateSeats = () => {
    $("#seatsWrap").hidden = ride.value !== "Driving";
  };
  // Programmatic updates from ride assignments and polling don't fire change.
  form.querySelectorAll<HTMLInputElement>('input[name="ride"]').forEach(input => {
    input.onchange = updateSeats;
  });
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
      renderResponses(plan, assign, removeAttendee);
      snapshot = next;
    }
    latest = plan;
  }

  // A read started before a write must never replace its newer result.
  function write(path: string, data: object, onSaved: (plan: Plan) => void, onError: (reason: string) => void, method = "PUT") {
    read?.abort();
    writes++;
    pendingResponse = pendingResponse.then(async () => {
      try {
        const plan = await api("/" + e.id + path, method, data);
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

  function removeAttendee(member: Member) {
    if (!confirm("Remove " + member.name + " from this plan?")) return;
    const button = $<HTMLButtonElement>("#remove-member");
    button.disabled = true;
    write("/members/" + encodeURIComponent(member.id), {}, () => {
      if (button.isConnected) modal.close();
      toast("Attendee removed");
    }, reason => {
      if (!button.isConnected) return;
      button.disabled = false;
      $("#remove-error").textContent = reason;
      $("#remove-error").hidden = false;
    }, "DELETE");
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
  // when the selected ride still matches the last saved choice, leaving drafts alone.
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
      if (previous && !current) {
        window.clearTimeout(timer);
        timer = undefined;
        form.querySelectorAll<HTMLInputElement>("input").forEach(input => input.disabled = true);
        message.textContent = "The host removed your response. Reload to respond again.";
      }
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

  // Send attendance and ride changes immediately. Wait briefly for typing to pause,
  // then queue a snapshot so an older request can never overwrite a newer one.
  function saveResponse(rideChanged = false) {
    window.clearTimeout(timer);
    timer = undefined;
    const data = Object.fromEntries(new FormData(form));
    data.name = responseName();
    const existing = latest.members.find(m => m.isMe);
    if (existing) data.memberId = existing.id;
    // Distinguish a deliberate ride choice from autosaving an old passenger tab.
    if (rideChanged) data.rideChanged = "true";
    if (!data.status) {
      message.textContent = "Choose an attendance status to save your RSVP.";
      return;
    }
    if (!form.checkValidity()) {
      message.textContent = "Enter a valid number of seats (1–8).";
      return;
    }
    const edit = revision;
    message.textContent = "Saving…";
    write("/rsvp", data, current => {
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
    if (event.target instanceof HTMLSelectElement || event.target instanceof HTMLInputElement && event.target.type === "radio") return;
    message.textContent = "";
    timer = window.setTimeout(saveResponse, 450);
  };
  // Change bubbles after the dropdown handlers update the dependent fields.
  form.onchange = event => {
    if (event.target instanceof HTMLSelectElement && !event.target.name) return;
    if (event.target instanceof HTMLSelectElement ||
        event.target instanceof HTMLInputElement && event.target.type === "radio" ||
        timer !== undefined) saveResponse(event.target instanceof HTMLInputElement && event.target.name === "ride");
  };
  form.onsubmit = event => {
    event.preventDefault();
    flushResponse?.();
  };
}
// Guests can still respond from an invite without a Discord account.
function responseName() {
  return account?.nickname || account?.name || guestName;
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
    '</textarea></div><div><div><label for="cost">Expected cost (optional)</label><input id="cost" name="cost" maxlength="80" placeholder="e.g. $15 each" value="' +
    esc(e?.cost || "") +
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
    const hostName = responseName();
    const plan = { ...data, hostName, flex: data.flex === "true" };
    let btn = (
      ev.currentTarget as HTMLFormElement
    ).querySelector<HTMLButtonElement>("[type=submit]")!;
    btn.disabled = true;
    try {
      let evt = await api(e ? "/" + e.id : "", e ? "PUT" : "POST", plan);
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
