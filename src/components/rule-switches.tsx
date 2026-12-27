"use client";

import { useState } from "react";
import type { SwitchOffResult, SwitchRule } from "@/demo/switch-off";

interface Props {
  switches: readonly { rule: SwitchRule; name: string; without: string }[];
  rightAnswer: number;
}

export function RuleSwitches({ switches, rightAnswer }: Props) {
  const allOn: SwitchOffResult = { answer: rightAnswer, rightAnswer, badRowsLetIn: 0, identifiersFound: 0 };
  const [off, setOff] = useState<SwitchRule[]>([]);
  const [result, setResult] = useState(allOn);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function change(next: SwitchRule[]) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/switch-off", { method: "POST", body: JSON.stringify({ rules: next }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      setOff(next);
      setResult(body);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The pipeline could not run.");
    } finally {
      setBusy(false);
    }
  }

  const right = result.answer === rightAnswer;
  return (
    <div className="grid gap-8 lg:grid-cols-2 lg:gap-12">
      <fieldset disabled={busy}>
        <legend className="text-sm font-medium">Cleaning rules in use</legend>
        <ul className="mt-2 divide-y divide-line border-y border-line">
          {switches.map(({ rule, name }) => (
            <li key={rule}>
              <label className="flex cursor-pointer items-center gap-3 py-2.5">
                <input
                  type="checkbox" checked={!off.includes(rule)} className="size-4 accent-accent"
                  onChange={() => change(off.includes(rule) ? off.filter((r) => r !== rule) : [...off, rule])}
                />
                <span className={off.includes(rule) ? "text-muted line-through" : ""}>{name}</span>
              </label>
            </li>
          ))}
        </ul>
        {off.length > 0 && <button onClick={() => change([])} className="button-quiet mt-4">Switch all rules back on</button>}
      </fieldset>
      <div aria-live="polite" className={`rounded-lg border border-line bg-white p-6 transition-opacity ${busy ? "opacity-50" : ""}`}>
        <p className={`text-6xl font-semibold tabular-nums tracking-tight ${right ? "" : "text-stop"}`}>{result.answer ?? "Refused"}</p>
        <p className={`mt-1 ${right ? "text-ok" : "text-stop"}`}>{right ? "The right answer" : `Wrong. The right answer is ${rightAnswer}`}</p>
        <dl className="mt-6 space-y-2 text-sm">
          {([["Bad rows let in", result.badRowsLetIn], ["Real names in the clean store", result.identifiersFound]] as const).map(([label, n]) => (
            <div key={label} className="flex justify-between gap-4">
              <dt>{label}</dt>
              <dd className={`font-medium tabular-nums ${n > 0 ? "text-stop" : ""}`}>{n}</dd>
            </div>
          ))}
        </dl>
        <ul className="mt-6 space-y-3 border-t border-line pt-4 text-muted">
          {off.length === 0 && <li>Untick a rule. The real pipeline runs again without it.</li>}
          {switches.filter((s) => off.includes(s.rule)).map((s) => <li key={s.rule}>{s.without}</li>)}
        </ul>
        {error && <p className="mt-4 text-stop">{error}</p>}
      </div>
    </div>
  );
}
