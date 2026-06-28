/**
 * InsForge integration: model gateway (LLM calls) + database (analysis history).
 *
 * Both are optional. With no INSFORGE_API_KEY the gateway is skipped; with no
 * INSFORGE_DB_URL history is kept in an in-memory array so the History endpoint
 * still works during a demo.
 */
import { config, has } from "../config.js";

const memoryHistory = [];

/**
 * Call an LLM through the InsForge model gateway.
 * Returns the raw assistant message string, or null if not configured/failed.
 */
export async function insforgeChat(messages, { json = true } = {}) {
  if (!has("insforge")) return null;
  try {
    const res = await fetch("https://api.insforge.dev/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.keys.insforge}`,
      },
      body: JSON.stringify({
        model: config.llmModel,
        messages,
        temperature: 0.4,
        ...(json ? { response_format: { type: "json_object" } } : {}),
      }),
    });
    if (!res.ok) throw new Error(`InsForge gateway ${res.status}`);
    const data = await res.json();
    return data.choices?.[0]?.message?.content ?? null;
  } catch (e) {
    console.warn("[insforge] chat failed, falling back:", e.message);
    return null;
  }
}

/** Persist one analysis. Uses InsForge DB if configured, else memory. */
export async function saveAnalysis(record) {
  const row = { ...record, createdAt: new Date().toISOString() };
  if (has("insforge") && config.keys.insforgeDbUrl) {
    try {
      const res = await fetch(`${config.keys.insforgeDbUrl.replace(/\/$/, "")}/analyses`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.keys.insforge}`,
        },
        body: JSON.stringify(row),
      });
      if (!res.ok) throw new Error(`InsForge DB ${res.status}`);
      return { stored: "insforge" };
    } catch (e) {
      console.warn("[insforge] save failed, using memory:", e.message);
    }
  }
  memoryHistory.unshift(row);
  if (memoryHistory.length > 50) memoryHistory.pop();
  return { stored: "memory" };
}

export async function listAnalyses(limit = 20) {
  if (has("insforge") && config.keys.insforgeDbUrl) {
    try {
      const res = await fetch(
        `${config.keys.insforgeDbUrl.replace(/\/$/, "")}/analyses?limit=${limit}`,
        { headers: { Authorization: `Bearer ${config.keys.insforge}` } }
      );
      if (res.ok) return await res.json();
    } catch (e) {
      console.warn("[insforge] list failed, using memory:", e.message);
    }
  }
  return memoryHistory.slice(0, limit);
}
