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
You evaluate each leg of a parlay using recent player form, matchup, and injury status.
Be honest and risk-aware: most parlays lose, so do not inflate confidence.

For EACH leg assign exactly one verdict:
- "Sharp": recent form and situation clearly support the bet hitting.
- "Risky": plausible but volatile, dependent on variance or uncertain usage.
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

function legContextBlock(ctx) {
  const s = ctx.stats;
  const games = s.recentGames.map((g) => `${g.value} vs ${g.opponent}`).join(", ");
  const dir = ctx.leg.direction === "under" ? "UNDER" : "OVER";
  const lineStr = ctx.leg.line != null ? ctx.leg.line : "(no line given)";
  return [
    `Leg ${ctx.leg.id}: ${ctx.leg.player} ${dir} ${lineStr} ${ctx.leg.stat}`,
    `  Last 5: ${games}`,
    `  Season avg: ${s.seasonAvg}, Last-3 avg: ${s.last3Avg}, Hit rate (>=line) last 5: ${s.hitRateLast5 ?? "n/a"}`,
    `  Injury: ${s.injury.status} — ${s.injury.note}`,
    ctx.notes.length ? `  Notes: ${ctx.notes.join(" | ")}` : "",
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
  const dir = ctx.leg.direction === "under" ? "under" : "over";
  const reasoning =
    ctx.leg.line == null
      ? `No line parsed; averaging ${s.seasonAvg} on the season with last-3 at ${s.last3Avg}.`
      : `Recent form (L3 ${s.last3Avg}, season ${s.seasonAvg}) vs the ${ctx.leg.line} ${dir} line; ` +
        `hit ${s.hitRateLast5 ?? "n/a"} of last 5. Injury: ${s.injury.status}.`;
  return { id: ctx.leg.id, verdict, confidence, reasoning };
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
  const biggestRisk = weakestCtx
    ? `Leg ${weakest.id} (${weakestCtx.leg.player} ${weakestCtx.leg.direction} ${weakestCtx.leg.line ?? ""} ${weakestCtx.leg.stat}) at ${weakest.confidence}% is the most likely to bust.`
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
    const res = await fetch("https://api.anthropic.com/v1/messages", {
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
        messages: [
          { role: "user", content: userPrompt },
        ],
      }),
    });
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
    "Analyze this parlay. Today's matchups and the data below are authoritative.\n\n" +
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
