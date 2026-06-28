/**
 * LLM-first parlay parser.
 *
 * Turns freeform, sloppy bet text into structured, classified legs using the
 * InsForge model gateway (primary LLM). Handles phrasing the regex parser can't:
 *   "49rs over 11.5 wins"            -> team_total, 49ers, line 11.5 (NOT 49)
 *   "south america beat canada ..."  -> match_outcome / future, qualitative
 *   "messi to bag one"               -> player_prop, goals, anytime scorer
 *
 * Output is validated against a strict schema. On any failure (no LLM key,
 * gateway down, malformed/empty JSON) the caller falls back to the regex
 * `parseParlay`. This module never throws.
 */
import { has } from "../config.js";
import { insforgeChat } from "./insforge.js";

const BET_TYPES = ["player_prop", "team_total", "game_total", "match_outcome", "future", "other"];
const SPORTS = ["basketball", "football", "soccer", "baseball", "hockey", "other"];
const DIRECTIONS = ["over", "under", "yes"];
const ENTITY_TYPES = ["player", "team", "country"];

// New betType vocabulary IS the downstream `market` for LLM legs. The regex
// parser keeps its own finer market strings (btts/result/clean_sheet/...).
const BETTYPE_TO_MARKET = {
  player_prop: "player_prop",
  team_total: "team_total",
  game_total: "game_total",
  match_outcome: "match_outcome",
  future: "future",
  other: "other",
};

// Reverse map so regex-parsed legs also carry a sensible betType in the response.
const MARKET_TO_BETTYPE = {
  player_prop: "player_prop",
  anytime_scorer: "player_prop",
  total_goals: "game_total",
  btts: "match_outcome",
  result: "match_outcome",
  clean_sheet: "match_outcome",
};

// Client sport keys are a subset; baseball/hockey collapse to "other" there.
const CLIENT_SPORTS = new Set(["soccer", "football", "basketball"]);

// Map the LLM's freeform stat phrasing onto the canonical keys that mockData,
// sportsData, and the client STAT_LABEL understand. Longest match wins. Keeps
// illustrative baselines + UI labels sane (e.g. "three-pointers made" -> threes).
const STAT_CANON = [
  ["passing_yards", ["passing yards", "pass yards", "pass yds", "passing yds"]],
  ["passing_tds", ["passing touchdowns", "passing tds", "pass tds", "passing td", "pass td"]],
  ["rushing_yards", ["rushing yards", "rush yards", "rush yds"]],
  ["receiving_yards", ["receiving yards", "rec yards", "rec yds"]],
  ["receptions", ["receptions", "reception", "catches"]],
  ["shots_on_target", ["shots on target", "shots on goal", "sot"]],
  ["threes", ["three-pointers made", "three pointers made", "three pointers", "three pointer", "3-pointers", "3 pointers", "3pm", "threes", "treys"]],
  ["rebounds", ["rebounds", "rebound", "boards", "reb"]],
  ["assists", ["assists", "assist", "dimes", "ast"]],
  ["strikeouts", ["strikeouts", "strikeout", "punchouts"]],
  ["steals", ["steals", "steal"]],
  ["blocks", ["blocks", "block"]],
  ["points", ["points", "point", "pts"]],
  ["tackles", ["tackles", "tackle"]],
  ["passes", ["passes completed", "completed passes", "passes"]],
  ["shots", ["shots", "shot"]],
  ["goals", ["goals", "goal"]],
  ["wins", ["wins", "win", "victories"]],
  ["saves", ["saves", "save"]],
  ["hits", ["hits", "hit"]],
  ["pra", ["points rebounds assists", "pra", "pts+reb+ast"]],
];

function canonicalStat(raw) {
  if (!raw || typeof raw !== "string") return null;
  const lower = raw.toLowerCase().trim();
  if (!lower) return null;
  for (const [key, forms] of STAT_CANON) {
    if (forms.some((f) => lower.includes(f))) return key;
  }
  return lower; // unknown but real phrasing — keep it
}

