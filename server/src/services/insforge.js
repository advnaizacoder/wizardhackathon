/**
 * InsForge integration: model gateway (LLM) + Postgres database (history).
 *
 * Model gateway: POST {apiUrl}/api/ai/chat/completion  (OpenAI-compatible,
 *   routed through OpenRouter). Auth: Bearer <INSFORGE_API_KEY>.
 *   Models use OpenRouter slugs, e.g. "anthropic/claude-sonnet-4.6".
 *   Response shape: { text, tool_calls?, metadata }.
 *
 * Database: native Postgres via the `pg` pool using INSFORGE_DB_URL. We lazily
 *   create the analyses table on first write. Falls back to in-memory if the DB
 *   is unreachable so the History endpoint always works.
 */
import pg from "pg";
import { config, has } from "../config.js";

const memoryHistory = [];

/* ----------------------------- Model gateway ----------------------------- */

/**
 * Call the InsForge model gateway. `messages` is an OpenAI-style array.
 * Returns the assistant text string, or null if unconfigured/failed.
 */
export async function insforgeChat(
  messages,
  { temperature = 0.4, maxTokens = 1024, timeoutMs = 15000 } = {}
) {
  if (!has("insforge") || !config.insforgeApiUrl) return null;
  try {
    // Bound the call so a slow/hung gateway can't stall /api/analyze — on
    // timeout we throw, the catch returns null, and the caller falls back.
    const res = await Promise.race([
      fetch(`${config.insforgeApiUrl}/api/ai/chat/completion`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.keys.insforge}`,
        },
        body: JSON.stringify({
          model: config.insforgeModel,
          messages,
          temperature,
          maxTokens,
        }),
      }),
      new Promise((_, rej) => setTimeout(() => rej(new Error("InsForge timeout")), timeoutMs)),
    ]);
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`InsForge gateway ${res.status} ${body.slice(0, 160)}`);
    }
    const data = await res.json();
    // InsForge returns { text, ... }; tolerate OpenAI-style too.
    return data.text ?? data.choices?.[0]?.message?.content ?? null;
  } catch (e) {
    console.warn("[insforge] chat failed, falling back:", e.message);
    return null;
  }
}

/* ------------------------------- Database -------------------------------- */

let pool = null;
let tableReady = false;
let ensurePromise = null; // single-flight guard against concurrent CREATE TABLE

function getPool() {
  if (!config.keys.insforgeDbUrl) return null;
  if (!pool) {
    // Strip sslmode from the URL (we pass an explicit ssl object) to silence
    // the pg sslmode deprecation warning.
    const connectionString = config.keys.insforgeDbUrl.replace(/[?&]sslmode=[^&]*/i, "");
    pool = new pg.Pool({
      connectionString,
      ssl: { rejectUnauthorized: false },
      max: 3,
      connectionTimeoutMillis: 6000,
      idleTimeoutMillis: 10000,
    });
    pool.on("error", (e) => console.warn("[insforge] pg pool error:", e.message));
  }
  return pool;
}

// Single-flight: even if save + list race, only ONE CREATE TABLE ever runs,
// avoiding the Postgres pg_type unique-violation under concurrent DDL.
function ensureTable(client) {
  if (tableReady) return Promise.resolve();
  if (!ensurePromise) {
    ensurePromise = client
      .query(`
        CREATE TABLE IF NOT EXISTS parlay_analyses (
          id            BIGSERIAL PRIMARY KEY,
          parlay        TEXT NOT NULL,
          overall_conf  INTEGER,
          leg_count     INTEGER,
          engine        TEXT,
          created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
        );
      `)
      .then(() => {
        tableReady = true;
      })
      .catch((e) => {
        ensurePromise = null; // allow a retry on next call
        throw e;
      });
  }
  return ensurePromise;
}

/** Persist one analysis. Uses InsForge Postgres if reachable, else memory. */
export async function saveAnalysis(record) {
  const row = { ...record, createdAt: new Date().toISOString() };
  const p = getPool();
  if (p) {
    let client;
    try {
      client = await p.connect();
      await ensureTable(client);
      await client.query(
        `INSERT INTO parlay_analyses (parlay, overall_conf, leg_count, engine)
         VALUES ($1, $2, $3, $4)`,
        [record.parlay, record.overallConfidence ?? null, record.legCount ?? null, record.engine ?? null]
      );
      return { stored: "insforge-postgres" };
    } catch (e) {
      console.warn("[insforge] save failed, using memory:", e.message);
    } finally {
      client?.release();
    }
  }
  memoryHistory.unshift(row);
  if (memoryHistory.length > 50) memoryHistory.pop();
  return { stored: "memory" };
}

export async function listAnalyses(limit = 20) {
  const p = getPool();
  if (p) {
    let client;
    try {
      client = await p.connect();
      await ensureTable(client);
      const { rows } = await client.query(
        `SELECT id, parlay, overall_conf AS "overallConfidence",
                leg_count AS "legCount", engine, created_at AS "createdAt"
           FROM parlay_analyses ORDER BY created_at DESC LIMIT $1`,
        [limit]
      );
      return rows;
    } catch (e) {
      console.warn("[insforge] list failed, using memory:", e.message);
    } finally {
      client?.release();
    }
  }
  return memoryHistory.slice(0, limit);
}
