"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Bar } from "./cap-bars";
import { Count } from "./count";

/**
 * One dot for each patient. The crowd narrows with every step until only the answer is lit.
 * Only the counts are used. Which dots light up is random, so a dot never stands for a known patient.
 */
const TONES = {
  dark: { rest: "#4a4a4a", all: "#ffffff", step: "#5ee7e3", last: "#ffe97a" },
  card: { rest: "rgb(0 0 0 / 0.16)", all: "rgb(0 0 0 / 0.45)", step: "#000000", last: "#000000" },
};
const FIRST_PAUSE = 1200;
const STEP_PAUSE = 3400;
const SWEEP = 1800; // the change crosses the crowd from left to right in this time
const LOOSE = 400; // dots leave the front of the wave a little unevenly, so it looks natural
const FADE = 1000; // how long one dot takes to change
const ease = (t: number) => t * t * (3 - 2 * t);

interface Stage {
  label: string;
  count: number;
}

/** Leaves out hidden steps, and steps that did not change the number. */
function stagesFrom(total: number, steps: Bar[]): Stage[] {
  const stages: Stage[] = [{ label: "All patients", count: total }];
  for (const step of steps) if (step.value !== null && step.value !== stages[stages.length - 1].count) stages.push({ label: step.label, count: step.value });
  return stages;
}

/** Puts the dots in a fixed random order. The first 66 in this order are lit when 66 match. */
function randomOrder(total: number) {
  let seed = 2026;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const place = Array.from({ length: total }, (_, i) => i);
  for (let i = total - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [place[i], place[j]] = [place[j], place[i]];
  }
  return { place, loose: place.map(() => random() * LOOSE) };
}

export function Crowd({ total, steps, tone, className = "h-44" }: { total: number; steps: Bar[]; tone: keyof typeof TONES; className?: string }) {
  const stages = useMemo(() => stagesFrom(total, steps), [total, steps]);
  const { place, loose } = useMemo(() => randomOrder(total), [total]);
  const canvas = useRef<HTMLCanvasElement>(null);
  const shown = useRef(0);
  const [stage, setStage] = useState(0);
  const [round, setRound] = useState(0);
  const last = stages.length - 1;

  // Moves through the steps once, then rests on the answer.
  useEffect(() => {
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timers = still
      ? [setTimeout(() => setStage(last), 0)]
      : stages.slice(1).map((_, i) => setTimeout(() => setStage(i + 1), FIRST_PAUSE + i * STEP_PAUSE));
    return () => timers.forEach(clearTimeout);
  }, [stages, last, round]);

  useEffect(() => {
    const element = canvas.current;
    const pen = element?.getContext("2d");
    if (!element || !pen) return;
    const colours = TONES[tone];
    const colour = (s: number, rank: number) => (rank >= stages[s].count ? colours.rest : s === 0 ? colours.all : s === last ? colours.last : colours.step);
    // A few dots among thousands are easy to miss, so a small answer gets larger dots.
    const share = stages[last].count / total;
    const answerSize = share < 0.03 ? 2.3 : share < 0.1 ? 1.4 : share < 0.2 ? 1.05 : 0.85;
    const size = (s: number, rank: number) => (rank < stages[s].count && s > 0 ? (s === last ? answerSize : 0.8) : 0.6);
    const from = Math.min(shown.current, last);
    shown.current = stage;
    const still = from === stage || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const started = performance.now();
    let frame = 0;

    const draw = (time: number) => {
      const { clientWidth: width, clientHeight: height } = element;
      if (width === 0) return;
      const scale = window.devicePixelRatio || 1;
      if (element.width !== Math.round(width * scale) || element.height !== Math.round(height * scale)) {
        element.width = Math.round(width * scale);
        element.height = Math.round(height * scale);
      }
      pen.setTransform(scale, 0, 0, scale, 0, 0);
      pen.clearRect(0, 0, width, height);
      const edge = 6; // room for the larger dots at the sides
      const [inside, tall] = [width - 2 * edge, height - 2 * edge];
      let gap = Math.sqrt((inside * tall) / total);
      while (Math.floor(inside / gap) * Math.floor(tall / gap) < total) gap *= 0.995;
      const columns = Math.floor(inside / gap);
      const passed = still ? Infinity : time - started;
      // Lit dots come last, so they lie on top.
      for (let rank = total - 1; rank >= 0; rank--) {
        const x = (place[rank] % columns) * gap + gap / 2 + edge;
        const y = Math.floor(place[rank] / columns) * gap + gap / 2 + edge;
        const wave = ((x + y * 0.35) / (width + height * 0.35)) * SWEEP;
        const progress = ease(Math.min(1, Math.max(0, (passed - wave - loose[rank]) / FADE)));
        const swell = rank < stages[stage].count ? 1 + Math.sin(progress * Math.PI) * 0.35 : 1;
        const across = gap * (size(from, rank) + (size(stage, rank) - size(from, rank)) * progress) * swell;
        const [before, after] = [colour(from, rank), colour(stage, rank)];
        const dot = (fill: string, strength: number) => {
          pen.globalAlpha = strength;
          pen.fillStyle = fill;
          pen.beginPath();
          pen.arc(x, y, across / 2, 0, Math.PI * 2);
          pen.fill();
        };
        if (before === after || progress === 1) dot(after, 1);
        else {
          dot(before, 1 - progress);
          if (progress > 0) dot(after, progress);
        }
      }
      pen.globalAlpha = 1;
      if (passed < SWEEP + LOOSE + FADE) frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    const resize = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(draw);
    });
    resize.observe(element);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
    };
  }, [stage, stages, last, total, place, loose, tone]);

  const current = stages[Math.min(stage, last)];
  const answer = stages[last];
  return (
    <figure>
      <canvas ref={canvas} role="img" aria-label={`${answer.count.toLocaleString("en")} of ${total.toLocaleString("en")} patients match`} className={`block w-full ${className}`} />
      <figcaption className="mt-2 flex min-h-10 items-start justify-between gap-4 text-sm">
        <span><b className="tabular-nums"><Count to={current.count} from={total} /></b> {current.label}</span>
        {last > 0 && (
          <button onClick={() => { setStage(0); setRound((r) => r + 1); }} className={`shrink-0 underline underline-offset-4 ${stage === last ? "" : "invisible"}`}>Replay</button>
        )}
      </figcaption>
    </figure>
  );
}
