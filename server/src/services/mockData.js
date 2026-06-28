/**
 * Deterministic mock data generator.
 *
 * Produces stable, realistic-looking recent stats + injury notes for any player
 * so the app is fully functional with zero API keys. Determinism (seeded by
 * player name + stat) means the same parlay always yields the same verdict —
 * important for demoing.
 */

function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Rough "typical" baselines per stat so mock lines feel plausible.
const STAT_BASELINE = {
  // basketball
  points: 24,
  threes: 3,
  rebounds: 8,
  assists: 6,
  steals: 1.3,
  blocks: 0.9,
  pra: 38,
  // football
  passing_yards: 265,
  passing_tds: 1.8,
  rushing_yards: 70,
  receiving_yards: 68,
  receptions: 5,
  wins: 9,
  // generic team/game totals
  game_total: 45,
  team_total: 22,
  // soccer (player)
  goals: 0.6,
  shots: 2.4,
  shots_on_target: 1.0,
  passes: 45,
  tackles: 2.0,
  // soccer (match markets)
  total_goals: 2.7,
  btts: 0.6,
  result: 0.5,
  clean_sheet: 0.4,
  // baseball / hockey
  saves: 28,
  hits: 1.1,
  strikeouts: 7,
  unknown: 15,
};

const INJURY_POOL = [
  { status: "Healthy", note: "No injury designation. Full participant in practice.", severity: 0 },
  { status: "Probable", note: "Listed probable (minor knee soreness) but expected to play.", severity: 1 },
  { status: "Questionable", note: "Questionable with an ankle issue; game-time decision.", severity: 2 },
  { status: "Healthy", note: "Cleared from injury report this week.", severity: 0 },
  { status: "Probable", note: "Probable (rest management) — minutes may be monitored.", severity: 1 },
];

/**
 * Generate the last N game logs for a player+stat and a derived form summary.
 */
export function mockPlayerData(player, stat, line) {
  const seed = hashString(`${player.toLowerCase()}::${stat}`);
  const rand = mulberry32(seed);
  const baseline = STAT_BASELINE[stat] ?? STAT_BASELINE.unknown;
  const target = typeof line === "number" ? line : baseline;

  // Center recent form somewhere around the line, biased by a per-player factor.
  const playerFactor = 0.85 + rand() * 0.4; // 0.85 - 1.25
  const center = (baseline * 0.5 + target * 0.5) * playerFactor;
  const spread = Math.max(center * 0.22, 1);

  const games = [];
  const opponents = ["LAL", "BOS", "GSW", "MIA", "DEN", "PHX", "MIL", "DAL"];
  for (let g = 0; g < 5; g++) {
    const noise = (rand() - 0.5) * 2 * spread;
    let val = center + noise;
    // Game-by-game values are always whole numbers (you can't make half a three).
    // Only betting LINES carry the .5 hook.
    val = Math.max(0, Math.round(val));
    games.push({
      opponent: opponents[(seed + g) % opponents.length],
      value: val,
      daysAgo: (g + 1) * 3,
    });
  }

  const values = games.map((x) => x.value);
  const avg = values.reduce((a, b) => a + b, 0) / values.length;
  const last3 = values.slice(0, 3);
  const last3Avg = last3.reduce((a, b) => a + b, 0) / last3.length;
  const hitCount =
    typeof line === "number"
      ? values.filter((v) => v >= line).length
      : null;

  const injury = INJURY_POOL[seed % INJURY_POOL.length];

  return {
    player,
    stat,
    line: typeof line === "number" ? line : null,
    seasonAvg: Math.round(avg * 10) / 10,
    last3Avg: Math.round(last3Avg * 10) / 10,
    recentGames: games,
    hitRateLast5: hitCount === null ? null : `${hitCount}/5`,
    injury,
    source: "mock",
    // Provenance: these numbers are plausible placeholders, NOT real results.
    dataSource: "illustrative",
  };
}
