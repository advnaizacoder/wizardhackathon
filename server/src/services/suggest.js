/**
 * Ghost-bet suggestion engine.
 *
 * Hybrid: try a live You.com + InsForge LLM pass to mint a realistic parlay for
 * the chosen sport; on any failure fall back to a curated per-sport bank. Live
 * results are cached in-memory (~5 min) so repeated clicks are instant. Never
 * throws — always resolves to a usable suggestion string.
 */
import { has } from "../config.js";
import { youcomSearch } from "./search.js";
import { insforgeChat } from "./insforge.js";

const SPORTS = ["soccer", "basketball", "football", "other"];

const CURATED = {
  basketball: "LeBron over 25.5 pts + Curry over 4.5 threes",
  football: "Mahomes over 274.5 passing yards + Kelce over 65.5 receiving yards",
  soccer: "Haaland anytime goalscorer + over 2.5 goals + Man City to win",
  other: "LeBron over 25.5 pts + Curry over 4.5 threes",
};

const SPORT_WORD = {
  soccer: "soccer (football)",
  basketball: "NBA basketball",
  football: "NFL football",
  other: "sports",
};

// Bias the model toward leg types our parser actually understands.
const MARKET_HINT = {
  soccer:
    "shots on target, goals, anytime goalscorer, over/under total goals, both teams to score, a team to win, or clean sheet",
  basketball: "points, threes, rebounds, assists, or PRA over/under lines",
  football: "passing yards, rushing yards, receiving yards, receptions, or passing TDs over/under lines",
  other: "common player prop over/under lines",
};

const TTL_MS = 5 * 60 * 1000;
const cache = new Map(); // sport -> { value, ts }

function normalizeSport(sport) {
  const s = (sport || "other").toString().toLowerCase();
  return SPORTS.includes(s) ? s : "other";
}

/** Trim model output down to a single clean bet line, or null if implausible. */
function cleanSuggestion(raw) {
  if (!raw) return null;
  let t = String(raw).trim().split("\n")[0].trim();
  t = t.replace(/^["'`]+|["'`]+$/g, "").trim();
  t = t.replace(/^(parlay|bet|suggestion)\s*[:\-]\s*/i, "").trim();
  if (t.length < 4 || t.length > 160) return null;
  return t;
}

async function tryLive(sport) {
  if (!has("youcom") || !has("insforge")) return null;

  let snippets = "";
  try {
    const r = await youcomSearch(`most popular ${SPORT_WORD[sport]} player prop bets today`, {
      count: 5,
    });
    snippets = (r.citations || [])
      .map((c) => c.snippet)
      .filter(Boolean)
      .slice(0, 5)
      .join(" ");
  } catch {
    snippets = "";
  }
  if (!snippets) return null;

  const system =
    "You output exactly ONE realistic sports parlay as a single line, no quotes, no explanation.";
  const user =
    `Using these notes about today's ${SPORT_WORD[sport]} betting:\n${snippets}\n\n` +
    `Output ONE realistic 2-3 leg ${SPORT_WORD[sport]} parlay as a single line in our format, ` +
    `e.g. "Haaland anytime goalscorer + over 2.5 goals". Join legs with " + ". ` +
    `Only use these leg types: ${MARKET_HINT[sport]}. ` +
    `Output ONLY the bet string — no quotes, no commentary.`;

  const out = await insforgeChat(
    [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    { temperature: 0.7, maxTokens: 80 }
  );
  return cleanSuggestion(out);
}

/**
 * Resolve a suggestion for `sport`. Returns { suggestion, source }.
 */
export async function suggestParlay(sport) {
  const key = normalizeSport(sport);

  const cached = cache.get(key);
  if (cached && Date.now() - cached.ts < TTL_MS) {
    return { suggestion: cached.value, source: "live" };
  }

  let live = null;
  try {
    live = await tryLive(key);
  } catch {
    live = null;
  }
  if (live) {
    cache.set(key, { value: live, ts: Date.now() });
    return { suggestion: live, source: "live" };
  }

  // Curated fallback — instant, no network, no cache needed.
  return { suggestion: CURATED[key] || CURATED.other, source: "curated" };
}
