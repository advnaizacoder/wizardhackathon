import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Load .env from repo root so a single file serves client + server.
dotenv.config({ path: path.resolve(__dirname, "../../.env") });
// Also allow a server-local .env to override.
dotenv.config({ path: path.resolve(__dirname, "../.env") });

const clean = (v) => (typeof v === "string" ? v.trim() : v);

// Derive the InsForge app/API base URL from the Postgres URL if not given.
// e.g. ...@u24mpnyr.us-east.database.insforge.app:5432/...  ->
//      https://u24mpnyr.us-east.insforge.app
function deriveInsforgeApiUrl() {
  const explicit = clean(process.env.INSFORGE_API_URL);
  if (explicit) return explicit.replace(/\/$/, "");
  const dbUrl = clean(process.env.INSFORGE_DB_URL) || "";
  const m = dbUrl.match(/@([^:/]+)\.database\.insforge\.app/i);
  if (m) return `https://${m[1]}.insforge.app`;
  return "";
}

export const config = {
  port: Number(process.env.PORT) || 3001,
  clientOrigin: clean(process.env.CLIENT_ORIGIN) || "http://localhost:5173",
  // Direct-Anthropic model id (used only on the direct-Claude fallback path).
  llmModel: clean(process.env.LLM_MODEL) || "claude-sonnet-4-6",
  // InsForge model gateway uses OpenRouter-style slugs (e.g. anthropic/claude-sonnet-4.6).
  insforgeModel: clean(process.env.INSFORGE_MODEL) || "anthropic/claude-sonnet-4.6",
  insforgeApiUrl: deriveInsforgeApiUrl(),
  keys: {
    youcom: clean(process.env.YOUCOM_API_KEY) || "",
    tavily: clean(process.env.TAVILY_API_KEY) || "",
    insforge: clean(process.env.INSFORGE_API_KEY) || "",
    insforgeDbUrl: clean(process.env.INSFORGE_DB_URL) || "",
    anthropic: clean(process.env.ANTHROPIC_API_KEY) || "",
    sportsdata: clean(process.env.SPORTSDATA_API_KEY) || "",
  },
};

export const has = (key) => Boolean(config.keys[key]);

/** Snapshot of which integrations are live vs. mocked. */
export function integrationStatus() {
  return {
    youcom: has("youcom") ? "live" : "mock",
    tavily: has("tavily") ? "live" : "mock",
    insforge: has("insforge") ? "live" : "mock",
    llm: has("anthropic") || has("insforge") ? "live" : "mock",
    sportsdata: has("sportsdata") ? "live" : "mock",
  };
}
