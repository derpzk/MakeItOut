CREATE TABLE IF NOT EXISTS discord_accounts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  avatar TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS discord_sessions (
  token TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  expires INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS discord_logins (
  state TEXT PRIMARY KEY,
  destination TEXT NOT NULL,
  expires INTEGER NOT NULL
);
