import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Load .env from repo root so a single file serves client + server.
dotenv.config({ path: path.resolve(__dirname, "../../.env") });
// Also allow a server-local .env to override.
dotenv.config({ path: path.resolve(__dirname, "../.env") });

const clean = (v) => (typeof v === "string" ? v.trim() : v);

export const config = {
  port: Number(process.env.PORT) || 3001,
  clientOrigin: clean(process.env.CLIENT_ORIGIN) || "http://localhost:5173",
  llmModel: clean(process.env.LLM_MODEL) || "gpt-4o-mini",
  keys: {
    youcom: clean(process.env.YOUCOM_API_KEY) || "",
    tavily: clean(process.env.TAVILY_API_KEY) || "",
    insforge: clean(process.env.INSFORGE_API_KEY) || "",
    insforgeDbUrl: clean(process.env.INSFORGE_DB_URL) || "",
    openai: clean(process.env.OPENAI_API_KEY) || "",
  },
};

export const has = (key) => Boolean(config.keys[key]);

/** Snapshot of which integrations are live vs. mocked. */
export function integrationStatus() {
  return {
    youcom: has("youcom") ? "live" : "mock",
    tavily: has("tavily") ? "live" : "mock",
    insforge: has("insforge") ? "live" : "mock",
    llm: has("openai") || has("insforge") ? "live" : "mock",
  };
}