const SYSTEM_PROMPT = `You are Parlay IQ's bet parser. You convert messy, freeform sports-betting text into structured JSON legs. Bettors type fast, misspell teams, drop words, and mix bet types. Interpret intent generously.

Split the input into individual legs (separated by "+", "and", commas, newlines, etc.). For EACH leg classify it and extract structure.

betType values:
- "player_prop": a single athlete's stat line (points, goals, passing yards, anytime scorer, etc.)
- "team_total": a single team's season/series total (wins, total points for the season, etc.)
- "game_total": combined total for one game (over/under total points or goals in a match)
- "match_outcome": who wins / draws / both-teams-to-score for a SPECIFIC upcoming game
- "future": a season-long or tournament outcome (champion, to make playoffs, World Cup result, etc.)
- "other": anything that fits none of the above

Critical rules:
- The "line" is the betting threshold, NOT a number embedded in a team name. "49rs over 11.5 wins" -> line 11.5 (the 49 in "49rs" is the team name).
- Expand sloppy/abbreviated team & player names to their real names ("49rs" -> "49ers", "messi" -> "Lionel Messi", "south america" stays a region descriptor).
- "to bag one", "to score", "anytime scorer" -> player_prop, stat "goals", direction "over", line 0.5.
- match_outcome / future legs have stat=null, line=null, direction "yes" (or null).
- For each named participant, add an entity. type is "player", "team", or "country". For countries set iso2 to the ISO 3166-1 alpha-2 code (lowercase, e.g. "br" for Brazil, "ca" for Canada). For players and teams leave iso2 as "".
- "subject" is the primary label for the leg: the player name, the team name, or a "<A> vs <B>" matchup string.
- "normalized" is a clean human-readable restatement of the bet.

Return STRICT JSON ONLY, no markdown, matching:
{ "legs": [ {
  "rawText": "<the original chunk for this leg>",
  "betType": "player_prop|team_total|game_total|match_outcome|future|other",
  "sport": "basketball|football|soccer|baseball|hockey|other",
  "subject": "<primary player OR team OR matchup label>",
  "entities": [ { "name": "Haaland", "type": "player|team|country", "sport": "soccer", "iso2": "" } ],
  "stat": "points|wins|goals|... or null",
  "direction": "over|under|yes" or null,
  "line": 11.5,
  "normalized": "49ers over 11.5 regular-season wins"
} ] }`;

