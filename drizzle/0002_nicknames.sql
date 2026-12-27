CREATE TABLE IF NOT EXISTS discord_nicknames (
  account_id TEXT PRIMARY KEY REFERENCES discord_accounts(id),
  nickname TEXT NOT NULL
);
