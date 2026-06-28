# 🪄 ULTRACODE prompt — paste into Claude Code

> Run this from the repo root (`~/Documents/GitHub/wizardhackathon`) in Claude Code.
> It auto-loads the project skill at `.claude/skills/uiux-pro/SKILL.md`.

---

Use the **uiux-pro** skill for this entire task.

You're doing a senior-level polish pass on **Parlay IQ**, a React+Vite (client) +
Node/Express (server) sports parlay analyzer. It already works end-to-end on mock
data with no API keys. Goal: make it look and feel like a funded product for a
hackathon demo — **without breaking the working mock flow**.

## Hard guardrails (read first)
- After every change, the mock parlay flow MUST still work: `npm run dev`, paste
  "LeBron over 25.5 pts + Curry over 4.5 threes", confirm verdicts + gauge render.
- Do NOT add heavy animation libraries. CSS + minimal JS only. If you add any
  dependency, justify it in one line first.
- Keep all colors/spacing/radii in the `:root` token system in `client/src/styles.css`.
  No scattered hex values in components.
- Animations on `transform`/`opacity` only. Honor `prefers-reduced-motion`.
- Don't touch the server's mock-fallback logic or the verdict schema — only the
  presentation layer, unless a change clearly needs a tiny API field (ask first).

## Do these, in order (verify build after each group)

**1. Design system tidy-up**
- Normalize the spacing scale (4/8/12/16/24/32) and a type scale; remove one-off
  paddings like `13px`. Add a 2–3 tier elevation/shadow system.
- Add `font-variant-numeric: tabular-nums` to all stat numbers so they don't jitter.

**2. Hero + input polish**
- Fluid hero title with `clamp()`. Tighten the header so the brand reads premium.
- Make the example chips feel like real affordances (hover, focus-visible, 40px tap).
- Add a real first-run empty state that teaches what to paste.

**3. Results — the money shot**
- Animate the overall confidence gauge from 0 → value on load (tween the CSS var).
- Stagger leg cards in (opacity + 8px translateY, ~40ms each, total < 400ms).
- Confidence bars fill with a 600ms ease-out transition on mount.
- Turn the last-5 game log into a clean mini bar-strip, each game colored hit/miss
  with a tooltip. Keep it compact.

**4. Loading state**
- Replace the bare spinner with skeleton leg cards AND a cycling status line
  ("Parsing your parlay…", "Pulling recent form…", "Checking injuries…",
  "Running the model…"). Keep it quick and on-brand.

**5. Accessibility & responsive**
- `aria-live="polite"` on the results region, `aria-busy` during loading,
  focus-visible rings, labels on any icon-only controls.
- Verify AA contrast on the dim grays; bump if needed.
- Mobile: single column under 560px, gauge stacks above summary, nothing clipped.

**6. Craft details**
- Subtle background gradient/noise so it's not flat black.
- Hairline low-opacity-white borders for depth. Consistent radii everywhere.
- Add a small, tasteful "Mock Mode / Live Data" treatment that looks intentional.

## When done
- Run `npm --prefix client run build` and confirm it compiles clean.
- Run the app, take a final look on desktop AND a ~390px mobile width.
- Give me a 5–8 bullet changelog of what changed and why, plus anything you
  deliberately skipped to protect scope or the working demo.
