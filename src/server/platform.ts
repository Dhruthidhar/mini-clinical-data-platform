import { appendFileSync, existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { PipelineReport } from "../pipeline/run";
import { QueryEngine, type Answer } from "../query/engine";
import { sqlFromPlan } from "../query/sql";
import { RESEARCH_PLAN } from "../research/question";
import type { ResearchResult } from "../research/run-and-check";
import { ONLINE, SAVED, type Overview } from "./saved";

const OUT_DIR = resolve(/* turbopackIgnore: true */ process.env.CLINICAL_OUT ?? "out");
const STORE = join(OUT_DIR, "clinical.duckdb");
const HISTORY = join(OUT_DIR, "released_queries.jsonl");

// Next.js reloads modules while developing, so the open engine lives on globalThis.
const shared = globalThis as unknown as { clinicalEngine?: Promise<QueryEngine>; openedVersion?: number };

/** One engine for everyone, because two people could pool their answers. */
export async function platform(): Promise<QueryEngine> {
  if (ONLINE) throw new Error("No clinical store on this site, because the data may not be uploaded. Run the project on your computer to use the query API.");
  // A new pipeline run replaces the store, so the old one must not go on answering.
  const version = existsSync(STORE) ? statSync(STORE).mtimeMs : undefined;
  if (version !== shared.openedVersion) shared.clinicalEngine = undefined;
  shared.openedVersion = version;
  shared.clinicalEngine ??= openPlatform().catch((error) => {
    shared.clinicalEngine = undefined;
    throw error;
  });
  return shared.clinicalEngine;
}

async function openPlatform(): Promise<QueryEngine> {
  if (!existsSync(STORE)) throw new Error("No clinical store yet. Run the pipeline first: npm run pipeline -- --data <folder>");
  const engine = await QueryEngine.open(STORE);
  await engine.ask(RESEARCH_PLAN); // released first, so later questions can never block it
  // Replay earlier answers, so restarting the server does not wipe the privacy history.
  if (existsSync(HISTORY)) for (const line of readFileSync(HISTORY, "utf8").split("\n").filter(Boolean)) await engine.ask(JSON.parse(line));
  return engine;
}

/** Asks a question and remembers it if it was answered. The history holds filters, never counts. */
export async function askPlatform(plan: unknown): Promise<Answer> {
  const engine = await platform();
  const before = engine.releasedCohorts().length;
  const answer = await engine.ask(plan);
  if (answer.status === "answered" && engine.releasedCohorts().length > before) appendFileSync(HISTORY, `${JSON.stringify(answer.plan)}\n`);
  return answer;
}

function readJson<T>(name: string): T | null {
  const path = join(OUT_DIR, name);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : null;
}

/** What the first page shows. Null when the pipeline has not run yet. */
export async function overview(): Promise<Overview | null> {
  if (ONLINE) return SAVED.overview;
  const report = readJson<PipelineReport>("report.json");
  if (!report) return null;
  const engine = await platform();
  const research = readJson<ResearchResult>("research.json");
  return {
    report, answer: await askPlatform(RESEARCH_PLAN), patients: engine.totalPatients, independent: research?.independent ?? null, madeUp: research?.madeUp ?? false,
    sql: sqlFromPlan(RESEARCH_PLAN, (type, value) => engine.label(type, value)),
  };
}
