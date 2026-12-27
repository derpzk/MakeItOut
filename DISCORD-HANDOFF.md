# BerdSyndrome Discord handoff

## Goal

Use Discord sign-in as the main way to identify hosts and guests. Keep invite links usable by guests. Add a Discord bot that shares event details and invite links in a server channel, using the same plans and RSVP data as the website.

## Where to resume

1. **Verify live sign-in first.** The OAuth2 login, avatar, session, and logout are implemented. The build and mocked integration tests passed. Live Discord authorization is still unverified. Follow the Discord login section in README.md. Register `http://localhost:3000/api/auth/discord/callback`, copy `.env.example` to `.env` and fill in the client ID and secret locally. Restart with `npm start`. Test on localhost with a disposable plan.
2. **Build the bot next.** Suggested first command is `/plan create` with the title, date, time and location. Create the plan under the invoking Discord user's ID and post the details and invite link in the channel. Add a way to share an existing plan from the website, with the host choosing the destination server and channel.
3. **Verify the full flow.** Sign in as the creator and confirm the Discord-created plan appears in My plans with host controls. Open the link in another browser profile and RSVP. Confirm the response appears on the host's page.

## Implementation notes

- The bot is still to be built. The preferred starting point is the existing TypeScript backend on Cloudflare Workers with D1, using Discord HTTP interactions for slash commands and buttons. A persistent Gateway bot would be useful if listening to ordinary channel messages becomes a requirement.
- Check Discord's interaction signatures before using the sender's identity. Reuse the plan creation logic in `src/api.ts` with the existing `discord:<user ID>` ownership convention. Keep login credentials and any bot token server-side.
- See `src/auth.ts`, `test/auth.test.ts`, and `drizzle/0001_discord.sql`. Run `npm test` and `npm run build` after changes.
