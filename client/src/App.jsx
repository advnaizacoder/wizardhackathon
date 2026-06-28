import { useEffect, useRef, useState } from "react";
import LegCard from "./components/LegCard.jsx";
import Gauge from "./components/Gauge.jsx";

const SPORTS = [
  { key: "soccer", emoji: "⚽", label: "Soccer" },
  { key: "football", emoji: "🏈", label: "Football" },
  { key: "basketball", emoji: "🏀", label: "Basketball" },
  { key: "other", emoji: "✨", label: "Other" },
];

// Brand logo per sport (distinct from the selector's "Other" sparkle).
const LOGO = { soccer: "⚽", football: "🏈", basketball: "🏀", other: "🎯" };

const DEFAULT_PLACEHOLDER =
  'e.g. "LeBron over 25.5 pts" — then add another leg';

const STATUS_LINES = [
  "Parsing your parlay…",
  "Pulling recent form…",
  "Checking injuries…",
  "Running the model…",
];

// Split a full suggestion string into individual legs for the multi-leg stack.
function splitLegs(text) {
  return String(text)
    .split(/\s*\+\s*|\s*,\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function gaugeColor(v) {
  if (v >= 35) return "var(--sharp)";
  if (v >= 18) return "var(--risky)";
  return "var(--fade)";
}

export default function App() {
  const [legs, setLegs] = useState([""]);
  const [sport, setSport] = useState("other");
  const [suggestion, setSuggestion] = useState(null);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [health, setHealth] = useState(null);
  const [statusIdx, setStatusIdx] = useState(0);
  const inputsRef = useRef([]);
  const wantFocus = useRef(null);

  useEffect(() => {
    fetch("/api/health")
      .then((r) => r.json())
      .then(setHealth)
      .catch(() => setHealth(null));
  }, []);

  // Theme the page + fetch a fresh ghost suggestion whenever the sport changes.
  useEffect(() => {
    document.documentElement.dataset.sport = sport;
    let cancelled = false;
    setSuggestion(null);
    fetch(`/api/suggest?sport=${encodeURIComponent(sport)}`)
      .then((r) => r.json())
      .then((d) => {
        if (!cancelled && d && d.suggestion) setSuggestion(d.suggestion);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [sport]);

  // Focus a leg input after add/fill mutates the stack.
  useEffect(() => {
    if (wantFocus.current != null) {
      inputsRef.current[wantFocus.current]?.focus();
      wantFocus.current = null;
    }
  });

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

  function updateLeg(i, value) {
    setLegs((prev) => prev.map((l, idx) => (idx === i ? value : l)));
  }

  function addLeg() {
    wantFocus.current = legs.length;
    setLegs((prev) => [...prev, ""]);
  }

  function removeLeg(i) {
    setLegs((prev) => {
      const next = prev.filter((_, idx) => idx !== i);
      return next.length ? next : [""];
    });
    wantFocus.current = Math.max(0, i - 1);
  }

  function fillSuggestion() {
    if (!suggestion) return;
    const parts = splitLegs(suggestion);
    setLegs(parts.length ? parts : [suggestion]);
    wantFocus.current = (parts.length || 1) - 1;
  }

  async function analyze() {
    const input = legs
      .map((l) => l.trim())
      .filter(Boolean)
      .join(" + ");
    if (!input) {
      inputsRef.current[0]?.focus();
      return;
    }
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const res = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ parlay: input, sport }),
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

  function onLegKeyDown(e, i) {
    // Cmd/Ctrl+Enter analyzes from anywhere.
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      analyze();
      return;
    }
    // Tab accepts the ghost suggestion only when Leg 1 is empty.
    if (e.key === "Tab" && !e.shiftKey && i === 0 && legs[0] === "" && suggestion) {
      e.preventDefault();
      fillSuggestion();
      return;
    }
    // Plain Enter chains a new leg from the last filled leg, else analyzes.
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      const isLast = i === legs.length - 1;
      if (isLast && legs[i].trim()) addLeg();
      else analyze();
    }
  }

  const overallConf = result?.overall?.overallConfidence ?? 0;
  const showEmpty = !result && !error && !loading;
  const canAddLeg = legs[legs.length - 1].trim().length > 0;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <div className="logo" aria-hidden="true">{LOGO[sport] || "🎯"}</div>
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
        <div className="legs-input" role="group" aria-label="Parlay legs">
          {legs.map((val, i) => (
            <div className="leg-input-row" key={i}>
              <span className="leg-input-label" aria-hidden="true">
                Leg {i + 1}
              </span>
              <input
                type="text"
                className="leg-input"
                ref={(el) => (inputsRef.current[i] = el)}
                value={val}
                onChange={(e) => updateLeg(i, e.target.value)}
                onKeyDown={(e) => onLegKeyDown(e, i)}
                placeholder={
                  i === 0 ? suggestion || DEFAULT_PLACEHOLDER : "Add another leg…"
                }
                aria-label={`Leg ${i + 1}`}
                autoComplete="off"
                spellCheck="false"
              />
              {legs.length > 1 && (
                <button
                  className="leg-remove"
                  onClick={() => removeLeg(i)}
                  aria-label={`Remove leg ${i + 1}`}
                  title="Remove leg"
                >
                  ×
                </button>
              )}
            </div>
          ))}

          {canAddLeg && (
            <button className="add-leg" onClick={addLeg}>
              <span aria-hidden="true">+</span> Add leg
            </button>
          )}
        </div>

        <div className="composer-row">
          <div className="sportbar" role="group" aria-label="Select a sport">
            {SPORTS.map((s) => (
              <button
                key={s.key}
                className={`sport-btn ${sport === s.key ? "active" : ""}`}
                onClick={() => setSport(s.key)}
                aria-pressed={sport === s.key}
                title={s.label}
              >
                <span className="sport-emoji" aria-hidden="true">{s.emoji}</span>
                <span className="sport-label">{s.label}</span>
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
            Pick a sport, then add your legs one at a time — player props, soccer
            markets (anytime scorer, BTTS, totals, result), team totals, or game
            outcomes — for a per-leg Sharp / Risky / Fade verdict and an overall
            confidence score. Works instantly on mock data; no API keys required.
          </p>
          <div className="empty-format">
            <span className="fmt-tag"><b>Player</b> + over/under</span>
            <span className="fmt-tag"><b>Line</b> e.g. 25.5</span>
            <span className="fmt-tag"><b>Markets</b> BTTS · result</span>
            <span className="fmt-tag">one leg per box, <b>+ Add leg</b></span>
          </div>
        </div>
      )}
    </div>
  );
}
