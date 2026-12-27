"use client";

import { useState } from "react";
import type { BadInputResult } from "@/demo/bad-inputs";

export function BadInputs() {
  const [results, setResults] = useState<BadInputResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/bad-inputs", { method: "POST" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      setResults(body);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The tests could not run.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button onClick={run} disabled={busy} className="button">{busy ? "Running…" : "Feed it bad inputs"}</button>
      {error && <p className="mt-4 text-pink">{error}</p>}
      {results && (
        <>
          <div aria-live="polite" className={`card mt-6 ${results.every((r) => r.handled) ? "bg-cyan" : "bg-pink"}`}>
            <p className="text-3xl font-semibold tracking-tight">{results.filter((r) => r.handled).length} of {results.length} handled correctly</p>
          </div>
          <div className="mt-3 overflow-x-auto">
            <table className="data-table min-w-3xl">
              <thead><tr><th>Bad input</th><th>Why it is dangerous</th><th>What happened</th></tr></thead>
              <tbody>
                {results.map((r) => (
                  <tr key={r.input}>
                    <td className="font-medium">{r.input}</td>
                    <td className="text-muted">{r.danger}</td>
                    <td className={r.handled ? "" : "text-pink"}>{r.handled ? "" : "Failed. "}{r.response}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
