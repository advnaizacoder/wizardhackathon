/**
 * Verdict engine.
 *
 * Produces a strict, validated verdict object per leg and an overall confidence
 * score for the parlay. Three execution paths, in priority order:
 *   1. InsForge model gateway (INSFORGE_API_KEY) — primary; Claude via OpenRouter
 *   2. Claude directly (ANTHROPIC_API_KEY) — fallback if the gateway is down
 *   3. Deterministic mock analyzer (no keys) — computes verdicts from mock stats
 *
 * All three return the SAME schema. The LLM output is validated and, on any
 * malformation, we fall back to the deterministic analyzer for that field so a
 * response is always well-formed.
 */
import { config, has } from "../config.js";
import { insforgeChat } from "./insforge.js";

export const VERDICTS = {
  SHARP: "Sharp", // ✅
  RISKY: "Risky", // ⚠️
  FADE: "Fade", //  ❌
};

const VERDICT_EMOJI = { Sharp: "✅", Risky: "⚠️", Fade: "❌" };

const SYSTEM_PROMPT = `You are Parlay IQ, a sharp, disciplined sports betting analyst.
You evaluate each leg of a parlay. Be honest and risk-aware: most parlays lose, so do not inflate confidence.

Each leg has a bet type — ADAPT your reasoning to it:
- player_prop / game_total / team_total: weigh recent stats vs the line.
- match_outcome / future: do a QUALITATIVE read of team form, recent results, standings, and key player availability. Do NOT invent or cite a per-game stat line; estimate a win/cover probability from form and matchup.

PROVENANCE RULES (critical — never present fabricated numbers as real):
- Stats lines may be labeled "[ILLUSTRATIVE PLACEHOLDER STATS]". If so, treat them as placeholders ONLY: do NOT cite them as real recent performance. Base the verdict on the retrieved Context (notes/sources) and general priors, and phrase reasoning qualitatively.
- Stats labeled "[LIVE STATS]" are real and may be cited directly.
- Never fabricate specific statistics. If you lack real numbers, reason qualitatively and say so.

For EACH leg assign exactly one verdict:
- "Sharp": form and situation clearly support the bet hitting.
- "Risky": plausible but volatile, dependent on variance or uncertainty.
- "Fade": form, injury, or matchup argue against it; lean toward it missing.

Return STRICT JSON ONLY matching this schema:
{
  "legs": [
    {
      "id": <number, matches input leg id>,
      "verdict": "Sharp" | "Risky" | "Fade",
      "confidence": <integer 0-100, probability this leg hits>,
      "reasoning": "<1-2 sentences citing the numbers/injury>"
    }
  ],
  "overall": {
    "summary": "<2-3 sentence plain-English read on the full parlay>",
    "biggestRisk": "<which leg is most likely to bust and why, one sentence>"
  }
}
No markdown, no prose outside the JSON.`;

// Bet types graded qualitatively (no per-game stat line). Covers the LLM
// parser's match_outcome/future AND the regex parser's binary soccer markets.
const QUALITATIVE_BETTYPES = new Set(["match_outcome", "future"]);
const QUALITATIVE_MARKETS = new Set(["btts", "result", "clean_sheet", "match_outcome", "future"]);
const isQualitative = (leg) =>
  QUALITATIVE_BETTYPES.has(leg.betType) || QUALITATIVE_MARKETS.has(leg.market);

const name = (leg) => leg.subject || leg.player || "This bet";

/** Human phrase for a leg (avoids "OVER null btts" gibberish). */
function describeMarket(leg) {
  const dir = leg.direction === "under" ? "UNDER" : "OVER";
  const line = leg.line != null ? leg.line : "(no line given)";
  switch (leg.market) {
    case "btts":
      return "Both Teams To Score — Yes";
    case "clean_sheet":
      return `${name(leg)} to keep a clean sheet`;
    case "result":
      return name(leg) === "Draw" ? "Match to end in a draw" : `${name(leg)} to win the match`;
    case "anytime_scorer":
      return `${name(leg)} to score anytime (goals over ${leg.line})`;
    case "total_goals":
      return `Match total goals ${dir} ${line}`;
  }
  switch (leg.betType) {
    case "match_outcome":
      return leg.normalized || `${name(leg)} — match outcome`;
    case "future":
      return leg.normalized || `${name(leg)} — futures`;
    case "team_total":
      return `${name(leg)} ${dir} ${line} ${leg.stat || "season total"}`;
    case "game_total":
      return `Game total ${dir} ${line} ${leg.stat || "points"}`;
    case "player_prop":
      return `${name(leg)} ${dir} ${line} ${leg.stat || ""}`.trim();
  }
  return leg.normalized || null;
}

