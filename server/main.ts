// Starts the StockPilot API.
//   STOCKPILOT_DB               SQLite file (default ./stockpilot.db); older databases are migrated on start
//   PORT                        default 8788
//   STOCKPILOT_ORIGINS          browser origins allowed by CORS (default http://localhost:5173)
//   STOCKPILOT_ADMIN_EMAIL      \  create the first administrator when the database has no users;
//   STOCKPILOT_ADMIN_PASSWORD   /  the password needs at least 10 characters
import { AuthService } from "../src/auth/auth.ts";
import { createApp } from "./app.ts";
import { nodeCrypto } from "./crypto.ts";
import { SqliteStore } from "./sqliteStore.ts";

const store = new SqliteStore(process.env.STOCKPILOT_DB ?? "stockpilot.db");
const auth = new AuthService(store, nodeCrypto);

if (store.listUsers().length === 0) {
  const email = process.env.STOCKPILOT_ADMIN_EMAIL;
  const password = process.env.STOCKPILOT_ADMIN_PASSWORD;
  if (!email || !password) {
    console.error("No users yet. Set STOCKPILOT_ADMIN_EMAIL and STOCKPILOT_ADMIN_PASSWORD to create the first administrator.");
    process.exit(1);
  }
  auth.createUser("bootstrap", { email, password, name: process.env.STOCKPILOT_ADMIN_NAME ?? "Administrator", role: "admin" });
  console.log(`Created administrator ${email}.`);
}

const port = Number(process.env.PORT ?? 8788);
const allowedOrigins = (process.env.STOCKPILOT_ORIGINS ?? "http://localhost:5173").split(",").map((s) => s.trim());
createApp({ store, auth, allowedOrigins }).listen(port, () => console.log(`StockPilot API on http://localhost:${port}`));
