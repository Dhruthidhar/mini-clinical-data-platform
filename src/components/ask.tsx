"use client";

import { useMemo, useState, type FormEvent } from "react";
import type { AskReply } from "@/app/api/ask/route";
import { CapBars } from "./cap-bars";
import { Count } from "./count";
import { Crowd } from "./crowd";
import { QUESTIONS, SQL_EXAMPLES } from "./examples";

/** Sends a question or SQL and keeps the latest reply. */
function useReply(path: "/api/ask" | "/api/sql", field: "question" | "sql") {
  const [reply, setReply] = useState<AskReply | null>(null);
  const [round, setRound] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function send(text: string) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(path, { method: "POST", body: JSON.stringify({ [field]: text }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      setReply(body);
      setRound((r) => r + 1);
    } catch (e) {
      setReply(null);
      setError(e instanceof Error ? e.message : "The question could not be sent.");
    } finally {
      setBusy(false);
    }
  }
  return { reply, round, error, busy, send };
}

/** The research question's SQL and the second program's count, to show when they apply. */
export interface Research {
  question: string;
  sql: string;
  independent: number | null;
  /** The saved answer from the real files, when the patients here are made up. */
  realAnswer: number | null;
}

export function AskQuestion({ research, patients, openSql }: { research: Research; patients: number | null; openSql: (sql: string) => void }) {
  const [question, setQuestion] = useState(research.question);
  const { reply, round, error, busy, send } = useReply("/api/ask", "question");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!busy) void send(question);
  };
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div>
        <form onSubmit={submit}>
          <label htmlFor="question" className="text-sm text-muted">Your question</label>
          <textarea id="question" value={question} onChange={(e) => setQuestion(e.target.value)} rows={4} maxLength={500} className="field mt-2 text-lg leading-snug" />
          <button disabled={busy || question.trim().length < 3} className="button mt-3">{busy ? "Counting…" : "Count patients"}</button>
        </form>
        <Examples items={QUESTIONS.map((q) => ({ name: q, text: q }))} busy={busy} choose={(q) => { setQuestion(q); void send(q); }} />
      </div>
      <Result reply={reply} round={round} error={error} research={research} patients={patients} openSql={openSql} tryQuestion={busy ? undefined : (q) => { setQuestion(q); void send(q); }} />
    </div>
  );
}

export function AskSql({ research, patients, sql, setSql, tables }: { research: Research; patients: number | null; sql: string; setSql: (sql: string) => void; tables: Record<string, readonly string[]> }) {
  const { reply, round, error, busy, send } = useReply("/api/sql", "sql");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!busy) void send(sql);
  };
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="min-w-0">
        <form onSubmit={submit}>
          <label htmlFor="sql" className="text-sm text-muted">Your SQL</label>
          <textarea
            id="sql" value={sql} onChange={(e) => setSql(e.target.value)} rows={Math.min(24, Math.max(8, sql.split("\n").length + 1))} maxLength={4000}
            spellCheck={false} autoCapitalize="off" autoCorrect="off" wrap="off" className="field mt-2 overflow-x-auto font-mono text-sm leading-relaxed"
          />
          <button disabled={busy || !sql.trim()} className="button mt-3">{busy ? "Counting…" : "Count patients"}</button>
        </form>
        <Examples items={SQL_EXAMPLES.map((e) => ({ name: e.name, text: e.sql }))} busy={busy} choose={(text) => { setSql(text); void send(text); }} />
        <h3 className="mt-8 text-sm text-muted">Tables you can use</h3>
        <dl className="mt-2 space-y-1 font-mono text-sm">
          {Object.entries(tables).map(([table, columns]) => (
            <div key={table} className="flex flex-wrap gap-x-3"><dt>{table}</dt><dd className="text-muted">{columns.join(", ")}</dd></div>
          ))}
        </dl>
      </div>
      <Result reply={reply} round={round} error={error} research={research} patients={patients} />
    </div>
  );
}

