/**
 * Parse freeform parlay text into structured legs, sport-aware.
 *
 * Basketball / football / baseball player props:
 *   "LeBron over 25.5 pts + Curry over 4.5 threes"
 *   "Mahomes 2.5+ passing TDs and Kelce over 65.5 receiving yards"
 *
 * Soccer player props + match markets:
 *   "Haaland anytime goalscorer + over 2.5 goals"
 *   "Saka over 1.5 shots on target, both teams to score, Man City to win"
 *
 * Forgiving by design — anything it can't confidently parse is still returned
 * as a leg with rawText so the LLM/mock layer can reason about it.
 */

// Split legs on: comma / semicolon / newline, " and ", or a SPACE-padded "+".
// The "+" must have whitespace on both sides so the "2.5+" / "1+" over notation
// is NOT treated as a leg separator.
const SPLIT_RE = /(?:\s*[,;\n]\s*|\s+and\s+|\s+\+\s+)/i;

// Canonical stat keys mapped from many surface forms. Longer forms win.
const STAT_ALIASES = [
  // --- basketball ---
  { key: "points", forms: ["points", "point", "pts", "pt"] },
  { key: "threes", forms: ["threes", "three", "3pt", "3ptm", "3s", "3pm", "treys", "three pointers", "3 pointers", "3-pointers"] },
  { key: "rebounds", forms: ["rebounds", "rebound", "rebs", "reb", "boards"] },
  { key: "assists", forms: ["assists", "assist", "asts", "ast", "dimes"] },
  { key: "steals", forms: ["steals", "steal", "stls", "stl"] },
  { key: "blocks", forms: ["blocks", "block", "blks", "blk"] },
  { key: "pra", forms: ["pra", "pts+reb+ast", "points rebounds assists"] },
  // --- football ---
  { key: "passing_yards", forms: ["passing yards", "pass yards", "pass yds", "passing yds", "py"] },
  { key: "passing_tds", forms: ["passing tds", "pass tds", "passing touchdowns", "pass td", "ptd"] },
  { key: "rushing_yards", forms: ["rushing yards", "rush yards", "rush yds", "rushing yds"] },
  { key: "receiving_yards", forms: ["receiving yards", "rec yards", "rec yds", "receiving yds"] },
  { key: "receptions", forms: ["receptions", "reception", "recs", "rec", "catches"] },
  { key: "wins", forms: ["wins", "win", "victories"] },
  // --- soccer ---
  { key: "shots_on_target", forms: ["shots on target", "shot on target", "sot", "shots on goal"] },
  { key: "shots", forms: ["shots", "shot"] },
  { key: "passes", forms: ["passes", "completed passes"] },
  { key: "tackles", forms: ["tackles", "tackle"] },
  { key: "goals", forms: ["goals", "goal"] },
  // --- baseball / hockey ---
  { key: "saves", forms: ["saves", "save"] },
  { key: "hits", forms: ["hits", "hit"] },
  { key: "strikeouts", forms: ["strikeouts", "strikeout", "ks", "punchouts"] },
];

const UNDER_FORMS = ["under", "less than", "fewer than", "below"];

function detectStat(text) {
  const lower = text.toLowerCase();
  let best = null;
  for (const { key, forms } of STAT_ALIASES) {
    for (const form of forms) {
      const idx = lower.indexOf(form);
      if (idx === -1) continue;
      if (!best || form.length > best.formLength) {
        best = { key, form, formLength: form.length, idx };
      }
    }
  }
  return best ? { stat: best.key, statForm: best.form } : { stat: "unknown", statForm: null };
}

function detectDirection(text) {
  if (/\b(under|less than|fewer than|below)\b/i.test(text)) return "under";
  if (/\bu\s*\d/i.test(text)) return "under";
  if (/\b(over|more than|greater than|at least)\b/i.test(text)) return "over";
  if (/\bo\s*\d/i.test(text)) return "over";
  if (/\d\s*\+/.test(text)) return "over"; // "2.5+", "1+"
  return "over"; // props default to the over side
}