/** Tolerantly pull a JSON object out of a model response. Returns object|null. */
function extractJson(raw) {
  if (!raw || typeof raw !== "string") return null;
  let s = raw.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  try {
    return JSON.parse(s);
  } catch {
    const first = s.indexOf("{");
    const last = s.lastIndexOf("}");
    if (first !== -1 && last > first) {
      try {
        return JSON.parse(s.slice(first, last + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function coerceNumberOrNull(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function normalizeEntities(raw, legSport) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((e) => {
      const name = typeof e?.name === "string" ? e.name.trim() : "";
      if (!name) return null;
      const type = ENTITY_TYPES.includes(e?.type) ? e.type : "team";
      const sport = SPORTS.includes(e?.sport) ? e.sport : legSport;
      let iso2 = typeof e?.iso2 === "string" ? e.iso2.trim().toLowerCase() : "";
      // Only countries get a flag code; never invent one for players/teams.
      if (type !== "country" || !/^[a-z]{2}$/.test(iso2)) iso2 = "";
      return { name, type, sport, iso2 };
    })
    .filter(Boolean)
    .slice(0, 6);
}

/** Validate + normalize one LLM leg into the canonical downstream shape. */
function normalizeLLMLeg(raw, i) {
  if (!raw || typeof raw !== "object") return null;
  const betType = BET_TYPES.includes(raw.betType) ? raw.betType : "other";
  const sport = SPORTS.includes(raw.sport) ? raw.sport : "other";
  const rawText = typeof raw.rawText === "string" && raw.rawText.trim() ? raw.rawText.trim() : "";
  const subject =
    typeof raw.subject === "string" && raw.subject.trim() ? raw.subject.trim() : rawText || "Bet";
  const entities = normalizeEntities(raw.entities, sport);
  const stat = canonicalStat(raw.stat);
  const direction = DIRECTIONS.includes(raw.direction) ? raw.direction : null;
  const line = coerceNumberOrNull(raw.line);
  const normalized =
    typeof raw.normalized === "string" && raw.normalized.trim() ? raw.normalized.trim() : subject;

  return {
    id: i + 1,
    rawText: rawText || subject,
    betType,
    sport,
    subject,
    entities,
    stat,
    direction,
    line,
    normalized,
    // --- legacy/compat fields consumed by search.js, verdict.js, client ---
    market: BETTYPE_TO_MARKET[betType] || "other",
    player: subject,
  };
}

/** Pick a single response-level sport from per-leg sports. */
function pickSport(legs, requestedSport) {
  if (requestedSport && requestedSport !== "auto") return requestedSport;
  const counts = {};
  for (const l of legs) {
    const s = CLIENT_SPORTS.has(l.sport) ? l.sport : "other";
    counts[s] = (counts[s] || 0) + 1;
  }
  let best = "auto";
  let bestN = 0;
  for (const [s, n] of Object.entries(counts)) {
    // Prefer a concrete sport over "other" when tied.
    if (n > bestN || (n === bestN && best === "other" && s !== "other")) {
      best = s;
      bestN = n;
    }
  }
  return best === "other" && Object.keys(counts).length > 1 ? "auto" : best;
}

/**
 * Parse `text` with the LLM. Returns { legs, warnings, sport } on success, or
 * `null` if the LLM is unavailable or the output can't be validated (caller
 * then falls back to the regex parser). Never throws.
 */
export async function parseWithLLM(text, requestedSport = "auto") {
  if (!text || !text.trim()) return null;
  if (!has("insforge") && !has("anthropic")) return null; // no LLM configured

  let rawResponse = null;
  try {
    rawResponse = await insforgeChat(
      [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: `Parse this parlay into legs:\n"""${text.trim()}"""` },
      ],
      { temperature: 0, maxTokens: 1200 }
    );
  } catch {
    return null;
  }
  if (!rawResponse) return null;

  const parsed = extractJson(rawResponse);
  if (!parsed || !Array.isArray(parsed.legs) || parsed.legs.length === 0) return null;

  const legs = parsed.legs.map(normalizeLLMLeg).filter(Boolean);
  if (legs.length === 0) return null;
  // Re-id sequentially after any drops so ids stay 1..n and contiguous.
  legs.forEach((l, i) => (l.id = i + 1));

  const warnings = [];
  for (const l of legs) {
    if (l.entities.length === 0) warnings.push(`Leg ${l.id}: no entities identified.`);
  }

  return { legs, warnings, sport: pickSport(legs, requestedSport), parser: "llm" };
}

/**
 * Enrich a regex-parsed leg so it carries the same response fields as an LLM
 * leg (betType + entities). Used on the regex fallback path so /api/analyze
 * always returns a uniform leg shape.
 */
export function enrichRegexLeg(leg) {
  const betType = MARKET_TO_BETTYPE[leg.market] || "other";
  // Best-effort entity from the regex parser's player/team label.
  const entities = [];
  const name = leg.player && leg.player !== "Unknown Player" ? leg.player : "";
  const generic = ["Match Total", "Both Teams To Score", "Draw", "Team"];
  if (name && !generic.includes(name)) {
    const type = leg.market === "player_prop" || leg.market === "anytime_scorer" ? "player" : "team";
    entities.push({ name, type, sport: leg.sport === "auto" ? "other" : leg.sport, iso2: "" });
  }
  return {
    ...leg,
    betType,
    subject: leg.player,
    entities,
    normalized: leg.rawText,
  };
}
