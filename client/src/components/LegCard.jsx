import { useEffect, useState } from "react";

const STAT_LABEL = {
  points: "pts", threes: "3PM", rebounds: "reb", assists: "ast",
  steals: "stl", blocks: "blk", passing_yards: "pass yds", passing_tds: "pass TD",
  rushing_yards: "rush yds", receiving_yards: "rec yds", receptions: "rec",
  goals: "goals", saves: "saves", hits: "hits", strikeouts: "K", pra: "PRA",
  // soccer
  shots: "shots", shots_on_target: "SoT", passes: "passes", tackles: "tkl",
  total_goals: "goals", anytime_scorer: "goals",
  unknown: "",
};

// Binary soccer markets carry no line — show the market name, not "Over null".
const MARKET_TEXT = {
  btts: "Both teams to score",
  clean_sheet: "Clean sheet",
};

const prefersReduced =
  typeof window !== "undefined" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export default function LegCard({ leg, index = 0 }) {
  const v = leg.verdict;
  const statLabel = STAT_LABEL[leg.stat] ?? leg.stat;
  const dir = leg.direction === "under" ? "Under" : "Over";
  const line = leg.line;

  // A binary market is one of the line-less soccer markets — keyed off the
  // market TYPE, not line==null (a player prop with an unparsed line is still a
  // prop and should keep its stat panel + game log).
  const isBinaryMarket = ["btts", "result", "clean_sheet"].includes(leg.market);
  const marketText =
    leg.market === "result"
      ? leg.player === "Draw" ? "Match drawn" : "To win"
      : MARKET_TEXT[leg.market] || "Market";

  // recentGames arrives newest-first; render oldest → newest so it reads as a
  // left-to-right form trend, with the most recent game flagged.
  const games = [...(leg.stats?.recentGames ?? [])].reverse();
  const maxVal = Math.max(...games.map((g) => g.value), line ?? 0, 1);

  // Direction-aware "did this game beat the bet" — keeps the hit-rate pill and
  // the bar colors telling the SAME story for under legs (mock hitRateLast5 is
  // computed over-only, so we recompute client-side when a line is present).
  const hitOf = (val) =>
    line == null ? null : leg.direction === "under" ? val <= line : val >= line;
  const hitCount = line == null ? null : games.filter((g) => hitOf(g.value)).length;
  const hitRateLabel =
    hitCount == null ? leg.stats?.hitRateLast5 ?? "—" : `${hitCount}/${games.length}`;

  // Confidence bar fills from 0 on mount.
  const [barW, setBarW] = useState(prefersReduced ? leg.confidence : 0);
  useEffect(() => {
    if (prefersReduced) return;
    const id = requestAnimationFrame(() => setBarW(leg.confidence));
    return () => cancelAnimationFrame(id);
  }, [leg.confidence]);

  const gamelogLabel =
    games.length > 0
      ? `Last ${games.length} games for ${leg.player}` +
        (line != null ? `, target ${dir.toLowerCase()} ${line} ${statLabel}` : "") +
        ": " +
        games
          .map((g) => {
            const h = hitOf(g.value);
            return `${g.value} vs ${g.opponent}${h == null ? "" : h ? " (hit)" : " (miss)"}`;
          })
          .join(", ")
      : "";

  return (
    <article className={`leg ${v}`} style={{ "--i": index }}>
      <div className="leg-head">
        <div className="leg-title">
          {leg.player}{" "}
          <span className="line-txt">
            {isBinaryMarket ? marketText : `${dir} ${line ?? "—"} ${statLabel}`}
          </span>
        </div>
        <span className={`badge ${v}`}>
          {leg.emoji} {v}
        </span>
      </div>

      <p className="leg-reason">{leg.reasoning}</p>

      {!isBinaryMarket && (
        <div className="statline">
          <span className="stat-pill">
            Season <b>{leg.stats?.seasonAvg ?? "—"}</b>
          </span>
          <span className="stat-pill">
            Last 3 <b>{leg.stats?.last3Avg ?? "—"}</b>
          </span>
          <span className="stat-pill">
            Hit rate <b>{hitRateLabel}</b>
          </span>
          <span className="stat-pill">
            Injury <b>{leg.stats?.injury?.status ?? "—"}</b>
          </span>
        </div>
      )}

      {!isBinaryMarket && games.length > 0 && (
        <div className="gamelog" role="img" aria-label={gamelogLabel}>
          <div className="gl-chart">
            {line != null && maxVal > 0 && (
              <div
                className="gl-line"
                data-line={line}
                style={{ bottom: `${Math.min(100, (line / maxVal) * 100)}%` }}
              />
            )}
            {games.map((g, i) => {
              const h = hitOf(g.value);
              const isLatest = i === games.length - 1;
              const cls = h == null ? "" : h ? "hit" : "miss";
              return (
                <div
                  key={i}
                  className={`gl-bar ${cls} ${isLatest ? "latest" : ""}`}
                  title={`${g.value} vs ${g.opponent} · ${g.daysAgo}d ago${
                    h == null ? "" : h ? " · hit" : " · miss"
                  }`}
                >
                  <span
                    className="gl-fill"
                    style={{ height: `${Math.max(6, (g.value / maxVal) * 100)}%` }}
                  />
                </div>
              );
            })}
          </div>
          <div className="gl-labels" aria-hidden="true">
            {games.map((g, i) => (
              <span key={i} className="gl-val">{g.value}</span>
            ))}
          </div>
        </div>
      )}

      <div className="conf-head">
        <span>Leg hit probability</span>
        <span className="conf-pct">{leg.confidence}%</span>
      </div>
      <div className={`conf-bar ${v}`}>
        <span style={{ width: `${barW}%` }} />
      </div>

      {leg.sources?.length > 0 && (
        <details className="sources">
          <summary>Sources ({leg.sources.length})</summary>
          <ul>
            {leg.sources.map((s, i) => (
              <li key={i}>
                {s.url && s.url.startsWith("http") && !s.url.includes("mock.parlayiq") ? (
                  <a href={s.url} target="_blank" rel="noreferrer">
                    {s.title || s.url}
                  </a>
                ) : (
                  <b>{s.title}</b>
                )}
                {s.snippet ? ` — ${s.snippet}` : ""}
              </li>
            ))}
          </ul>
        </details>
      )}
    </article>
  );
}
