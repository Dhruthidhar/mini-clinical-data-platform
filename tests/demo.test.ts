import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runAttack } from "../src/attack/attack";
import { planFromRules } from "../src/query/english";
import { QUESTIONS, SQL_EXAMPLES } from "../src/components/examples";
import { demoHospital } from "../src/demo/demo-hospital";
import { writeFiles } from "../src/demo/made-up-data";
import { QueryEngine } from "../src/query/engine";
import { planFromSql, SqlProblem } from "../src/query/sql";
import { RESEARCH_PLAN } from "../src/research/question";
import { runAndCheck, type ResearchResult } from "../src/research/run-and-check";

const work = mkdtempSync(join(tmpdir(), "clinical-demo-site-"));
let engine: QueryEngine;
let research: ResearchResult;
beforeAll(async () => {
  writeFiles(join(work, "data"), demoHospital());
  ({ research } = await runAndCheck({ dataDir: join(work, "data"), outDir: join(work, "out"), keyPath: join(work, "key"), madeUp: true }));
  engine = await QueryEngine.open(join(work, "out", "clinical.duckdb"));
});
afterAll(() => {
  engine.close();
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe("the demo that needs no download", () => {
  it("has a known answer that both programs find", () => {
    expect(research).toEqual({ answer: 64, independent: 64, agrees: true, madeUp: true });
  });

  it("shows every kind of reply when the example questions are asked in order", async () => {
    const asked = engine.sandbox();
    await asked.ask(RESEARCH_PLAN);
    const replies = [];
    for (const question of QUESTIONS) replies.push((await asked.ask(planFromRules(question, engine.catalog))).status);
    expect(replies).toEqual(["answered", "answered", "answered", "refused", "invalid"]);
  });

  it("can run the example SQL", async () => {
    for (const { name, sql } of SQL_EXAMPLES) {
      if (name.startsWith("Try to")) await expect(planFromSql(sql, engine.catalog)).rejects.toThrow(SqlProblem);
      else expect((await engine.sandbox().ask(await planFromSql(sql, engine.catalog))).status).toBe("answered");
    }
  });

  it("runs every attack move and exposes nobody", async () => {
    const result = await runAttack(engine, () => {});
    expect(result).toMatchObject({ moves: 10, exposedGroups: 0 });
    expect(result.answered).toBeGreaterThanOrEqual(3);
  });
});

describe("the saved counts for the public website", () => {
  it("show no group under 10, and the research answer that both programs agree on", async () => {
    const { SAVED, savedResult } = await import("../src/server/saved");
    const answers = [SAVED.overview.answer, ...[...SAVED.questions, ...SAVED.sql].map((item) => item.reply.answer)];
    for (const answer of answers) {
      if (answer.status !== "answered") continue;
      for (const n of [answer.count, ...answer.steps.map((s) => s.patients)]) expect(n === null || n >= 10).toBe(true);
    }
    expect(SAVED.attack.result.exposedGroups).toBe(0);
    expect(SAVED.overview.madeUp).toBe(false);
    expect(savedResult()?.answer).toBe(SAVED.overview.independent);
  });

  it("cover every question and query the website offers", async () => {
    const { savedReply, SAVED } = await import("../src/server/saved");
    const { QUESTIONS, SQL_EXAMPLES } = await import("../src/components/examples");
    const { QUESTION } = await import("../src/research/question");
    for (const text of [QUESTION, ...QUESTIONS]) expect(savedReply("questions", text).status).toBe(200);
    for (const text of [SAVED.overview.sql, ...SQL_EXAMPLES.map((e) => e.sql)]) expect(savedReply("sql", text).status).toBe(200);
    expect(savedReply("questions", "How many patients have asthma?").status).toBe(404);
  });
});
