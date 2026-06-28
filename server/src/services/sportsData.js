/**
 * Real sports-data provider (provider-agnostic, optional).
 *
 * Uses API-Sports (https://api-sports.io) when SPORTSDATA_API_KEY is set. Each
 * sport is a separate host; auth is the `x-apisports-key` header.
 *
 * Contract: `fetchSportsStats(leg, sport)` returns a stats object in the SAME
 * shape as mockData (so search.js/verdict.js never branch on source) carrying
 * `dataSource: "live"`, OR `null` when there's no key, no host, no match, or any
 * error. Returning null lets the caller fall through to You.com, then to the
 * illustrative mock. This module NEVER throws to the request and is bounded by
 * a hard timeout.
 *
 * NOTE: This path only returns numbers it actually retrieves. It does NOT
 * synthesize per-game logs — when only season aggregates are available it fills
 * seasonAvg/last3Avg from real totals and leaves recentGames empty. That keeps
 * `dataSource: "live"` honest.
 */
import { config, has } from "../config.js";

// Our sport vocabulary -> API-Sports host. (API-Sports calls soccer "football"
// and American football "american-football".)
const SPORT_HOST = {
  soccer: "v3.football.api-sports.io",
  basketball: "v1.basketball.api-sports.io",
  football: "v1.american-football.api-sports.io",
  baseball: "v1.baseball.api-sports.io",
  hockey: "v1.hockey.api-sports.io",
};

const TIMEOUT_MS = 4000;

function withTimeout(promise, ms = TIMEOUT_MS) {
  return Promise.race([
    promise,
    new Promise((_, rej) => setTimeout(() => rej(new Error("sportsdata timeout")), ms)),
  ]);
}

async function apiGet(host, path, params) {
  const qs = new URLSearchParams(params).toString();
  const res = await withTimeout(
    fetch(`https://${host}/${path}?${qs}`, {
      headers: { "x-apisports-key": config.keys.sportsdata },
    })
  );
  if (!res.ok) throw new Error(`api-sports ${res.status}`);
  const data = await res.json();
  // API-Sports wraps payload in { response: [...], errors: {...} }.
  if (data?.errors && Object.keys(data.errors).length) {
    throw new Error(`api-sports errors ${JSON.stringify(data.errors).slice(0, 120)}`);
  }
  return Array.isArray(data?.response) ? data.response : [];
}

function currentSeasonYear() {
  // Server runtime (not a workflow): Date is available here.
  const now = new Date();
  // Soccer seasons span calendar years; before August use the previous year.
  return now.getMonth() >= 7 ? now.getFullYear() : now.getFullYear() - 1;
}

function statsShell(name, stat, line) {
  return {
    player: name,
    stat,
    line: typeof line === "number" ? line : null,
    seasonAvg: null,
    last3Avg: null,
    recentGames: [],
    hitRateLast5: null,
    injury: { status: "Unknown", note: "No injury data retrieved.", severity: 0 },
    source: "sportsdata",
    dataSource: "live",
  };
}

/* ----------------------------- Soccer (api-football) ----------------------------- */

