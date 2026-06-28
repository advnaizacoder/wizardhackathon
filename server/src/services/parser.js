/**
 * Parse freeform parlay text into structured legs.
 *
 * Handles inputs like:
 *   "LeBron over 25.5 pts + Curry over 4.5 threes"
 *   "Tatum o27.5 points, Giannis under 11.5 rebounds"
 *   "Mahomes 2.5+ passing TDs and Kelce over 65.5 receiving yards"
 *
 * This is intentionally forgiving — anything it can't confidently parse is
 * still returned as a leg with rawText so the LLM/mock layer can reason about it.
 */

// Split legs on: comma / semicolon / newline, " and ", or a SPACE-padded "+".
// The "+" must have whitespace on both sides so the "2.5+" over notation
// (e.g. "Mahomes 2.5+ passing TDs") is NOT treated as a leg separator.
const SPLIT_RE = /(?:\s*[,;\n]\s*|\s+and\s+|\s+\+\s+)/i;

// Canonical stat keys mapped from many surface forms.
const STAT_ALIASES = [
  { key: "points", forms: ["points", "point", "pts", "pt"] },
  { key: "threes", forms: ["threes", "three", "3pt", "3ptm", "3s", "3pm", "treys", "three pointers", "3 pointers", "3-pointers"] },
  { key: "rebounds", forms: ["rebounds", "rebound", "rebs", "reb", "boards"] },
  { key: "assists", forms: ["assists", "assist", "asts", "ast", "dimes"] },
  { key: "steals", forms: ["steals", "steal", "stls", "stl"] },
  { key: "blocks", forms: ["blocks", "block", "blks", "blk"] },
  { key: "passing_yards", forms: ["passing yards", "pass yards", "pass yds", "passing yds", "py"] },
  { key: "passing_tds", forms: ["passing tds", "pass tds", "passing touchdowns", "pass td", "ptd"] },
  { key: "rushing_yards", forms: ["rushing yards", "rush yards", "rush yds", "rushing yds"] },
  { key: "receiving_yards", forms: ["receiving yards", "rec yards", "rec yds", "receiving yds"] },
  { key: "receptions", forms: ["receptions", "reception", "recs", "rec", "catches"] },
  { key: "goals", forms: ["goals", "goal"] },
  { key: "saves", forms: ["saves", "save"] },
  { key: "hits", forms: ["hits", "hit"] },
  { key: "strikeouts", forms: ["strikeouts", "strikeout", "ks", "punchouts"] },
  { key: "pra", forms: ["pra", "pts+reb+ast", "points rebounds assists"] },
];

const OVER_FORMS = ["over", "o", "more than", "greater than", "at least", "+"];
const UNDER_FORMS = ["under", "u", "less than", "fewer than", "below"];

function detectStat(text) {
  const lower = text.toLowerCase();
  let best = null;
  for (const { key, forms } of STAT_ALIASES) {
    for (const form of forms) {
      const idx = lower.indexOf(form);
      if (idx === -1) continue;
      // Prefer the longest matched form to avoid "pt" matching inside "points".
      if (!best || form.length > best.formLength) {
        best = { key, form, formLength: form.length, idx };
      }
    }
  }
  return best ? { stat: best.key, statForm: best.form } : { stat: "unknown", statForm: null };
}

function detectDirection(text) {
  const lower = ` ${text.toLowerCase()} `;
  for (const f of UNDER_FORMS) {
    if (lower.includes(` ${f} `) || lower.includes(`${f}`)) {
      // crude but effective: explicit "under"/"u<number>"
      if (new RegExp(`\\b${f}\\b`, "i").test(text) || new RegExp(`\\bu\\s*\\d`, "i").test(text)) return "under";
    }
  }
  if (/\b(over|more than|greater than|at least)\b/i.test(text)) return "over";
  if (/\bo\s*\d/i.test(text)) return "over";
  if (/\d\s*\+/.test(text)) return "over"; // "2.5+ TDs"
  if (/\bunder\b|\bu\s*\d|\bless than\b|\bbelow\b/i.test(text)) return "under";
  return "over"; // sportsbooks default most player props to over phrasing
}

function detectLine(text) {
  const m = text.match(/(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) : null;
}

function detectPlayer(text, statForm) {
  let t = text;
  // Strip the numeric line and surrounding direction words to isolate a name.
  t = t.replace(/\b(over|under|more than|greater than|less than|fewer than|at least|below)\b/gi, " ");
  t = t.replace(/\bo\s*(?=\d)|\bu\s*(?=\d)/gi, " ");
  t = t.replace(/\d+(?:\.\d+)?\s*\+?/g, " ");
  if (statForm) t = t.replace(new RegExp(statForm, "ig"), " ");
  // Remove leftover stat words generally.
  for (const { forms } of STAT_ALIASES) {
    for (const f of forms) t = t.replace(new RegExp(`\\b${f}\\b`, "ig"), " ");
  }
  t = t.replace(/\s+/g, " ").trim();
  // Take leading capitalized-ish token(s); fall back to first 1-3 words.
  const words = t.split(" ").filter(Boolean);
  const name = words.slice(0, 3).join(" ").trim();
  return name || "Unknown Player";
}

export function parseParlay(rawText) {
  if (!rawText || !rawText.trim()) {
    return { legs: [], warnings: ["Empty parlay input."] };
  }
  const chunks = rawText.split(SPLIT_RE).map((c) => c.trim()).filter(Boolean);
  const warnings = [];
  const legs = chunks.map((chunk, i) => {
    const { stat, statForm } = detectStat(chunk);
    const direction = detectDirection(chunk);
    const line = detectLine(chunk);
    const player = detectPlayer(chunk, statForm);
    if (stat === "unknown") warnings.push(`Leg ${i + 1}: couldn't identify the stat type.`);
    if (line === null) warnings.push(`Leg ${i + 1}: couldn't identify a betting line.`);
    return {
      id: i + 1,
      rawText: chunk,
      player,
      stat,
      direction,
      line,
    };
  });
  return { legs, warnings };
}
