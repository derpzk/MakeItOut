# BerdSyndrome

A minimal casual friend-meetup web app. Create a plan, send the invite link, and see who is coming.

## Run locally

Requires Node.js 22.13 or later. Install the TypeScript compiler and Node types once with npm.

```sh
npm ci
npm start
```

Open http://localhost:3000. The SQLite database is created at `data/makeitout.sqlite`. If port 3000 is taken, use `PORT=3001 npm start`.

To try cross-device invitations on your local network, open the app using your computer's LAN address and share that URL rather than localhost. Your devices must be on the same network and your firewall must permit the connection. Internet-wide invites require a deployed, accessible service.

## MVP scope

- Create, edit, and delete plans with fixed or flexible dates, place, notes, and optional cost.
- Copy an open invite link. Guests RSVP without an account.
- RSVP options: going, unavailable, and don’t know yet. Guests can add an optional 100-character message.
- Optional availability and alternative-time proposals for flexible plans.
- Ride status, seat capacity, and assignment by the host, driver, or passenger.
- Guest plans are remembered in the browser. Signed-in users also see plans they host or have responded to on other devices. Plans and RSVPs live in SQLite.
- Location is optional text. Enter a place, address, or TBD.

Guest access uses a random browser-local identity. Discord login is optional. An invite URL grants access to the plan; anyone with that link can view the guest list and submit a response. Clearing browser storage removes host/guest identity and access to the local dashboard. No account invites, Discord bot, notifications, or production anti-abuse measures yet. RSVP times are interpreted as local wall-clock times.

## Verify

```sh
npm test
npm run build
```

The integration test exercises creation, guest access, RSVP, ride assignment, owner-only editing and deletion. The build command also creates a Cloudflare Worker-compatible bundle under `dist/`, with a D1 binding and schema migrations, for later hosting. Running locally does not require Cloudflare.

## Architecture

- `src/app.ts` renders the dashboard or a single invite from the URL. It saves the guest key and visited plan IDs in local storage. Opening an invite adds its ID to the dashboard.
- `src/types.ts` defines the shared plan, member and RSVP shapes and the allowed status and ride choices.
- `src/api.ts` validates requests, checks permissions, and combines plan and RSVP rows into a response personalized for the requesting browser. Guest keys stay on the server.
- `server.ts` serves the browser assets and forwards API calls to the shared handler. `src/sqlite.ts` adapts local SQLite to the same database interface used by hosted D1. The schema and login tables live in `drizzle/`.
- `npm run compile` checks strict TypeScript and emits JavaScript in `dist/`. Start, test and build all compile first. `build.ts` packages the hosted Worker and migrations.

For example, submitting an RSVP sends a PUT request to `/api/events/<id>/rsvp`. The API updates the response for the plan and guest key, then returns the refreshed plan for the browser to render.

## Discord login

1. Create or select an application in the [Discord Developer Portal](https://discord.com/developers/applications). Under **OAuth2**, add the exact redirect URI `http://localhost:3000/api/auth/discord/callback` and save. Use the same host and port in your browser.
2. Copy `.env.example` to `.env` in the project root. Fill in the application's OAuth2 client ID and client secret. Keep the secret on the server. The local server loads this file at startup.
3. Restart with `npm start`, visit `http://localhost:3000`, and click **Sign in with Discord**. The app requests only the `identify` scope. No bot token is required.
4. Sign out to return to guest mode. Guest plans belong to the browser's guest identity.

The server exchanges the authorization code, checks a single-use state bound to the browser, and keeps only the Discord ID, username, and avatar URL. A 30-day HttpOnly session cookie identifies returning users. The app uses the username as the default RSVP name and shows the avatar on event profiles. Sign-out deletes the current session.

For a hosted Worker, apply all SQL migrations to the D1 database, set the three environment bindings (store the client secret as a Worker secret), and register the matching HTTPS callback in Discord. The production callback must use the same origin as the app. The login tests use mocked Discord responses and an in-memory database.

## Deploy BerdSyndrome to Cloudflare

The Worker serves the built app and uses a separate D1 database. Local events stay in data/makeitout.sqlite. The production name is `berdsyndrome`.

1. Run `npm ci`, `npm test`, and `npm run build`. Sign in with `npx wrangler login` and check your account with `npx wrangler whoami`.
2. For the first deployment only, run `npx wrangler d1 create berdsyndrome --no-update-config`. Replace the zero database ID in `wrangler.jsonc` with the UUID from the output. Keep the `DB` binding and `drizzle` migration directory.
3. Run `npx wrangler d1 migrations apply DB --remote` and then `npx wrangler deploy`. Use the HTTPS URL printed by Wrangler.
4. In the Discord Developer Portal, add the public URL followed by `/api/auth/discord/callback` to OAuth2 redirects. Keep the localhost redirect for local development.
5. Set the three Worker secrets using `npx wrangler secret put DISCORD_CLIENT_ID`, `npx wrangler secret put DISCORD_CLIENT_SECRET`, and `npx wrangler secret put DISCORD_REDIRECT_URI`. Use the public callback for the last value. Never upload the local .env file as-is.
6. Test sign-in on the public site and create an event. Open its invite in a private window to check guest access.

For subsequent updates, build again, apply any new remote migrations, and deploy. The local database and .env file are ignored by Git.

Looking to add integration with Discord bot and more features yet to come!
