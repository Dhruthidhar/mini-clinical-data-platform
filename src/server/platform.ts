import { appendFileSync, existsSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { demoHospital } from "../demo/demo-hospital";
import { writeFiles } from "../demo/made-up-data";
import type { PipelineReport } from "../pipeline/run";
import { QueryEngine, type Answer } from "../query/engine";
import { RESEARCH_PLAN } from "../research/question";
import { runAndCheck, type ResearchResult } from "../research/run-and-check";
import { loadOnlineHistory, saveOnlineHistory } from "./online-history";

/** The public website may only ever hold made-up patients. Vercel sets VERCEL on its servers. */
const ONLINE = Boolean(process.env.VERCEL);
const OUT_DIR = ONLINE ? join(tmpdir(), "clinical-online") : resolve(/* turbopackIgnore: true */ process.env.CLINICAL_OUT ?? "out");
const STORE = join(OUT_DIR, "clinical.duckdb");
const HISTORY = join(OUT_DIR, "released_queries.jsonl");

// Next.js reloads modules while developing, so the open engine lives on globalThis.
const shared = globalThis as unknown as { clinicalEngine?: Promise<QueryEngine>; openedVersion?: number; hospital?: Promise<unknown> };

/** Online, each new server builds the made-up hospital for itself. It takes about a second. */
export async function prepare(): Promise<void> {
  if (!ONLINE) return;
  shared.hospital ??= (async () => {
    const dataDir = join(OUT_DIR, "data");
    writeFiles(dataDir, demoHospital());
    await runAndCheck({ dataDir, outDir: OUT_DIR, keyPath: join(OUT_DIR, "demo.key"), madeUp: true });
  })().catch((error) => {
    shared.hospital = undefined;
    throw error;
  });
  await shared.hospital;
}

/** Online, strangers share one history. It starts again after this many answers, which is safe only because nobody is real. */
const ONLINE_HISTORY = 40;

/** One engine for everyone, because two people could pool their answers. */
export async function platform(): Promise<QueryEngine> {
  await prepare();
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
  if (ONLINE) for (const plan of await loadOnlineHistory(ONLINE_HISTORY / 2)) await engine.ask(plan);
  else if (existsSync(HISTORY)) for (const line of readFileSync(HISTORY, "utf8").split("\n").filter(Boolean)) await engine.ask(JSON.parse(line));
  return engine;
}

/** Asks a question and remembers it if it was answered. The history holds filters, never counts. */
export async function askPlatform(plan: unknown): Promise<Answer> {
  if (ONLINE && (await platform()).releasedCohorts().length > ONLINE_HISTORY) shared.clinicalEngine = undefined;
  const engine = await platform();
  const before = engine.releasedCohorts().length;
  const answer = await engine.ask(plan);
  if (answer.status === "answered" && engine.releasedCohorts().length > before) {
    if (ONLINE) await saveOnlineHistory(answer.plan);
    else appendFileSync(HISTORY, `${JSON.stringify(answer.plan)}\n`);
  }
  return answer;
}

function readJson<T>(name: string): T | null {
  const path = join(OUT_DIR, name);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : null;
}

export const readReport = () => readJson<PipelineReport>("report.json");
export const readResearch = () => readJson<ResearchResult>("research.json");
