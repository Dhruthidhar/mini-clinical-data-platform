import { connection } from "next/server";
import { Suspense, type ReactNode } from "react";
import { claudeAvailable } from "@/ai/claude";
import { Ask } from "@/components/ask";
import { Attack } from "@/components/attack";
import { BadInputs } from "@/components/bad-inputs";
import { RuleSwitches } from "@/components/rule-switches";
import { KNOWN_ANSWER } from "@/demo/made-up-data";
import { SWITCHES } from "@/demo/switch-off";
import type { PipelineReport } from "@/pipeline/run";
import { QUESTION } from "@/research/question";
import { readReport, readResearch } from "@/server/platform";

export default function Home() {
  return (
    <main className="mx-auto w-full max-w-6xl px-5 py-12 sm:px-8 sm:py-16">
      <h1 className="max-w-3xl text-4xl font-semibold tracking-tight text-balance sm:text-5xl">Ask about patients without seeing any of them</h1>
      <Suspense fallback={<p className="mt-6 text-muted">Loading…</p>}>
        <Platform />
      </Suspense>
    </main>
  );
}

async function Platform() {
  await connection(); // read the latest pipeline results on every visit
  const report = readReport();
  if (!report) {
    return (
      <div className="mt-8 max-w-prose">
        <p className="text-lg">There is no data yet. Run the pipeline, then reload this page.</p>
        <pre className="mt-4 overflow-x-auto rounded-lg border border-line bg-white p-4 text-sm">npm run pipeline -- --data &lt;folder with the four CSV files&gt;</pre>
      </div>
    );
  }
  const read = report.files.reduce((sum, f) => sum + f.read, 0);
  return (
    <>
      <p className="mt-5 max-w-2xl text-lg text-muted">
        {read.toLocaleString("en")} raw records, cleaned and stripped of identity. Researchers get counts, never records. We searched the finished store for the original names, addresses and ID numbers and found {report.leakCheck.identifiersFound}.
      </p>
      <Section title="Ask a question">
        <Ask question={QUESTION} independent={readResearch()?.independent ?? null} />
      </Section>
      <Section title="Try to break the privacy" intro="Each count is harmless alone. Attackers combine several to work out facts about one person. Here an attacker tries, using a separate query history so your own questions are not affected.">
        <Attack claudeReady={claudeAvailable()} />
      </Section>
      <Section title="Try to break the pipeline" intro="This runs the real pipeline on a small made-up hospital where the right answer is known to be 25, with bad rows added.">
        <BadInputs />
      </Section>
      <Section title="Switch off a rule" intro="Which rules does the answer depend on? Turn one off and the same made-up hospital goes through the pipeline without it. Your real data is not touched.">
        <RuleSwitches switches={SWITCHES} rightAnswer={KNOWN_ANSWER} />
      </Section>
      <Section title="What cleaning did" intro="Nothing is dropped silently. Every rejected or removed row is logged with its reason.">
        <Cleaning report={report} />
      </Section>
    </>
  );
}

function Section({ title, intro, children }: { title: string; intro?: string; children: ReactNode }) {
  return (
    <section className="mt-16 border-t border-line pt-10">
      <h2 className="text-2xl font-semibold tracking-tight">{title}</h2>
      {intro && <p className="mt-2 max-w-prose text-muted">{intro}</p>}
      <div className="mt-6">{children}</div>
    </section>
  );
}

function Cleaning({ report }: { report: PipelineReport }) {
  return (
    <div className="space-y-10">
      <div className="overflow-x-auto">
        <table className="data-table min-w-xl">
          <thead><tr><th>File</th><th className="number">Rows read</th><th className="number">Kept</th><th className="number">Rejected</th><th className="number">Repeats removed</th></tr></thead>
          <tbody>
            {report.files.map((f) => (
              <tr key={f.file}>
                <td className="font-medium">{f.file}.csv</td>
                {[f.read, f.kept, f.rejected, f.removed].map((n, i) => <td key={i} className="number">{n.toLocaleString("en")}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="overflow-x-auto">
        <table className="data-table min-w-3xl">
          <thead><tr><th>Rule</th><th>File</th><th>Action</th><th className="number">Rows</th></tr></thead>
          <tbody>
            {report.rules.map((r) => (
              <tr key={`${r.file}-${r.rule}`}>
                <td>{r.why}</td>
                <td className="text-muted">{r.file}</td>
                <td className="whitespace-nowrap text-muted">{r.action}</td>
                <td className="number">{r.rows.toLocaleString("en")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
