CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, owner TEXT NOT NULL, body TEXT NOT NULL, created TEXT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS responses (event_id TEXT NOT NULL, guest_key TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(event_id,guest_key));
