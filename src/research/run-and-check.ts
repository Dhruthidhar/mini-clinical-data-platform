import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runPipeline, type PipelineOptions, type PipelineReport } from "../pipeline/run";
import { QueryEngine, type Answer } from "../query/engine";
import { MINIMUM_COUNT } from "../query/guard";
import { independentAnswer } from "./independent-check";
import { RESEARCH_PLAN } from "./question";

export interface ResearchResult {
  answer: number | null;
  /** The second program's count. Null after a refusal, because then neither number may be shown. */
  independent: number | null;
  agrees: boolean;
  /** True for the demo, where every patient is made up. */
  madeUp: boolean;
}

/** Runs the pipeline and the second program side by side, then compares their answers. */
export async function runAndCheck(options: PipelineOptions & { madeUp?: boolean }): Promise<{ report: PipelineReport; answer: Answer; research: ResearchResult }> {
  const [pipeline, check] = await Promise.allSettled([runPipeline(options), independentAnswer(resolve(options.dataDir))]);
  // The pipeline explains problems with the files more clearly, so its error comes first.
  if (pipeline.status === "rejected") throw pipeline.reason;
  if (check.status === "rejected") throw check.reason;

  const engine = await QueryEngine.open(join(options.outDir, "clinical.duckdb"));
  const answer = await engine.ask(RESEARCH_PLAN);
  engine.close();

  const count = answer.status === "answered" ? answer.count : null;
  const second = check.value.answer;
  // After a refusal we keep neither number. A small answer can still be confirmed as small.
  const agrees = answer.status === "refused" ? answer.reason !== "small_count" || second < MINIMUM_COUNT : count === second;
  const research = { answer: count, independent: count === null ? null : second, agrees, madeUp: options.madeUp ?? false };
  writeFileSync(join(options.outDir, "research.json"), JSON.stringify(research, null, 2));
  return { report: pipeline.value, answer, research };
}
