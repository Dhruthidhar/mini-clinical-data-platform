import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runAttack, type AttackMove } from "../attack/attack";
import { QUESTIONS, SQL_EXAMPLES } from "../components/examples";
import type { PipelineReport } from "../pipeline/run";
import { QueryEngine } from "../query/engine";
import { sqlFromPlan } from "../query/sql";
import { QUESTION, RESEARCH_PLAN } from "../research/question";
import type { ResearchResult } from "../research/run-and-check";
import { replyToQuestion, replyToSql } from "../server/replies";
import type { SavedAnswers } from "../server/saved";

/**
 * Saves the counts the public website shows, from the last pipeline run. Everything goes through
 * one privacy history, attack included, because anyone can combine all the numbers in this file.
 */
async function main() {
  const out = resolve(process.env.CLINICAL_OUT ?? "out");
  const read = <T,>(name: string) => JSON.parse(readFileSync(join(out, name), "utf8")) as T;
  const research = read<ResearchResult>("research.json");
  if (research.madeUp || !research.agrees) throw new Error("Only a checked answer from the given data can be saved.");

  const engine = await QueryEngine.open(join(out, "clinical.duckdb"));
  const ask = (plan: unknown) => engine.ask(plan);
  const answer = await ask(RESEARCH_PLAN);
  const sql = sqlFromPlan(RESEARCH_PLAN, (type, value) => engine.label(type, value));

  const questions: SavedAnswers["questions"] = [];
  for (const text of [QUESTION, ...QUESTIONS]) questions.push({ text, reply: await replyToQuestion(text, engine, ask) });
  const sqlReplies: SavedAnswers["sql"] = [];
  for (const text of [sql, ...SQL_EXAMPLES.map((e) => e.sql)]) sqlReplies.push({ text, reply: await replyToSql(text, engine, ask) });
  const moves: AttackMove[] = [];
  const result = await runAttack(engine, (move) => moves.push(move), engine);
  if (result.exposedGroups > 0) throw new Error("Together these counts would reveal a small group, so nothing was saved.");

  const saved: SavedAnswers = {
    overview: { report: read<PipelineReport>("report.json"), answer, patients: engine.totalPatients, sql, independent: research.independent, madeUp: false },
    questions, sql: sqlReplies, attack: { moves, result },
  };
  engine.close();
  mkdirSync("results", { recursive: true });
  writeFileSync("results/given-data.json", `${JSON.stringify(saved, null, 2)}\n`);
  for (const { text, reply } of [...questions, ...sqlReplies]) console.log(reply.answer.status === "answered" ? reply.answer.count : reply.answer.status, "|", text.replace(/\s+/g, " ").slice(0, 90));
  for (const move of moves) console.log(`Attack: ${move.tactic} | ${move.outcome} | ${move.detail}`);
  console.log(`${result.blocked} of ${result.moves} attacks blocked, ${result.exposedGroups} small groups exposed.`);
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
