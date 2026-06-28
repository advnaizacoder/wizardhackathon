import express from "express";
import cors from "cors";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config, integrationStatus } from "./config.js";
import { parseParlay } from "./services/parser.js";
import { parseWithLLM, enrichRegexLeg } from "./services/llmParser.js";
import { researchParlay } from "./services/search.js";
import { analyzeParlay } from "./services/verdict.js";
import { resolveMedia } from "./services/media.js";
import { saveAnalysis, listAnalyses } from "./services/insforge.js";
import { suggestParlay } from "./services/suggest.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();

app.use(cors({ origin: config.clientOrigin === "*" ? true : config.clientOrigin }));
app.use(express.json({ limit: "256kb" }));

// --- Health / integration status (drives the "MOCK MODE" banner) ---
app.get("/api/health", (_req, res) => {
  res.json({ ok: true, integrations: integrationStatus() });
});

// --- Core: analyze a parlay ---
app.post("/api/analyze", async (req, res) => {
  try {
    const text = (req.body?.parlay ?? "").toString();
    const sport = (req.body?.sport ?? "auto").toString();
    if (!text.trim()) {
      return res.status(400).json({ error: "Provide a parlay in the `parlay` field." });
    }

    // Parse: LLM-first (handles sloppy/any-bet-type input), regex fallback.
    let parsed = await parseWithLLM(text, sport);
    let parserUsed = "llm";
    if (!parsed || !parsed.legs?.length) {
      const rx = parseParlay(text, sport);
      parsed = { ...rx, legs: rx.legs.map(enrichRegexLeg) };
      parserUsed = "regex";
    }
    const { legs, warnings, sport: parsedSport } = parsed;
    if (legs.length === 0) {
      return res.status(422).json({ error: "Couldn't parse any legs from that input.", warnings });
    }

    // Research recent form + resolve entity media (photos/flags) in parallel.
    const allEntities = legs.flatMap((l) => l.entities || []);
    const [contexts, mediaList] = await Promise.all([
      researchParlay(legs, parsedSport),
      resolveMedia(allEntities),
    ]);
    const mediaByKey = new Map(
      mediaList.map((m) => [`${m.type}:${(m.name || "").toLowerCase()}`, m])
    );
    const mediaForLeg = (leg) =>
      (leg.entities || []).map(
        (e) =>
          mediaByKey.get(`${e.type}:${(e.name || "").toLowerCase()}`) || {
            name: e.name,
            type: e.type,
            imageUrl: null,
          }
      );

    const analysis = await analyzeParlay(contexts);

    // Merge parsed leg metadata + research into the verdict legs for the UI.
    const legsOut = analysis.legs.map((v) => {
      const ctx = contexts.find((c) => c.leg.id === v.id);
      const leg = ctx?.leg ?? {};
      return {
        ...v,
        player: leg.player,
        subject: leg.subject,
        betType: leg.betType,
        market: leg.market,
        sport: leg.sport,
        stat: leg.stat,
        direction: leg.direction,
        line: leg.line,
        normalized: leg.normalized,
        rawText: leg.rawText,
        entities: leg.entities ?? [],
        media: mediaForLeg(leg),
        stats: ctx?.stats,
        dataSource: ctx?.stats?.dataSource ?? "illustrative",
        sources: ctx?.sources ?? [],
        providers: ctx?.providers,
      };
    });

    const response = {
      parlay: text,
      sport: parsedSport,
      parser: parserUsed,
      legs: legsOut,
      overall: analysis.overall,
      engine: analysis.engine,
      integrations: integrationStatus(),
      warnings,
      analyzedAt: new Date().toISOString(),
    };

    // Persist (InsForge DB or memory) — non-blocking for the response.
    saveAnalysis({
      parlay: text,
      overallConfidence: analysis.overall.overallConfidence,
      legCount: legsOut.length,
      engine: analysis.engine,
    }).catch(() => {});

    res.json(response);
  } catch (err) {
    console.error("[/api/analyze] error:", err);
    res.status(500).json({ error: "Analysis failed.", detail: err.message });
  }
});

// --- Ghost-bet suggestion (hybrid live + curated, cached) ---
app.get("/api/suggest", async (req, res) => {
  try {
    const out = await suggestParlay(req.query.sport);
    res.json(out);
  } catch (err) {
    // Never fail the UI — fall back to a safe curated default.
    console.warn("[/api/suggest] error:", err.message);
    res.json({ suggestion: "LeBron over 25.5 pts + Curry over 4.5 threes", source: "curated" });
  }
});

// --- History ---
app.get("/api/history", async (_req, res) => {
  try {
    res.json({ history: await listAnalyses(20) });
  } catch (err) {
    res.status(500).json({ error: "Couldn't load history.", detail: err.message });
  }
});

// --- Serve built frontend in production (single-service Replit deploy) ---
const clientDist = path.resolve(__dirname, "../../client/dist");
app.use(express.static(clientDist));
app.get("*", (req, res, next) => {
  if (req.path.startsWith("/api/")) return next();
  res.sendFile(path.join(clientDist, "index.html"), (err) => {
    if (err) next();
  });
});

app.listen(config.port, () => {
  const s = integrationStatus();
  console.log(`\n  Parlay IQ API → http://localhost:${config.port}`);
  console.log(
    `  Integrations: youcom=${s.youcom} tavily=${s.tavily} insforge=${s.insforge} llm=${s.llm} sportsdata=${s.sportsdata}`
  );
  if (Object.values(s).every((v) => v === "mock")) {
    console.log("  ⚡ Running in full MOCK MODE — add API keys to .env to go live.\n");
  } else {
    console.log("");
  }
});