async function soccerPlayer(host, leg) {
  const season = currentSeasonYear();
  // Search by the last token of the name (api-football search matches surnames best).
  const search = (leg.player || "").split(/\s+/).pop();
  if (!search || search.length < 3) return null;

  const players = await apiGet(host, "players", { search, season });
  if (!players.length) return null;
  const top = players[0];
  const player = top.player || {};
  const agg = (top.statistics && top.statistics[0]) || {};
  const games = agg.games || {};
  const goals = agg.goals || {};
  const shots = agg.shots || {};

  const apps = Number(games.appearences ?? games.appearances ?? 0);
  if (!apps) return null;

  // Per-90 / per-appearance averages from real season totals.
  const perApp = (total) => (Number(total) || 0) / apps;
  let value;
  switch (leg.stat) {
    case "goals":
      value = perApp(goals.total);
      break;
    case "assists":
      value = perApp(goals.assists);
      break;
    case "shots":
      value = perApp(shots.total);
      break;
    case "shots_on_target":
      value = perApp(shots.on);
      break;
    default:
      value = perApp(goals.total);
  }

  const out = statsShell(player.name || leg.player, leg.stat, leg.line);
  out.seasonAvg = Math.round(value * 100) / 100;
  out.last3Avg = out.seasonAvg; // no cheap per-game log; reuse season rate
  out.note = `Season ${season}: ${goals.total ?? 0} goals, ${goals.assists ?? 0} assists in ${apps} apps for ${agg.team?.name ?? "club"}.`;

  // Best-effort injury check (api-football /injuries by player id).
  if (player.id) {
    try {
      const inj = await apiGet(host, "injuries", { player: player.id, season });
      if (inj.length) {
        const latest = inj[0].player || {};
        out.injury = {
          status: latest.type || "Listed",
          note: latest.reason || "Listed on the injury report.",
          severity: 2,
        };
      } else {
        out.injury = { status: "Healthy", note: "No active injury listing.", severity: 0 };
      }
    } catch {
      /* keep Unknown injury */
    }
  }
  return out;
}

/* ----------------------------- Basketball (api-basketball) ----------------------------- */

async function basketballPlayer(host, leg) {
  const season = `${currentSeasonYear()}-${currentSeasonYear() + 1}`;
  const search = (leg.player || "").split(/\s+/).pop();
  if (!search || search.length < 3) return null;

  const players = await apiGet(host, "players", { search });
  if (!players.length) return null;
  const id = players[0].id;
  if (!id) return null;

  const stats = await apiGet(host, "players/statistics", { id, season });
  if (!stats.length) return null;

  // Build a per-game log from the most recent games this season.
  const map = { points: "points", rebounds: "totReb", assists: "assists", steals: "steals", blocks: "blocks" };
  const field = map[leg.stat] || "points";
  const games = stats
    .map((g) => ({
      opponent: g.team?.code || g.team?.name || "OPP",
      value: Number(g[field]) || 0,
      daysAgo: null,
    }))
    .filter((g) => Number.isFinite(g.value))
    .slice(-5)
    .reverse();
  if (!games.length) return null;

  const vals = games.map((g) => g.value);
  const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
  const last3 = vals.slice(0, 3);
  const out = statsShell(players[0].name || leg.player, leg.stat, leg.line);
  out.recentGames = games;
  out.seasonAvg = Math.round(avg * 10) / 10;
  out.last3Avg = Math.round((last3.reduce((a, b) => a + b, 0) / last3.length) * 10) / 10;
  if (typeof leg.line === "number") {
    const hit = vals.filter((v) => (leg.direction === "under" ? v <= leg.line : v >= leg.line)).length;
    out.hitRateLast5 = `${hit}/${vals.length}`;
  }
  out.injury = { status: "Unknown", note: "Injury feed not queried for basketball.", severity: 0 };
  return out;
}

/**
 * Fetch real recent stats for a leg. Returns a stats object (dataSource:"live")
 * or null. Best-effort, bounded, never throws.
 */
export async function fetchSportsStats(leg, sport) {
  if (!has("sportsdata")) return null;
  const key = sport && sport !== "auto" ? sport : leg.sport;
  const host = SPORT_HOST[key];
  if (!host) return null;

  // Only player props have a per-athlete stat line worth fetching here.
  const isPlayerProp =
    leg.betType === "player_prop" || leg.market === "player_prop" || leg.market === "anytime_scorer";
  if (!isPlayerProp) return null;

  try {
    if (key === "soccer") return await soccerPlayer(host, leg);
    if (key === "basketball") return await basketballPlayer(host, leg);
    // Other hosts are mapped but stat extraction isn't implemented -> mock/You.com.
    return null;
  } catch (e) {
    console.warn("[sportsData] lookup failed, falling back:", e.message);
    return null;
  }
}