function legContextBlock(ctx) {
  const s = ctx.stats;
  const leg = ctx.leg;
  const notes = ctx.notes.length ? `  Context: ${ctx.notes.join(" | ")}` : "";

  // Qualitative market: no meaningful per-stat line/log — describe in words.
  if (isQualitative(leg)) {
    return [
      `Leg ${leg.id} [${leg.betType || leg.market}]: ${describeMarket(leg)}`,
      `  QUALITATIVE read required — grade on team form / standings / availability, NO per-game stat line.`,
      notes,
    ]
      .filter(Boolean)
      .join("\n");
  }

  // Lined markets (player props, totals). Label provenance so the model never
  // cites illustrative placeholders as real.
  const provenance =
    s.dataSource === "live"
      ? "[LIVE STATS — real recent data]"
      : "[ILLUSTRATIVE PLACEHOLDER STATS — do NOT cite as real; reason from Context/priors]";
  const games = (s.recentGames || []).map((g) => `${g.value} vs ${g.opponent}`).join(", ");
  const header = `Leg ${leg.id}: ${describeMarket(leg)} ${provenance}`;

  return [
    header,
    games ? `  Last 5: ${games}` : "  Last 5: (no game log retrieved)",
    `  Season avg: ${s.seasonAvg ?? "n/a"}, Last-3 avg: ${s.last3Avg ?? "n/a"}, Hit rate (>=line) last 5: ${
      s.hitRateLast5 ?? "n/a"
    }`,
    `  Injury: ${s.injury?.status ?? "n/a"} — ${s.injury?.note ?? ""}`,
    notes,
  ]
    .filter(Boolean)
    .join("\n");
}

/* ---------------- Deterministic analyzer (mock / fallback) ---------------- */

function probabilityLegHits(ctx) {
  const { leg, stats } = ctx;
  if (leg.line == null) return 50;
  const ref = stats.last3Avg * 0.6 + stats.seasonAvg * 0.4;
  const spread = Math.max(stats.seasonAvg * 0.22, 1);
  // z = how far the line sits from recent form, in spreads.
  const z = (ref - leg.line) / spread;
  // Logistic squash → probability the OVER hits.
  let pOver = 1 / (1 + Math.exp(-1.25 * z));
  let p = leg.direction === "under" ? 1 - pOver : pOver;
  // Injury penalty: questionable knocks confidence down.
  if (stats.injury.severity === 2) p *= 0.82;
  else if (stats.injury.severity === 1) p *= 0.94;
  return Math.round(Math.max(2, Math.min(98, p * 100)));
}

function verdictFromConfidence(conf) {
  if (conf >= 60) return VERDICTS.SHARP;
  if (conf >= 45) return VERDICTS.RISKY;
  return VERDICTS.FADE;
}

function deterministicLeg(ctx) {
  const confidence = probabilityLegHits(ctx);
  const verdict = verdictFromConfidence(confidence);
  const s = ctx.stats;
  const leg = ctx.leg;
  let reasoning;
  if (isQualitative(leg)) {
    reasoning =
      `${describeMarket(leg)}: qualitative team-form market with no player stat line — ` +
      `graded near even (~${confidence}%) on the available form and matchup signals.`;
  } else if (leg.line == null) {
    const prov = s.dataSource === "live" ? "Season average" : "Illustrative season estimate";
    reasoning = `No line parsed; ${prov.toLowerCase()} ~${s.seasonAvg ?? "n/a"}, last-3 ~${s.last3Avg ?? "n/a"}.`;
  } else {
    const dir = leg.direction === "under" ? "under" : "over";
    const prov = s.dataSource === "live" ? "Recent form" : "Illustrative form estimate";
    reasoning =
      `${prov} (L3 ${s.last3Avg ?? "n/a"}, season ${s.seasonAvg ?? "n/a"}) vs the ${leg.line} ${dir} line; ` +
      `hit ${s.hitRateLast5 ?? "n/a"} of last 5. Injury: ${s.injury?.status ?? "n/a"}.`;
  }
  return { id: leg.id, verdict, confidence, reasoning };
}

function deterministicAnalysis(contexts) {
  const legs = contexts.map(deterministicLeg);
  const overall = combineOverall(legs, contexts);
  return { legs, overall };
}

/* ---------------- Overall combination ---------------- */

