/**
 * Research layer: gathers recent-form context + injury intel for a leg.
 *
 * Live path: You.com Smart Search (stats/news) + Tavily (injury reports/extract).
 * Mock path: deterministic mockPlayerData + synthesized snippets.
 *
 * Either provider can be live or mocked independently. The returned shape is
 * identical in both cases so the verdict engine never branches on source.
 */
import { config, has } from "../config.js";
import { mockPlayerData } from "./mockData.js";
import { fetchSportsStats } from "./sportsData.js";

const STAT_LABEL = {
  points: "points",
  threes: "3-pointers made",
  rebounds: "rebounds",
  assists: "assists",
  steals: "steals",
  blocks: "blocks",
  passing_yards: "passing yards",
  passing_tds: "passing touchdowns",
  rushing_yards: "rushing yards",
  receiving_yards: "receiving yards",
  receptions: "receptions",
  goals: "goals",
  saves: "saves",
  hits: "hits",
  strikeouts: "strikeouts",
  pra: "points+rebounds+assists",
  // soccer
  shots: "shots",
  shots_on_target: "shots on target",
  passes: "passes completed",
  tackles: "tackles",
  total_goals: "total match goals",
  btts: "both teams to score",
  result: "match result",
  clean_sheet: "clean sheet",
  anytime_scorer: "goals",
  unknown: "stat",
};

// Bias You.com toward real stat sites per sport (comma-separated include_domains).
const SPORT_DOMAINS = {
  soccer: "fotmob.com,sofascore.com,whoscored.com,fifa.com,espn.com",
  basketball: "espn.com,basketball-reference.com,nba.com",
  football: "espn.com,pro-football-reference.com,nfl.com",
  // auto / other → no domain filter
};

// Bet types graded on qualitative team form, NOT a per-game stat line.
const QUALITATIVE_BETTYPES = new Set(["match_outcome", "future"]);
const QUALITATIVE_MARKETS = new Set(["btts", "result", "clean_sheet", "match_outcome", "future"]);
function isQualitative(leg) {
  return QUALITATIVE_BETTYPES.has(leg.betType) || QUALITATIVE_MARKETS.has(leg.market);
}

// A leg about one athlete whose injury/availability is meaningful.
function hasRealPlayer(leg) {
  return leg.betType === "player_prop" || leg.market === "player_prop" || leg.market === "anytime_scorer";
}

/** Minimal stats backbone for qualitative legs — no fabricated numbers. */
function qualitativeStats(leg) {
  return {
    player: leg.subject || leg.player,
    stat: null, // qualitative legs have no per-game stat line
    line: typeof leg.line === "number" ? leg.line : null,
    seasonAvg: null,
    last3Avg: null,
    recentGames: [],
    hitRateLast5: null,
    injury: { status: "n/a", note: "Team-form market — no single-player injury line.", severity: 0 },
    source: "qualitative",
    qualitative: true,
    dataSource: "illustrative",
  };
}

function timeout(ms) {
  return new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms));
}

export async function youcomSearch(query, { freshness = "month", count = 5, includeDomains = null } = {}) {
  // You.com Search API: GET https://ydc-index.io/v1/search  (X-API-Key header).
  // Returns { results: { web: [{url,title,description,snippets[]}], news: [...] } }.
  let url =
    `https://ydc-index.io/v1/search?query=${encodeURIComponent(query)}` +
    `&count=${count}&freshness=${freshness}`;
  if (includeDomains) url += `&include_domains=${encodeURIComponent(includeDomains)}`;
  const res = await Promise.race([
    fetch(url, { headers: { "X-API-Key": config.keys.youcom } }),
    timeout(12000),
  ]);
  if (!res.ok) throw new Error(`You.com ${res.status}`);
  const data = await res.json();
  const web = data.results?.web ?? [];
  const news = data.results?.news ?? [];
  const cites = [...web, ...news].slice(0, 5).map((c) => ({
    title: c.title || "",
    url: c.url || "",
    snippet: (c.snippets && c.snippets[0]) || c.description || "",
  }));
  // Build a short synthesized "answer" from the top snippets for the LLM.
  const answer = cites
    .map((c) => c.snippet)
    .filter(Boolean)
    .slice(0, 3)
    .join(" ");
  return { answer, citations: cites };
}

async function tavilySearch(query) {
  const res = await Promise.race([
    fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: config.keys.tavily,
        query,
        search_depth: "basic",
        max_results: 5,
        include_answer: true,
      }),
    }),
    timeout(12000),
  ]);
  if (!res.ok) throw new Error(`Tavily ${res.status}`);
  const data = await res.json();
  const results = (data.results || []).slice(0, 5).map((r) => ({
    title: r.title || "",
    url: r.url || "",
    snippet: r.content || "",
  }));
  return { answer: data.answer || "", results };
}

function mockSnippets(player, statLabel, data) {
  const games = data.recentGames
    .map((g) => `${g.value} vs ${g.opponent} (${g.daysAgo}d ago)`)
    .join(", ");
  return [
    {
      title: `${player} recent ${statLabel} — last 5 games`,
      url: "https://mock.parlayiq/stats",
      snippet: `${player} last 5 in ${statLabel}: ${games}. Season avg ${data.seasonAvg}, last-3 avg ${data.last3Avg}.`,
    },
    {
      title: `${player} injury status`,
      url: "https://mock.parlayiq/injuries",
      snippet: `${data.injury.status}: ${data.injury.note}`,
    },
  ];
}

