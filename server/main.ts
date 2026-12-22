// Starts the StockPilot sync API.
//   STOCKPILOT_TOKENS   comma-separated device tokens (24+ characters each), required
//   STOCKPILOT_DB       SQLite file (default ./stockpilot.db)
//   PORT                default 8788
//   STOCKPILOT_ORIGINS  browser origins allowed by CORS (default http://localhost:5173)
import { createApp } from "./app.ts";
import { SqliteStore } from "./sqliteStore.ts";

const tokens = (process.env.STOCKPILOT_TOKENS ?? "").split(",").map((t) => t.trim()).filter(Boolean);
if (!tokens.length) {
  console.error("Set STOCKPILOT_TOKENS, e.g. STOCKPILOT_TOKENS=$(node -e \"console.log(crypto.randomBytes(24).toString('base64url'))\")");
  process.exit(1);
}
const store = new SqliteStore(process.env.STOCKPILOT_DB ?? "stockpilot.db");
const port = Number(process.env.PORT ?? 8788);
const allowedOrigins = (process.env.STOCKPILOT_ORIGINS ?? "http://localhost:5173").split(",").map((s) => s.trim());
createApp({ store, tokens, allowedOrigins }).listen(port, () => console.log(`StockPilot API on http://localhost:${port}`));
