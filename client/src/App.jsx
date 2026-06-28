import { useEffect, useState } from "react";
import LegCard from "./components/LegCard.jsx";

const EXAMPLES = [
  "LeBron over 25.5 pts + Curry over 4.5 threes",
  "Tatum o27.5 points, Giannis under 11.5 rebounds, Jokic over 9.5 assists",
  "Mahomes 2.5+ passing TDs and Kelce over 65.5 receiving yards",
];

function gaugeColor(v) {
  if (v >= 35) return "var(--sharp)";
  if (v >= 18) return "var(--risky)";
  return "var(--fade)";
}

export default function App() {
  const [parlay, setParlay] = useState("");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [health, setHealth] = useState(null);

  useEffect(() => {
    fetch("/api/health")
      .then((r) => r.json())
      .then(setHealth)
      .catch(() => setHealth(null));
  }, []);

  const isMock =
    health && Object.values(health.integrations || {}).every((x) => x === "mock");

  async function analyze(text) {
    const input = (text ?? parlay).trim();
    if (!input) return;
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const res = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ parlay: input }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Analysis failed");
      setResult(data);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }

  const overallConf = result?.overall?.overallConfidence ?? 0;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <div className="logo">🎯</div>
          <div>
            <h1>
              Parlay<span>IQ</span>
            </h1>
            <div className="tag">AI parlay analyzer · sharp / risky / fade</div>
          </div>
        </div>
        {health && (
          <span className={`mode-pill ${isMock ? "mock" : "live"}`}>
            {isMock ? "⚡ Mock Mode" : "● Live Data"}
          </span>
        )}
      </header>

      <section className="composer">
        <textarea
          value={parlay}
          onChange={(e) => setParlay(e.target.value)}
          placeholder='Paste your parlay, e.g. "LeBron over 25.5 pts + Curry over 4.5 threes"'
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") analyze();
          }}
        />
        <div className="composer-row">
          <div className="examples">
            {EXAMPLES.map((ex, i) => (
              <button
                key={i}
                className="chip"
                onClick={() => {
                  setParlay(ex);
                  analyze(ex);
                }}
              >
                {ex.length > 38 ? ex.slice(0, 38) + "…" : ex}
              </button>
            ))}
          </div>
          <button className="analyze-btn" onClick={() => analyze()} disabled={loading}>
            {loading ? <span className="spinner" /> : "Analyze Parlay"}
          </button>
        </div>
      </section>

      {error && <div className="error">⚠️ {error}</div>}

      {result && (
        <section className="results">
          <div className="overall">
            <div
              className="gauge"
              style={{ "--val": overallConf, "--gauge-color": gaugeColor(overallConf) }}
            >
              <div className="num">{overallConf}%</div>
              <div className="lbl">to cash</div>
            </div>
            <div className="meta">
              <h2>Overall Read</h2>
              <p className="summary">{result.overall.summary}</p>
              {result.overall.biggestRisk && (
                <div className="risk">
                  <b>Biggest risk:</b> {result.overall.biggestRisk}
                </div>
              )}
            </div>
          </div>

          {result.warnings?.length > 0 && (
            <div className="warnings">
              {result.warnings.map((w, i) => (
                <div key={i}>· {w}</div>
              ))}
            </div>
          )}

          <div className="legs">
            {result.legs.map((leg) => (
              <LegCard key={leg.id} leg={leg} />
            ))}
          </div>

          <div className="footer">
            Analysis engine: <span className="engine">{result.engine}</span> ·{" "}
            {result.legs.length} legs ·{" "}
            {isMock
              ? "running on mock data — add API keys to .env for live stats"
              : "live data"}
            <br />
            For entertainment only. Not betting advice. Bet responsibly.
          </div>
        </section>
      )}

      {!result && !error && (
        <div className="footer" style={{ marginTop: 40 }}>
          Paste a player-prop parlay above and get a per-leg verdict plus an overall
          confidence score.
          <br />
          Works instantly with mock data — no API keys required.
        </div>
      )}
    </div>
  );
}
