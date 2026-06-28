const STAT_LABEL = {
  points: "pts", threes: "3PM", rebounds: "reb", assists: "ast",
  steals: "stl", blocks: "blk", passing_yards: "pass yds", passing_tds: "pass TD",
  rushing_yards: "rush yds", receiving_yards: "rec yds", receptions: "rec",
  goals: "goals", saves: "saves", hits: "hits", strikeouts: "K", pra: "PRA",
  unknown: "",
};

export default function LegCard({ leg }) {
  const v = leg.verdict;
  const statLabel = STAT_LABEL[leg.stat] ?? leg.stat;
  const dir = leg.direction === "under" ? "Under" : "Over";
  const games = leg.stats?.recentGames ?? [];
  const line = leg.line;

  return (
    <div className={`leg ${v}`}>
      <div className="leg-head">
        <div className="leg-title">
          {leg.player}{" "}
          <span className="line-txt">
            {dir} {line ?? "—"} {statLabel}
          </span>
        </div>
        <span className={`badge ${v}`}>
          {leg.emoji} {v}
        </span>
      </div>

      <p className="leg-reason">{leg.reasoning}</p>

      <div className="statline">
        <span className="stat-pill">
          Season <b>{leg.stats?.seasonAvg ?? "—"}</b>
        </span>
        <span className="stat-pill">
          Last 3 <b>{leg.stats?.last3Avg ?? "—"}</b>
        </span>
        <span className="stat-pill">
          Hit rate <b>{leg.stats?.hitRateLast5 ?? "—"}</b>
        </span>
        <span className="stat-pill">
          Injury <b>{leg.stats?.injury?.status ?? "—"}</b>
        </span>
      </div>

      {games.length > 0 && (
        <div className="games">
          {games.map((g, i) => {
            const hit = line != null && (leg.direction === "under" ? g.value <= line : g.value >= line);
            return (
              <span
                key={i}
                className={`game-dot ${line == null ? "" : hit ? "hit" : "miss"}`}
                title={`${g.value} vs ${g.opponent}, ${g.daysAgo}d ago`}
              >
                {g.value} {g.opponent}
              </span>
            );
          })}
        </div>
      )}

      <div className={`conf-bar ${v}`}>
        <span style={{ width: `${leg.confidence}%` }} />
      </div>
      <div className="conf-row">
        <span>Leg hit probability</span>
        <span>{leg.confidence}%</span>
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
    </div>
  );
}
