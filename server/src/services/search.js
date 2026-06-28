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
  unknown: "stat",
};

function timeout(ms) {
  return new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms));
}

async function youcomSearch(query, { freshness = "month", count = 5 } = {}) {
  // You.com Search API: GET https://ydc-index.io/v1/search  (X-API-Key header).
  // Returns { results: { web: [{url,title,description,snippets[]}], news: [...] } }.
  const url =
    `https://ydc-index.io/v1/search?query=${encodeURIComponent(query)}` +
    `&count=${count}&freshness=${freshness}`;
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
 * Returns research context for one leg, merging stats + injury sources.
 */
export async function researchLeg(leg) {
  const statLabel = STAT_LABEL[leg.stat] || leg.stat;
  const mock = mockPlayerData(leg.player, leg.stat, leg.line);
  const context = {
    leg,
    stats: mock, // numeric backbone always present (mock unless a stats API fills it)
    sources: [],
    providers: { youcom: "mock", tavily: "mock" },
    notes: [],
  };

  // --- You.com: recent stats / form / matchup ---
  if (has("youcom")) {
    try {
      const q = `${leg.player} ${statLabel} last 5 games stats and matchup tonight`;
      const r = await youcomSearch(q);
      context.providers.youcom = "live";
      if (r.answer) context.notes.push(`You.com: ${r.answer}`);
      context.sources.push(...r.citations);
    } catch (e) {
      context.providers.youcom = "mock-fallback";
      context.notes.push(`You.com unavailable (${e.message}); using mock stats.`);
    }
  }

  // --- Tavily: injury reports / news ---
  if (has("tavily")) {
    try {
      const q = `${leg.player} injury report status today`;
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

export async function researchParlay(legs) {
  return Promise.all(legs.map((leg) => researchLeg(leg)));
}
