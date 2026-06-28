import { useEffect, useRef, useState } from "react";

const prefersReduced =
  typeof window !== "undefined" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Radial "to cash" gauge. Tweens the ring + number from 0 → value on mount via
 * requestAnimationFrame (isolated here so the rest of the results don't
 * re-render each frame). Honors prefers-reduced-motion by jumping to the value.
 */
export default function Gauge({ value, color }) {
  const target = Number.isFinite(value) ? value : 0;
  const [v, setV] = useState(prefersReduced ? target : 0);
  const raf = useRef(0);

  useEffect(() => {
    if (prefersReduced) {
      setV(target);
      return;
    }
    const dur = 900;
    let startTs = 0;
    const step = (ts) => {
      if (!startTs) startTs = ts;
      const t = Math.min(1, (ts - startTs) / dur);
      const eased = 1 - Math.pow(1 - t, 3); // ease-out cubic
      setV(Math.round(target * eased));
      if (t < 1) raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf.current);
  }, [target]);

  return (
    <div
      className="gauge"
      style={{ "--val": v, "--gauge-color": color }}
      role="img"
      aria-label={`Overall confidence ${target} percent to cash`}
    >
      <div className="gauge-inner">
        <div className="gauge-pct">{v}%</div>
        <div className="lbl">to cash</div>
      </div>
    </div>
  );
}
