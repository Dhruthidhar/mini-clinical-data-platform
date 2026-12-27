import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { runPipeline } from "../pipeline/run";
import { QueryEngine } from "../query/engine";
import { MINIMUM_COUNT } from "../query/guard";
import { independentAnswer } from "../research/independent-check";
import { QUESTION, RESEARCH_PLAN } from "../research/question";

const USAGE = `Usage: npm run pipeline -- --data <folder> [--out <folder>] [--no-date-shift]`;

async function main() {
  const { values } = parseArgs({
    options: { data: { type: "string" }, out: { type: "string", default: "out" }, "no-date-shift": { type: "boolean", default: false } },
  });
  if (!values.data) throw new Error(USAGE);
  const outDir = resolve(values.out);

  // The two methods share no code, so they can run side by side.
  const [pipeline, check] = await Promise.allSettled([
    runPipeline({ dataDir: values.data, outDir, keyPath: resolve(".secrets/pseudonym.key"), shiftDates: !values["no-date-shift"] }),
    independentAnswer(resolve(values.data)),
  ]);
  // The pipeline explains problems with the files more clearly, so its error comes first.
  if (pipeline.status === "rejected") throw pipeline.reason;
  if (check.status === "rejected") throw check.reason;
  const [report, independent] = [pipeline.value, check.value];
  const engine = await QueryEngine.open(join(outDir, "clinical.duckdb"));
  const result = await engine.ask(RESEARCH_PLAN);
  engine.close();

  console.log("\nFiles");
  console.table(report.files);
  console.log("Cleaning rules, and how many rows each one touched");
  console.table(report.rules.map(({ file, rule, action, rows }) => ({ file, rule, action, rows })));
  const { valuesChecked, identifiersFound } = report.leakCheck;
  console.log(`Leak check: ${identifiersFound} original identifiers found in ${valuesChecked.toLocaleString("en")} distinct stored values`);
  console.log(`Date shifting: ${report.dateShifting ? "on" : "off"}`);

  const answer = result.status === "answered" ? result.count : null;
  // After a refusal we print neither number. A small answer can still be confirmed as small.
  const agrees = result.status === "refused" ? result.reason !== "small_count" || independent.answer < MINIMUM_COUNT : answer === independent.answer;
  writeFileSync(join(outDir, "research.json"), JSON.stringify({ answer, agrees, independent: answer === null ? null : independent.answer }, null, 2));
  console.log(`\n${QUESTION}`);
  if (result.status === "answered") for (const step of result.steps) console.log(`  ${String(step.patients ?? "hidden").padStart(6)}  ${step.label}`);
  console.log(`\nAnswer: ${answer ?? `refused. ${"message" in result ? result.message : ""}`}`);
  console.log(`Independent check on the original files: ${agrees ? "agrees" : "DOES NOT AGREE"}`);
  console.log(`Done in ${report.seconds}s. Next: npm run dev`);
  if (identifiersFound > 0 || !agrees) process.exitCode = 1;
}

main().catch((error: Error) => {
  const busy = /EBUSY|EPERM|being used by another process/i.test(error.message);
  console.error(busy ? "The clinical store is in use. Stop the web app, then run the pipeline again." : error.message);
  process.exit(1);
});
