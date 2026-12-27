import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { PipelineReport } from "../pipeline/run";
import { QueryEngine } from "../query/engine";
import { RESEARCH_PLAN } from "../research/question";
import type { PublishedResult } from "../research/published-result";
import type { ResearchResult } from "../research/run-and-check";

/**
 * Saves the released answer from the last pipeline run, so the public site can show it.
 * The file holds counts that already passed the privacy guard. It holds no patient data.
 */
async function main() {
  const out = resolve(process.env.CLINICAL_OUT ?? "out");
  const read = <T,>(name: string) => JSON.parse(readFileSync(join(out, name), "utf8")) as T;
  const research = read<ResearchResult>("research.json");
  if (research.madeUp || !research.agrees) throw new Error("Only a checked answer from the real files can be published.");

  const engine = await QueryEngine.open(join(out, "clinical.duckdb"));
  const answer = await engine.ask(RESEARCH_PLAN);
  const patients = engine.totalPatients;
  engine.close();
  if (answer.status !== "answered" || patients === null) throw new Error("The answer was refused, so there is nothing to publish.");

  const records = read<PipelineReport>("report.json").files.reduce((sum, f) => sum + f.read, 0);
  const result: PublishedResult = { answer: answer.count, independent: research.independent, patients, records, steps: answer.steps };
  mkdirSync("results", { recursive: true });
  writeFileSync("results/real-files.json", `${JSON.stringify(result, null, 2)}\n`);
  console.log(`Saved results/real-files.json with the answer ${answer.count}.`);
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
