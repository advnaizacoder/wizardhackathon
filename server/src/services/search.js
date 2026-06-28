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
  soccer: "fotmob.com,sofascore.com,whoscored.com",
  basketball: "espn.com,basketball-reference.com,nba.com",
  football: "espn.com,pro-football-reference.com,nfl.com",
  // auto / other → no domain filter
};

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
 * Build a sport- and market-aware stats query for You.com.
 */
function buildStatsQuery(leg, statLabel, sport) {
  switch (leg.market) {
    case "total_goals":
      return `${leg.rawText} match total goals over under recent scoring form`;
    case "btts":
      return `${leg.rawText} both teams to score recent form trends`;
    case "result":
      return `${leg.player} recent results form win draw ${leg.rawText}`;
    case "clean_sheet":
      return `${leg.player} clean sheet defensive record recent matches`;
    case "anytime_scorer":
      return `${leg.player} goals scored last 5 matches scoring form anytime scorer`;
    default:
      if (sport === "soccer") return `${leg.player} ${statLabel} last 5 matches form`;
      if (sport === "football") return `${leg.player} ${statLabel} last 5 games stats matchup`;
      return `${leg.player} ${statLabel} last 5 games stats and matchup tonight`;
  }
}

// A "player leg" has a real athlete whose injury/availability is meaningful.
function hasRealPlayer(leg) {
  return leg.market === "player_prop" || leg.market === "anytime_scorer";
}

/**
 * Returns research context for one leg, merging stats + injury sources.
 * `sport` biases the You.com query + domain filter; never throws.
 */
export async function researchLeg(leg, sport = "auto") {
  const statLabel = STAT_LABEL[leg.stat] || leg.stat;
  const mock = mockPlayerData(leg.player, leg.stat, leg.line);
  const context = {
    leg,
    stats: mock, // numeric backbone always present (mock unless a stats API fills it)
    sources: [],
    providers: { youcom: "mock", tavily: "mock" },
    notes: [],
  };

  const domains = SPORT_DOMAINS[sport] || null;

  // --- You.com: recent stats / form / matchup (domain-biased, with retry) ---
  if (has("youcom")) {
    const q = buildStatsQuery(leg, statLabel, sport);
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

  // --- Tavily: injury reports / news (only for real players) ---
  if (has("tavily") && hasRealPlayer(leg)) {
    try {
      const q =
        sport === "soccer"
          ? `${leg.player} team news availability injury today`
          : `${leg.player} injury report status today`;
      const r = await tavilySearch(q);
      context.providers.tavily = "live";
      if (r.answer) context.notes.push(`Tavily: ${r.answer}`);
      context.sources.push(...r.results);
    } catch (e) {
      context.providers.tavily = "mock-fallback";
      context.notes.push(`Tavily unavailable (${e.message}); using mock injury data.`);
    }
  }

  // Fill source list with mock snippets when nothing live came back.
  if (context.sources.length === 0) {
    context.sources = mockSnippets(leg.player, statLabel, mock);
  }

  return context;
}

export async function researchParlay(legs, sport = "auto") {
  return Promise.all(legs.map((leg) => researchLeg(leg, sport)));
}
