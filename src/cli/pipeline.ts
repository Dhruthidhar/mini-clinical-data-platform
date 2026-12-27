import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { QUESTION } from "../research/question";
import { runAndCheck } from "../research/run-and-check";

const USAGE = "Usage: npm run pipeline -- --data <folder> [--out <folder>] [--no-date-shift]";

async function main() {
  const { values } = parseArgs({
    options: { data: { type: "string" }, out: { type: "string", default: "out" }, "no-date-shift": { type: "boolean", default: false } },
  });
  if (!values.data) throw new Error(USAGE);
  const { report, answer, research } = await runAndCheck({
    dataDir: values.data, outDir: resolve(values.out), keyPath: resolve(".secrets/pseudonym.key"), shiftDates: !values["no-date-shift"],
  });

  console.log("\nFiles");
  console.table(report.files);
  console.log("Cleaning rules, and how many rows each one touched");
  console.table(report.rules.map(({ file, rule, action, rows }) => ({ file, rule, action, rows })));
  const { valuesChecked, identifiersFound } = report.leakCheck;
  console.log(`Leak check: ${identifiersFound} original identifiers found in ${valuesChecked.toLocaleString("en")} distinct stored values`);
  console.log(`Date shifting: ${report.dateShifting ? "on" : "off"}`);
  console.log(`\n${QUESTION}`);
  if (answer.status === "answered") for (const step of answer.steps) console.log(`  ${String(step.patients ?? "hidden").padStart(6)}  ${step.label}`);
  console.log(`\nAnswer: ${research.answer ?? `refused. ${"message" in answer ? answer.message : ""}`}`);
  console.log(`Independent check on the original files: ${research.agrees ? "agrees" : "DOES NOT AGREE"}`);
  console.log(`Done in ${report.seconds}s. Next: npm run dev`);
  if (identifiersFound > 0 || !research.agrees) process.exitCode = 1;
}

main().catch((error: Error) => {
  const busy = /EBUSY|EPERM|being used by another process/i.test(error.message);
  console.error(busy ? "The clinical store is in use. Stop the web app, then run the pipeline again." : error.message);
  process.exit(1);
});
