"use client";

import { useState, type ReactNode } from "react";
import { AskQuestion, AskSql, type Research } from "./ask";
import type { Bar } from "./cap-bars";
import { Crowd } from "./crowd";

const VIEWS = ["Overview", "Ask", "SQL", "Privacy attack", "Bad inputs", "Rule switches", "Cleaning"] as const;
export type View = (typeof VIEWS)[number];

interface Props {
  /** Set when the patients here are made up. Holds the saved answer from the real files. */
  demo: { answer: number; patients: number | null } | null;
  /** True on the public website, which shows saved counts and takes no new questions. */
  savedOnly: boolean;
  stats: { value: string; label: string }[];
  research: Research;
  /** Null when there are too few patients to show a total. */
  patients: number | null;
  /** The research answer as a narrowing crowd. In the demo it is the saved result from the real files. */
  crowd: { total: number | null; steps: Bar[] };
  tables: Record<string, readonly string[]>;
  cards: { title: string; note: string; colour: "yellow" | "cyan" | "white" | "pink"; opens: View; body: ReactNode }[];
  attack: ReactNode;
  badInputs: ReactNode;
  ruleSwitches: ReactNode;
  cleaning: ReactNode;
}

const COLOURS = { yellow: "bg-yellow", cyan: "bg-cyan", white: "bg-white", pink: "bg-pink" };

export function Dashboard({ savedOnly, demo, stats, research, patients, crowd, tables, cards, attack, badInputs, ruleSwitches, cleaning }: Props) {
  const [view, setView] = useState<View>("Overview");
  const [sql, setSql] = useState(research.sql);
  const open = (next: View) => {
    setView(next);
    window.scrollTo({ top: 0 });
  };

  const overview = (
    <>
      <div className="grid items-center gap-8 lg:grid-cols-2">
        <h1 className="text-4xl font-semibold tracking-tight text-balance sm:text-5xl xl:text-6xl">Ask about patients without seeing any of them</h1>
        {crowd.total !== null && (
          <div>
            {demo && <p className="mb-2 text-sm text-muted">Saved result from the real files</p>}
            <Crowd total={crowd.total} steps={crowd.steps} tone="dark" className="h-56 xl:h-64" />
          </div>
        )}
      </div>
      <div className="mt-8 grid gap-1.5 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map((card, i) => (
          <section key={card.title} style={{ animationDelay: `${i * 90}ms` }} className={`card enter flex flex-col ${COLOURS[card.colour]}`}>
            <h2 className="text-lg font-semibold">{card.title}</h2>
            <p className="text-sm text-black/65">{card.note}</p>
            <div className="grow">{card.body}</div>
            <button onClick={() => open(card.opens)} className="mt-4 flex justify-between rounded-lg border-2 border-black px-4 py-2 text-left font-semibold transition-colors duration-300 hover:bg-black hover:text-white focus-visible:outline-black">
              {card.opens}<span aria-hidden>→</span>
            </button>
          </section>
        ))}
      </div>
    </>
  );

  // Every view stays on the page, so results are still there when you come back.
  const content: Record<View, { intro?: string; body: ReactNode }> = {
    Overview: { body: overview },
    Ask: { intro: savedOnly ? "Pick a question. You get the saved count from the given data, never a record." : "Type a question in plain English. You get a count, never a record.", body: <AskQuestion savedOnly={savedOnly} research={research} patients={patients} openSql={(text) => { setSql(text); open("SQL"); }} /> },
    SQL: { intro: savedOnly ? "Pick a query. SQL is read into the same safe filters and never run on the data, so it cannot show, change or delete a record." : "Write SQL if you prefer. It is read into the same safe filters and never run on the data, so it cannot show, change or delete a record.", body: <AskSql savedOnly={savedOnly} research={research} patients={patients} sql={sql} setSql={setSql} tables={tables} /> },
    "Privacy attack": { intro: `Each count is harmless alone. Attackers combine several to work out facts about one person. ${savedOnly ? "This is a saved attack on the given data." : "Here an attacker tries, with a separate query history so your own questions are not affected."}`, body: attack },
    "Bad inputs": { intro: "The real pipeline runs on a small made-up hospital, where the right answer is known to be 25, with bad rows added.", body: badInputs },
    "Rule switches": { intro: "Which rules does the answer depend on? Turn one off and the same made-up hospital goes through the pipeline without it. Your real data is not touched.", body: ruleSwitches },
    Cleaning: { intro: "Nothing is dropped silently. Every rejected or removed row is logged with its reason.", body: cleaning },
  };

  return (
    <div className="mx-auto w-full max-w-[1600px] lg:grid lg:grid-cols-[220px_minmax(0,1fr)]">
      <nav aria-label="Sections" className="border-b border-line p-4 lg:sticky lg:top-0 lg:h-dvh lg:border-r lg:border-b-0 lg:p-5">
        <p className="px-3 text-lg leading-tight font-semibold tracking-tight">Mini Clinical Data Platform</p>
        <ul className="mt-4 flex flex-wrap gap-1 lg:mt-8 lg:flex-col lg:flex-nowrap">
          {VIEWS.map((name) => (
            <li key={name} className="shrink-0">
              <button
                onClick={() => open(name)} aria-current={view === name ? "page" : undefined}
                className={`flex w-full items-center justify-between gap-3 rounded-md px-3 py-2 text-left font-medium whitespace-nowrap ${view === name ? "bg-white text-black" : "text-white hover:bg-panel"}`}
              >
                {name}{view === name && <span aria-hidden className="hidden lg:inline">→</span>}
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <main className="min-w-0 px-4 py-6 sm:px-8 lg:py-8">
        {demo && (
          <p className="mb-6 rounded-lg bg-white px-4 py-2 font-medium text-black">
            The answer from the real files is {demo.answer} patients. Other questions you ask here run on {demo.patients?.toLocaleString("en")} made-up patients.
          </p>
        )}
        {savedOnly && <p className="mb-6 rounded-lg bg-white px-4 py-2 font-medium text-black">These are saved counts from the given data. To ask your own questions, run the project on your computer.</p>}
        <dl className="grid grid-cols-2 gap-y-5 border-b border-line pb-6 md:grid-cols-4">
          {stats.map((stat) => (
            <div key={stat.label} className="flex flex-col-reverse justify-end border-l-2 border-white pl-3">
              <dt className="text-sm text-muted">{stat.label}</dt>
              <dd className="text-xl font-semibold tabular-nums">{stat.value}</dd>
            </div>
          ))}
        </dl>
        {VIEWS.map((name) => (
          <div key={name} hidden={view !== name} className="enter pt-8">
            {name !== "Overview" && <h1 className="text-3xl font-semibold tracking-tight">{name}</h1>}
            {content[name].intro && <p className="mt-2 mb-7 max-w-prose text-muted">{content[name].intro}</p>}
            {content[name].body}
          </div>
        ))}
      </main>
    </div>
  );
}
