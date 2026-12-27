"use client";

import { useEffect, useRef, useState } from "react";

const TIME = 2000;

/** A number that glides to its new value. Screen readers only hear the final number. */
export function Count({ to, from = 0 }: { to: number; from?: number }) {
  const [shown, setShown] = useState(from);
  const now = useRef(from);
  useEffect(() => {
    const start = now.current;
    const began = performance.now();
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    const step = (time: number) => {
      const part = still ? 1 : Math.min(1, Math.max(0, (time - began) / TIME));
      now.current = Math.round(start + (to - start) * (1 - (1 - part) ** 4));
      setShown(now.current);
      if (part < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [to]);
  return <><span aria-hidden>{shown.toLocaleString("en")}</span><span className="sr-only">{to.toLocaleString("en")}</span></>;
}