function combineOverall(legs, contexts) {
  // Parlay hits only if ALL legs hit → multiply probabilities.
  const product = legs.reduce((acc, l) => acc * (l.confidence / 100), 1);
  const overallConfidence = Math.round(product * 100);
  const sorted = [...legs].sort((a, b) => a.confidence - b.confidence);
  const weakest = sorted[0];
  const weakestCtx = contexts.find((c) => c.leg.id === weakest.id);
  const sharpCount = legs.filter((l) => l.verdict === VERDICTS.SHARP).length;
  const fadeCount = legs.filter((l) => l.verdict === VERDICTS.FADE).length;

  let tone;
  if (overallConfidence >= 35) tone = "live ticket with real equity";
  else if (overallConfidence >= 18) tone = "a longshot — fun but thin";
  else tone = "a lottery ticket; expect it to bust";

  const summary =
    `${legs.length}-leg parlay grades to ~${overallConfidence}% to cash — ${tone}. ` +
    `${sharpCount} sharp, ${fadeCount} fade. ` +
    `The math compounds against you with each leg, so trim the weakest spots.`;
  const weakLabel = weakestCtx
    ? describeMarket(weakestCtx.leg) ||
      `${weakestCtx.leg.player} ${weakestCtx.leg.direction} ${weakestCtx.leg.line ?? ""} ${weakestCtx.leg.stat}`
    : "";
  const biggestRisk = weakestCtx
    ? `Leg ${weakest.id} (${weakLabel}) at ${weakest.confidence}% is the most likely to bust.`
    : `Leg ${weakest.id} is the most likely to bust.`;

  return { summary, biggestRisk, overallConfidence };
}

/* ---------------- LLM path + validation ---------------- */

/**
 * Tolerantly extract a JSON object from a model response that may be wrapped in
 * ```json fences or surrounded by prose. Returns the parsed object or null.
 */
function extractJson(raw) {
  if (!raw || typeof raw !== "string") return null;
  // Strip code fences.
  let s = raw.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  try {
    return JSON.parse(s);
  } catch {
    // Fall back to the outermost {...} span.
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

function validateLegs(parsed, contexts) {
  if (!parsed || !Array.isArray(parsed.legs)) return null;
  const byId = new Map(parsed.legs.map((l) => [Number(l.id), l]));
  const legs = contexts.map((ctx) => {
    const raw = byId.get(ctx.leg.id);
    const fallback = deterministicLeg(ctx);
    if (!raw) return fallback;
    const verdict = [VERDICTS.SHARP, VERDICTS.RISKY, VERDICTS.FADE].includes(raw.verdict)
      ? raw.verdict
      : fallback.verdict;
    let confidence = Number(raw.confidence);
    if (!Number.isFinite(confidence) || confidence < 0 || confidence > 100)
      confidence = fallback.confidence;
    const reasoning =
      typeof raw.reasoning === "string" && raw.reasoning.trim()
        ? raw.reasoning.trim()
        : fallback.reasoning;
    return { id: ctx.leg.id, verdict, confidence: Math.round(confidence), reasoning };
  });
  return legs;
}

async function callClaude(userPrompt) {
  if (!has("anthropic")) return null;
  try {
    // Bounded so an unresponsive Claude API can't stall the request — on
    // timeout the catch returns null and we fall back to the mock analyzer.
    const res = await Promise.race([
      fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": config.keys.anthropic,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: config.llmModel,
          max_tokens: 1024,
          system: SYSTEM_PROMPT,
          messages: [{ role: "user", content: userPrompt }],
        }),
      }),
      new Promise((_, rej) => setTimeout(() => rej(new Error("Claude timeout")), 15000)),
    ]);
    if (!res.ok) throw new Error(`Claude ${res.status}`);
    const data = await res.json();
    return data.content?.[0]?.text ?? null;
  } catch (e) {
    console.warn("[verdict] Claude failed, falling back:", e.message);
    return null;
  }
}

/**
 * Main entry. Returns { legs, overall, engine } where engine indicates which
 * path produced the result.
 */
export async function analyzeParlay(contexts) {
  const userPrompt =
    "Analyze this parlay. Use the retrieved Context as your authoritative source.\n" +
    "Stats marked [ILLUSTRATIVE PLACEHOLDER STATS] are NOT real — do not cite them as recent performance; " +
    "reason from Context/priors instead. Stats marked [LIVE STATS] are real. Adapt to each leg's bet type.\n\n" +
    contexts.map(legContextBlock).join("\n\n");

  let engine = "mock";
  let raw = null;

  // Priority: InsForge model gateway (sponsor + funded) → direct Claude → mock.
  if (has("insforge")) {
    raw = await insforgeChat([
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: userPrompt },
    ]);
    if (raw) engine = "insforge";
  }
  if (!raw && has("anthropic")) {
    raw = await callClaude(userPrompt);
    if (raw) engine = "claude";
  }

  if (raw) {
    const parsed = extractJson(raw);
    const legs = validateLegs(parsed, contexts);
    if (legs) {
      const overall = combineOverall(legs, contexts);
      // Prefer the model's narrative if present and sane.
      if (parsed?.overall?.summary) overall.summary = String(parsed.overall.summary);
      if (parsed?.overall?.biggestRisk) overall.biggestRisk = String(parsed.overall.biggestRisk);
      return decorate({ legs, overall, engine });
    }
  }

  // Deterministic fallback.
  return decorate({ ...deterministicAnalysis(contexts), engine: "mock" });
}

function decorate(result) {
  result.legs = result.legs.map((l) => ({ ...l, emoji: VERDICT_EMOJI[l.verdict] || "" }));
  return result;
}