function detectLine(text) {
  // Prefer the number tied to a direction word, so a digit baked into a team
  // name ("49ers") is never mistaken for the line ("49ers over 11.5" -> 11.5).
  let m =
    text.match(
      /\b(?:over|under|more than|greater than|less than|fewer than|at least|below)\s+(\d+(?:\.\d+)?)/i
    ) ||
    text.match(/\b[ou]\s*(\d+(?:\.\d+)?)/i) ||
    text.match(/(\d+(?:\.\d+)?)\s*\+/); // "2.5+" / "1+"
  if (m) return Number(m[1]);
  // Betting lines are almost always x.5 — grab a decimal if present.
  m = text.match(/\d+\.\d+/);
  if (m) return Number(m[0]);
  // Else the LAST standalone number (avoids leading team-name digits).
  const nums = text.match(/\d+(?:\.\d+)?/g);
  return nums ? Number(nums[nums.length - 1]) : null;
}

function stripToName(text, statForm) {
  let t = text;
  t = t.replace(/\b(over|under|more than|greater than|less than|fewer than|at least|below|anytime|to score|goalscorer|scorer|to win|win|moneyline|ml|both teams to score|btts|clean sheet|draw)\b/gi, " ");
  t = t.replace(/\bo\s*(?=\d)|\bu\s*(?=\d)/gi, " ");
  // Strip betting-line numbers but KEEP digits fused into a name token
  // ("49ers"/"76ers"): remove decimals + "2+" + standalone integers only.
  t = t.replace(/\b\d+\.\d+\+?/g, " "); // decimal lines (11.5, 2.5+)
  t = t.replace(/(?<![\w.])\d+\+?(?![\w])/g, " "); // standalone ints / "2+"
  if (statForm) t = t.replace(new RegExp(statForm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "ig"), " ");
  for (const { forms } of STAT_ALIASES) {
    for (const f of forms) t = t.replace(new RegExp(`\\b${f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "ig"), " ");
  }
  return t.replace(/\s+/g, " ").trim();
}

/**
 * Detect a soccer-style match/player MARKET that doesn't fit the
 * "<player> over <line> <stat>" mold. Returns a leg patch or null.
 */
function detectMarket(chunk) {
  const lower = chunk.toLowerCase();

  // Both teams to score (qualitative market — no per-player stat line)
  if (/\b(both teams to score|btts|gg)\b/.test(lower)) {
    return { market: "btts", player: "Both Teams To Score", stat: null, direction: "yes", line: null };
  }
  // Clean sheet
  if (/\bclean sheet\b/.test(lower)) {
    const team = stripToName(chunk, null) || "Team";
    return { market: "clean_sheet", player: team, stat: null, direction: "yes", line: null };
  }
  // Anytime goalscorer / to score  -> player goals over 0.5
  if (/\b(anytime (goalscorer|scorer)|to score|goalscorer)\b/.test(lower)) {
    const name = stripToName(chunk, null) || "Unknown Player";
    return { market: "anytime_scorer", player: name, stat: "goals", direction: "over", line: 0.5 };
  }
  // Match result / moneyline / draw
  if (/\b(to win|moneyline|\bml\b|draw)\b/.test(lower)) {
    if (/\bdraw\b/.test(lower)) {
      return { market: "result", player: "Draw", stat: null, direction: "yes", line: null };
    }
    const team = stripToName(chunk, null) || "Team";
    return { market: "result", player: team, stat: null, direction: "yes", line: null };
  }
  return null;
}

export function parseParlay(rawText, sport = "auto") {
  if (!rawText || !rawText.trim()) {
    return { legs: [], warnings: ["Empty parlay input."], sport };
  }
  const chunks = rawText.split(SPLIT_RE).map((c) => c.trim()).filter(Boolean);
  const warnings = [];

  const legs = chunks.map((chunk, i) => {
    const base = { id: i + 1, rawText: chunk, sport, market: "player_prop" };

    // 1) Soccer-style markets first (anytime scorer, BTTS, result, clean sheet).
    const market = detectMarket(chunk);
    if (market) return { ...base, ...market };

    // 2) Standard "<player> over <line> <stat>" prop.
    const { stat, statForm } = detectStat(chunk);
    const direction = detectDirection(chunk);
    const line = detectLine(chunk);
    const name = stripToName(chunk, statForm);

    // 3) Soccer match total (e.g. "over 2.5 goals" with no player) -> total_goals.
    if (stat === "goals" && (!name || name.length < 2)) {
      return { ...base, market: "total_goals", player: "Match Total", stat: "total_goals", direction, line };
    }

    const player = name || "Unknown Player";
    if (stat === "unknown") warnings.push(`Leg ${i + 1}: couldn't identify the stat type.`);
    if (line === null) warnings.push(`Leg ${i + 1}: couldn't identify a betting line.`);

    return { ...base, player, stat, direction, line };
  });

  return { legs, warnings, sport };
}