function Examples({ items, busy, choose }: { items: { name: string; text: string }[]; busy: boolean; choose: (text: string) => void }) {
  return (
    <>
      <p className="mt-8 text-sm text-muted">Or try one of these</p>
      <ul className="mt-2 divide-y divide-line border-y border-line">
        {items.map(({ name, text }) => (
          <li key={name}>
            <button onClick={() => choose(text)} disabled={busy} className="group flex w-full items-center justify-between gap-4 py-2.5 text-left hover:text-yellow disabled:opacity-50">
              {name}<span aria-hidden className="text-muted group-hover:text-yellow">→</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

const READ_BY = {
  rules: "Fixed rules turned the question into filters, so the same question always gives the same answer.",
  sql: "SQL is only read, never run on the data.",
};

interface ResultProps {
  reply: AskReply | null;
  /** Goes up with every reply, so the animation plays again. */
  round: number;
  error: string | null;
  research: Research;
  patients: number | null;
  openSql?: (sql: string) => void;
  tryQuestion?: (question: string) => void;
}

function Result({ reply, round, error, research, patients, openSql, tryQuestion }: ResultProps) {
  const steps = reply?.answer.status === "answered" ? reply.answer.steps : undefined;
  const bars = useMemo(() => (steps ?? []).map((s) => ({ label: s.label, value: s.patients })), [steps]);
  if (error || !reply) {
    return (
      <div aria-live="polite" className="panel min-h-64 text-muted">
        {error ? <span className="text-pink">{error}</span> : "The answer appears here, with every step used to reach it."}
      </div>
    );
  }
  const { answer, sql, readBy, note, suggestions } = reply;
  const answered = answer.status === "answered";
  const madeUp = research.realAnswer !== null;
  // The saved answer belongs to the research question only, so no other question shows it.
  const savedAnswer = sql === research.sql ? research.realAnswer : null;

  return (
    <div aria-live="polite" className="min-w-0 space-y-4">
      <div key={round} className={`card enter ${answered ? "bg-yellow" : answer.status === "refused" ? "bg-pink" : "bg-white"}`}>
        {answered ? (
          <>
            <div className="flex flex-wrap items-end gap-x-10 gap-y-4">
              {savedAnswer !== null && (
                <div>
                  <p className="text-7xl font-semibold tabular-nums tracking-tight"><Count key={round} to={savedAnswer} /></p>
                  <p className="mt-1 font-medium">patients in the real files (saved)</p>
                </div>
              )}
              <div>
                <p className={`${savedAnswer === null ? "text-7xl" : "text-4xl"} font-semibold tabular-nums tracking-tight`}><Count key={round} to={answer.count} /></p>
                <p className="mt-1">{madeUp ? "made-up patients, counted now" : "patients"}</p>
              </div>
            </div>
            {patients !== null && <div className="mt-4"><Crowd key={round} total={patients} steps={bars} tone="card" className="h-32" /></div>}
            <CapBars key={`bars-${round}`} bars={bars} />
            {sql === research.sql && research.independent !== null && (
              <p className="mt-3 border-t-2 border-black pt-3 text-sm font-medium">
                {research.independent === answer.count ? "Checked." : "Does not match."} A second program, sharing no code with this one, counted {research.independent} from the {madeUp ? "same made-up" : "original"} files.
              </p>
            )}
          </>
        ) : (
          <>
            <p className="text-4xl font-semibold tracking-tight">{answer.status === "refused" ? "Refused" : "Not counted"}</p>
            <p className="mt-3 text-lg">{answer.message}</p>
            {suggestions.length > 0 && (
              <div className="mt-5 border-t-2 border-black pt-3">
                <p className="text-sm font-semibold">Closest questions the data can answer</p>
                <ul className="mt-1">
                  {suggestions.map((q) => (
                    <li key={q} className="border-b border-black/15 last:border-0">
                      <button onClick={() => tryQuestion?.(q)} className="flex w-full justify-between gap-4 py-2 text-left font-medium hover:underline focus-visible:outline-black">{q}<span aria-hidden>→</span></button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </div>
      <p className="text-sm text-muted">{READ_BY[readBy]}{note && ` ${note}`}</p>
      {sql && openSql && (
        <details className="panel">
          <summary className="cursor-pointer font-medium">See this question as SQL</summary>
          <pre className="mt-4 overflow-x-auto font-mono text-sm leading-relaxed">{sql}</pre>
          <button onClick={() => openSql(sql)} className="button-quiet mt-4">Edit this SQL</button>
        </details>
      )}
    </div>
  );
}
