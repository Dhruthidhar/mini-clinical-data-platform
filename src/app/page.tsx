import { connection } from "next/server";
import { Suspense } from "react";
import { Attack } from "@/components/attack";
import { BadInputs } from "@/components/bad-inputs";
import { CapBars } from "@/components/cap-bars";
import { Dashboard } from "@/components/dashboard";
import { RuleSwitches } from "@/components/rule-switches";
import { KNOWN_ANSWER } from "@/demo/made-up-data";
import { SWITCHES } from "@/demo/switch-off";
import type { PipelineReport } from "@/pipeline/run";
import { sqlFromPlan, TABLES } from "@/query/sql";
import type { PublishedResult } from "@/research/published-result";
import { QUESTION, RESEARCH_PLAN } from "@/research/question";
import { askPlatform, platform, prepare, readReport, readResearch } from "@/server/platform";
import realFiles from "../../results/real-files.json";

export default function Home() {
  return (
    <Suspense fallback={<p className="p-8 text-muted">Loading…</p>}>
      <Platform />
    </Suspense>
  );
}

async function Platform() {
  await connection(); // read the latest pipeline results on every visit
  await prepare();
  const report = readReport();
  if (!report) {
    return (
      <main className="mx-auto max-w-prose p-8">
        <h1 className="text-3xl font-semibold tracking-tight">There is no data yet</h1>
        <p className="mt-3 text-muted">Run the pipeline, then reload this page.</p>
        <pre className="panel mt-4 overflow-x-auto font-mono text-sm">npm run pipeline -- --data &lt;folder with the four CSV files&gt;</pre>
      </main>
    );
  }
  const engine = await platform();
  const answer = await askPlatform(RESEARCH_PLAN);
  const total = (part: "read" | "removed" | "rejected") => report.files.reduce((sum, f) => sum + f[part], 0);
  const number = (n: number) => n.toLocaleString("en");
  const patients = engine.totalPatients;
  const research = readResearch();
  // The demo has made-up patients, so it also shows the saved answer from the real files.
  const published: PublishedResult | null = research?.madeUp ? realFiles : null;
  const steps = published?.steps ?? (answer.status === "answered" ? answer.steps : []);
  const bars = steps.map((s) => ({ label: s.label, value: s.patients }));

  return (
    <Dashboard
      demo={published && { answer: published.answer, patients }}
      patients={patients}
      crowd={{ total: published?.patients ?? patients, steps: bars }}
      stats={[
        { value: number(total("read")), label: published ? "Records in this demo" : "Records read" },
        { value: patients === null ? "Under 10" : number(patients), label: published ? "Patients in this demo" : "Patients" },
        { value: number(total("removed") + total("rejected")), label: "Rows removed, all logged" },
        { value: number(report.leakCheck.identifiersFound), label: "Real names or IDs left" },
      ]}
      research={{ question: QUESTION, sql: sqlFromPlan(RESEARCH_PLAN, (type, value) => engine.label(type, value)), independent: research?.independent ?? null, realAnswer: published?.answer ?? null }}
      tables={{ ...TABLES, conditions: [...TABLES.conditions, "age"], medications: [...TABLES.medications, "age"] }}
      cards={[
        {
          title: "Research answer", note: published ? "Saved result from the real files" : "High HbA1c after starting metformin", colour: "yellow", opens: "Ask",
          body: published || answer.status === "answered" ? <CapBars bars={bars} /> : <p className="mt-5 text-lg font-medium">{answer.message}</p>,
        },
        {
          title: "Records by file", note: published ? "Rows read in this demo" : "Rows read", colour: "cyan", opens: "Cleaning",
          body: <CapBars bars={[...report.files].sort((a, b) => b.read - a.read).map((f) => ({ label: `${f.file}.csv`, value: f.read }))} />,
        },
        { title: "Largest fixes", note: published ? "Rows changed in this demo" : "Rows changed by cleaning", colour: "white", opens: "Rule switches", body: <CapBars bars={largestFixes(report)} /> },
        {
          title: "Privacy", note: "What stays hidden", colour: "pink", opens: "Privacy attack",
          body: (
            <>
              <p className="mt-5 text-7xl font-semibold tracking-tight">{number(report.leakCheck.identifiersFound)}</p>
              <p className="border-b-2 border-black pb-4">real names, addresses or ID numbers found in {number(report.leakCheck.valuesChecked)} stored values</p>
              <ul className="text-sm font-medium">
                {["Every ID is made up", report.dateShifting ? "Dates are shifted for each patient" : "Dates are not shifted", "Counts under 10 are refused", "Earlier answers are checked too"].map((line) => (
                  <li key={line} className="border-b border-black/15 py-2 last:border-0">{line}</li>
                ))}
              </ul>
            </>
          ),
        },
      ]}
      attack={<Attack />}
      badInputs={<BadInputs />}
      ruleSwitches={<RuleSwitches switches={SWITCHES} rightAnswer={KNOWN_ANSWER} />}
      cleaning={<Cleaning report={report} />}
    />
  );
}

const SHORT_NAMES: Partial<Record<PipelineReport["rules"][number]["rule"], string>> = {
  timestamp_to_date: "Times cut to dates", generic_drug_name: "Generic drug names", unit_label_corrected: "Wrong unit labels", long_text_withheld: "Long text removed",
  stop_before_start: "Impossible end dates", unit_spelling: "Unit spellings", unit_converted: "Units converted",
};

function largestFixes(report: PipelineReport) {
  const rows = new Map<string, number>();
  for (const r of report.rules) {
    const name = r.action === "changed" ? SHORT_NAMES[r.rule] : undefined;
    if (name) rows.set(name, (rows.get(name) ?? 0) + r.rows);
  }
  return [...rows].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value).slice(0, 4);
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
