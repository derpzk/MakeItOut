import type { DatabaseSync } from "node:sqlite";
import type { Database } from "./api.js";

// Adapt Node's synchronous SQLite statements to the async D1 interface.
// The server and integration test use the same adapter.
export function sqliteDatabase(sqlite: DatabaseSync): Database {
  return {
    prepare(sql) {
      return {
        bind(...args) {
          const statement = sqlite.prepare(sql);
          return {
            first: async <T>() =>
              (statement.get(...args) as T | undefined) ?? null,
            all: async <T>() => ({ results: statement.all(...args) as T[] }),
            run: async () => statement.run(...args),
          };
        },
      };
    },
    async batch(statements) {
      sqlite.exec("BEGIN");
      try {
        for (const statement of statements) await statement.run();
        sqlite.exec("COMMIT");
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
