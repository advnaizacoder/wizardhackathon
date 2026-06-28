import { useEffect, useRef, useState } from "react";
import LegCard from "./components/LegCard.jsx";
import Gauge from "./components/Gauge.jsx";

const EXAMPLES = [
  "LeBron over 25.5 pts + Curry over 4.5 threes",
  "Tatum o27.5 points, Giannis under 11.5 rebounds, Jokic over 9.5 assists",
  "Mahomes 2.5+ passing TDs and Kelce over 65.5 receiving yards",
];

const STATUS_LINES = [
  "Parsing your parlay…",
  "Pulling recent form…",
  "Checking injuries…",
  "Running the model…",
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
  const [statusIdx, setStatusIdx] = useState(0);
  const textareaRef = useRef(null);

  useEffect(() => {
    fetch("/api/health")
      .then((r) => r.json())
      .then(setHealth)
      .catch(() => setHealth(null));
  }, []);

  // Cycle the analyzing status line while a request is in flight.
  useEffect(() => {
    if (!loading) {
      setStatusIdx(0);
      return;
    }
    const id = setInterval(
      () => setStatusIdx((i) => (i + 1) % STATUS_LINES.length),
      1100
    );
    return () => clearInterval(id);
  }, [loading]);

  const isMock =
    health && Object.values(health.integrations || {}).every((x) => x === "mock");

  async function analyze(text) {
    const input = (text ?? parlay).trim();
    if (!input) {
      textareaRef.current?.focus();
      return;
    }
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
  const showEmpty = !result && !error && !loading;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <div className="logo" aria-hidden="true">🎯</div>
          <div>
            <h1>
              Parlay<span>IQ</span>
            </h1>
            <div className="tag">AI parlay analyzer · sharp / risky / fade</div>
          </div>
        </div>
        {health && (
          <span
            className={`mode-pill ${isMock ? "mock" : "live"}`}
            title={
              isMock
                ? "Running on deterministic mock data — add API keys to go live"
                : "Live data sources connected"
            }
          >
            {isMock ? "Mock Mode" : "Live Data"}
          </span>
        )}
      </header>

      <section className="composer">
        <label htmlFor="parlay-input" className="sr-only">
          Parlay to analyze
        </label>
        <textarea
          id="parlay-input"
          ref={textareaRef}
          value={parlay}
          onChange={(e) => setParlay(e.target.value)}
          placeholder='Paste your parlay, e.g. "LeBron over 25.5 pts + Curry over 4.5 threes"'
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") analyze();
          }}
        />
        <div className="composer-row">
          <div className="examples">
            <span className="examples-label">Try one</span>
            {EXAMPLES.map((ex, i) => (
              <button
                key={i}
                className="chip"
                onClick={() => {
                  setParlay(ex);
                  analyze(ex);
                }}
                title={ex}
                aria-label={`Try example: ${ex}`}
              >
                {ex.length > 38 ? ex.slice(0, 38) + "…" : ex}
              </button>
            ))}
          </div>
          <button
            className="analyze-btn"
            onClick={() => analyze()}
            disabled={loading}
            aria-label="Analyze parlay"
          >
            {loading ? <span className="spinner" aria-hidden="true" /> : "Analyze Parlay"}
          </button>
        </div>
      </section>

      {error && (
        <div className="error" role="alert">
          <span aria-hidden="true">⚠️</span>
          <span>{error}</span>
        </div>
      )}

      <div aria-live="polite" aria-busy={loading}>
        {loading && (
          <section className="loading">
            <div className="loading-status">
              <span className="dot-pulse" aria-hidden="true" />
              <span key={statusIdx}>{STATUS_LINES[statusIdx]}</span>
            </div>
            <div className="skeleton-stack">
              {[0, 1].map((i) => (
                <div className="sk-card" key={i}>
                  <div className="sk-row">
                    <div className="sk-line w-title" />
                    <div className="sk-line w-badge" />
                  </div>
                  <div className="sk-line w-full" />
                  <div className="sk-line w-half" />
                  <div className="sk-line w-bar" />
                </div>
              ))}
            </div>
          </section>
        )}

        {result && !loading && (
          <section className="results">
            <div className="overall">
              <Gauge value={overallConf} color={gaugeColor(overallConf)} />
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
              {result.legs.map((leg, i) => (
                <LegCard key={leg.id} leg={leg} index={i} />
              ))}
            </div>

            <div className="footer">
              Analysis engine <span className="engine">{result.engine}</span>
              <span className="divider">·</span>
              {result.legs.length} legs
              <span className="divider">·</span>
              {isMock
                ? "running on mock data — add API keys to .env for live stats"
                : "live data"}
              <br />
              For entertainment only. Not betting advice. Bet responsibly.
            </div>
          </section>
        )}
      </div>

      {showEmpty && (
        <div className="empty">
          <div className="empty-icon" aria-hidden="true">🧮</div>
          <h3>Grade your parlay in seconds</h3>
          <p>
            Paste any player-prop parlay and get a per-leg verdict — Sharp, Risky,
            or Fade — plus an overall confidence score. Works instantly on mock
            data; no API keys required.
          </p>
          <div className="empty-format">
            <span className="fmt-tag"><b>Player</b> + over/under</span>
            <span className="fmt-tag"><b>Line</b> e.g. 25.5</span>
            <span className="fmt-tag"><b>Stat</b> pts · reb · ast</span>
            <span className="fmt-tag">join legs with <b>+</b> or <b>,</b></span>
          </div>
        </div>
      )}
    </div>
  );
}
