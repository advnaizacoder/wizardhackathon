# 🎯 Parlay IQ

AI sports parlay analyzer. Paste a parlay like
`LeBron over 25.5 pts + Curry over 4.5 threes` and get a verdict per leg
(✅ **Sharp** / ⚠️ **Risky** / ❌ **Fade**), an overall confidence score, and a
plain-English summary.

> Built for the Sports Arena track. Runs **instantly with mock data** — no API
> keys required. Drop in real keys when you have them and it goes live.

## Stack

- **Frontend:** React + Vite, dark ESPN-style UI
- **Backend:** Node / Express
- **Data:** You.com Smart Search (stats/form) + Tavily (injury reports)
- **AI + DB:** InsForge model gateway + database (OpenAI as a direct LLM fallback)
- **Deploy:** Replit

## Quick start

```bash
npm run install:all   # installs root + server + client deps
cp .env.example .env  # optional — works with no keys
npm run dev           # starts API (:3001) + Vite (:5173) together
```

Open **http://localhost:5173**.

## How it works

1. **Parse** — freeform parlay text → structured legs (player, stat, over/under, line).
2. **Research** — per leg: You.com pulls recent form/matchup, Tavily pulls injury status.
3. **Analyze** — context goes to the LLM (via OpenAI or the InsForge gateway), which
   returns a strict-JSON verdict + confidence per leg. Output is validated; any
   malformed field falls back to a deterministic analyzer.
4. **Score** — leg probabilities multiply into an overall "to cash" percentage,
   since a parlay only wins if every leg hits.

## Mock mode

Every external service falls back to **deterministic mock data** when its key is
missing, so the same parlay always produces the same verdict — ideal for demos.
The header shows a **⚡ Mock Mode** / **● Live Data** pill reflecting current state.

## Environment variables

Copy `.env.example` → `.env` and fill in what you have. All are optional.

| Key | Purpose | Missing → |
| --- | --- | --- |
| `YOUCOM_API_KEY` | Recent stats / matchup search | mock stats |
| `TAVILY_API_KEY` | Injury reports / news | mock injuries |
| `INSFORGE_API_KEY` | LLM gateway + DB auth | mock analysis / memory history |
| `INSFORGE_DB_URL` | Analysis history store | in-memory history |
| `OPENAI_API_KEY` | Direct LLM fallback | deterministic analyzer |

LLM priority: `OPENAI_API_KEY` → InsForge gateway → deterministic mock.

## API

- `GET /api/health` — integration status (drives the mode pill)
- `POST /api/analyze` — body `{ "parlay": "..." }` → full analysis
- `GET /api/history` — recent analyses

## Deploy on Replit

Import this repo. The included `.replit` installs deps and runs both servers; the
deployment build serves the compiled frontend from Express on one port.

---

*For entertainment only. Not betting advice.*
