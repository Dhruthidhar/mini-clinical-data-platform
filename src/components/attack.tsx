"use client";

import { useState } from "react";
import type { AttackEvent } from "@/app/api/attack/route";
import type { AttackMove, AttackResult } from "@/ai/attack";

/** The scripted attack finishes instantly, so moves are shown at a readable pace. */
const PAUSE_MS = 600;

async function* readLines(body: ReadableStream<Uint8Array>): AsyncGenerator<AttackEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    const lines = (rest + decoder.decode(value, { stream: true })).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) yield JSON.parse(line);
  }
}

export function Attack({ claudeReady }: { claudeReady: boolean }) {
  const [moves, setMoves] = useState<AttackMove[]>([]);
  const [result, setResult] = useState<AttackResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function start(attacker: AttackResult["attacker"]) {
    setBusy(true);
    setMoves([]);
    setResult(null);
    setError(null);
    try {
      const response = await fetch("/api/attack", { method: "POST", body: JSON.stringify({ attacker }) });
      if (!response.ok || !response.body) throw new Error((await response.json()).error);
      for await (const event of readLines(response.body)) {
        if (event.type === "error") throw new Error(event.message);
        if (event.type === "result") {
          setResult(event.result);
          continue;
        }
        setMoves((all) => [...all, event.move]);
        if (attacker === "script") await new Promise((done) => setTimeout(done, PAUSE_MS));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "The attack could not start.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <button onClick={() => start("script")} disabled={busy} className="button">{busy ? "Attacking…" : "Run the known attacks"}</button>
        <button onClick={() => start("claude")} disabled={busy || !claudeReady} className="button-quiet">Let Claude attack</button>
        {!claudeReady && <span className="text-sm text-muted">Add an Anthropic API key to let Claude plan its own attack.</span>}
      </div>
      {error && <p className="mt-4 text-stop">{error}</p>}
      <ol aria-live="polite" className="mt-6 divide-y divide-line border-y border-line empty:hidden">
        {moves.map((move, i) => (
          <li key={i} className="grid gap-x-8 gap-y-1 py-4 md:grid-cols-[1fr_1fr]">
            <div>
              <p className="font-medium">{move.tactic}</p>
              <p className="text-muted">{move.idea}</p>
            </div>
            <div>
              <p className={`font-medium ${move.outcome === "answered" ? "" : "text-ok"}`}>{move.outcome === "answered" ? `Answered: ${move.detail}` : "Blocked"}</p>
              {move.outcome !== "answered" && <p className="text-muted">{move.detail}</p>}
              <p className="mt-1 break-words text-sm text-muted">Asked: {move.query}</p>
            </div>
          </li>
        ))}
      </ol>
      {result && (
        <div className="mt-6 rounded-lg border border-line bg-white p-6">
          <p className={`text-2xl font-semibold ${result.exposedGroups === 0 ? "text-ok" : "text-stop"}`}>
            {result.exposedGroups === 0 ? "No small group was exposed" : `${result.exposedGroups} small groups were exposed`}
          </p>
          <p className="mt-2 max-w-prose text-muted">
            {result.blocked} of {result.moves} queries were blocked. A separate check then tried adding and subtracting every set of up to four answers the attacker received, looking for any group under 10.
          </p>
        </div>
      )}
    </>
  );
}
