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
      {error && <p className="mt-4 text-stop">{error}</p>}
      {results && (
        <>
          <p aria-live="polite" className="mt-6 text-lg font-medium">{results.filter((r) => r.handled).length} of {results.length} handled correctly</p>
          <div className="mt-3 overflow-x-auto">
            <table className="data-table min-w-3xl">
              <thead><tr><th>Bad input</th><th>Why it is dangerous</th><th>What happened</th></tr></thead>
              <tbody>
                {results.map((r) => (
                  <tr key={r.input}>
                    <td className="font-medium">{r.input}</td>
                    <td className="text-muted">{r.danger}</td>
                    <td className={r.handled ? "" : "text-stop"}>{r.handled ? "" : "Failed. "}{r.response}</td>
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