/**
 * Build a sport- and bet-type-aware research query for You.com, using the
 * entity names the parser extracted. Qualitative bets ask about team form,
 * fixtures, and standings — NOT player props.
 */
function buildStatsQuery(leg, statLabel, sport) {
  const subject = leg.subject || leg.player;
  const entityNames = (leg.entities || []).map((e) => e.name).filter(Boolean).join(" vs ");
  const who = entityNames || subject;

  // New betType vocabulary (LLM parser) first.
  switch (leg.betType) {
    case "future":
      return `${who} ${leg.rawText} latest standings form outlook odds tournament`;
    case "match_outcome":
      return `${who} recent form results head to head next match preview ${leg.rawText}`;
    case "team_total":
      return `${who} ${statLabel} season total this year standings record`;
    case "game_total":
      return `${who} ${statLabel} recent scoring totals over under trend`;
    default:
      break;
  }
  // Regex-parser markets.
  switch (leg.market) {
    case "total_goals":
      return `${leg.rawText} match total goals over under recent scoring form`;
    case "btts":
      return `${leg.rawText} both teams to score recent form trends`;
    case "result":
      return `${subject} recent results form win draw ${leg.rawText}`;
    case "clean_sheet":
      return `${subject} clean sheet defensive record recent matches`;
    case "anytime_scorer":
      return `${subject} goals scored last 5 matches scoring form anytime scorer`;
    default:
      if (sport === "soccer") return `${subject} ${statLabel} last 5 matches form`;
      if (sport === "football") return `${subject} ${statLabel} last 5 games stats matchup`;
      return `${subject} ${statLabel} last 5 games stats and matchup tonight`;
  }
}

/**
 * Returns research context for one leg, merging stats + injury sources.
 * `sport` biases the You.com query + domain filter; never throws.
 */
export async function researchLeg(leg, sport = "auto") {
  const statLabel = STAT_LABEL[leg.stat] || leg.stat;
  const effSport = sport && sport !== "auto" ? sport : leg.sport || "auto";
  const qualitative = isQualitative(leg);

  // --- Stats backbone: qualitative (none) → live sports API → illustrative mock ---
  let stats;
  let statsProvider = "illustrative";
  if (qualitative) {
    stats = qualitativeStats(leg);
    statsProvider = "qualitative";
  } else {
    const live = await fetchSportsStats(leg, effSport);
    if (live) {
      stats = live; // dataSource: "live"
      statsProvider = "live";
    } else {
      stats = mockPlayerData(leg.subject || leg.player, leg.stat, leg.line); // dataSource: "illustrative"
    }
  }

  const context = {
    leg,
    stats,
    sources: [],
    providers: { youcom: "mock", tavily: "mock", sportsdata: statsProvider },
    notes: [],
  };
  if (stats.note) context.notes.push(`Sports data: ${stats.note}`);

  const domains = SPORT_DOMAINS[effSport] || null;

  // --- You.com: recent stats / form / matchup (domain-biased, with retry) ---
  if (has("youcom")) {
    const q = buildStatsQuery(leg, statLabel, effSport);
    const apply = (r) => {
      context.providers.youcom = "live";
      if (r.answer) context.notes.push(`You.com: ${r.answer}`);
      context.sources.push(...r.citations);
    };
    try {
      let r = await youcomSearch(q, { includeDomains: domains });
      // Domain-filtered search returned nothing useful → retry once unfiltered.
      if (domains && !r.answer && (!r.citations || r.citations.length === 0)) {
        r = await youcomSearch(q, {});
      }
      apply(r);
    } catch (e) {
      // Filtered request errored → one unfiltered attempt before giving up to mock.
      let recovered = false;
      if (domains) {
        try {
          apply(await youcomSearch(q, {}));
          recovered = true;
        } catch {
          /* fall through to mock */
        }
      }
      if (!recovered) {
        context.providers.youcom = "mock-fallback";
        context.notes.push(`You.com unavailable (${e.message}); using mock stats.`);
      }
    }
  }

  // --- Tavily: injury reports / news (only for real-player props) ---
  if (has("tavily") && hasRealPlayer(leg) && !qualitative) {
    const subject = leg.subject || leg.player;
    try {
      const q =
        effSport === "soccer"
          ? `${subject} team news availability injury today`
          : `${subject} injury report status today`;
      const r = await tavilySearch(q);
      context.providers.tavily = "live";
      if (r.answer) context.notes.push(`Tavily: ${r.answer}`);
      context.sources.push(...r.results);
    } catch (e) {
      context.providers.tavily = "mock-fallback";
      context.notes.push(`Tavily unavailable (${e.message}); using mock injury data.`);
    }
  }

  // Fill source list with mock snippets when nothing live came back. Only for
  // legs that actually have a numeric stat backbone (skip qualitative legs).
  if (context.sources.length === 0) {
    if (!qualitative && Array.isArray(stats.recentGames) && stats.recentGames.length) {
      context.sources = mockSnippets(leg.subject || leg.player, statLabel, stats);
    } else if (qualitative) {
      context.notes.push(
        `No live form retrieved for "${leg.normalized || leg.rawText}"; graded on general team-strength priors.`
      );
    }
  }

  return context;
}

export async function researchParlay(legs, sport = "auto") {
  return Promise.all(legs.map((leg) => researchLeg(leg, sport)));
}
