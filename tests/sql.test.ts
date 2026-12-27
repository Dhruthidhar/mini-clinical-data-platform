import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hba1cRow, id, madeUpFiles, writeFiles } from "../src/demo/made-up-data";
import { openDatabase, rows } from "../src/pipeline/db";
import { runPipeline } from "../src/pipeline/run";
import { QueryEngine } from "../src/query/engine";
import type { Criterion, Plan } from "../src/query/plan";
import { planFromSql, SqlProblem, sqlFromPlan } from "../src/query/sql";
import { RESEARCH_PLAN } from "../src/research/question";

const work = mkdtempSync(join(tmpdir(), "clinical-sql-"));
let engine: QueryEngine;
beforeAll(async () => {
  const files = madeUpFiles();
  for (let n = 1; n <= 40; n += 2) files.conditions.push(`2012-0${1 + (n % 9)}-05,,${id(n)},,59621000,Hypertension`);
  for (let n = 20; n <= 60; n++) files.medications.push(`2011-0${1 + (n % 9)}-05T00:00:00Z,,${id(n)},,,1,Lisinopril 10 MG / Aspirin 5 MG Oral Tablet,1,0,1,1,,`);
  for (let n = 5; n <= 50; n++) files.observations.push(hba1cRow(n, `20${10 + (n % 4)}-0${1 + (n % 9)}-10T00:00:00Z`, String(4 + (n % 5))));
  writeFiles(join(work, "data"), files);
  await runPipeline({ dataDir: join(work, "data"), outDir: join(work, "out"), keyPath: join(work, "key") });
  engine = await QueryEngine.open(join(work, "out", "clinical.duckdb"));
});
afterAll(() => {
  engine.close();
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const read = (sql: string) => planFromSql(sql, engine.catalog);
const write = (plan: Plan) => sqlFromPlan(plan, (type, value) => engine.label(type, value));

/** Random plans, including ones nobody would ask. */
function randomPlans(count: number): Plan[] {
  let seed = 99;
  const pick = <T,>(...list: T[]) => list[(seed = (seed * 48271) % 2147483647) % list.length];
  return Array.from({ length: count }, () => {
    const anchor = pick<Plan["anchor"]>(null, { type: "drug", value: "metformin" }, { type: "drug", value: "aspirin" }, { type: "condition", value: "59621000" });
    const criteria = Array.from({ length: pick(1, 2, 3) }, (): Criterion => {
      const when = anchor ? pick("any" as const, "before" as const, "after" as const) : "any";
      const time = { has: pick(true, true, false), when, ...(when !== "any" && pick(true, false) ? { withinDays: pick(30, 183, 365, 900) } : {}) };
      return pick<Criterion>(
        { type: "sex", value: pick("F", "M") }, { type: "condition", value: pick("44054006", "59621000"), ...time }, { type: "drug", value: pick("metformin", "lisinopril"), ...time },
        { type: "lab", value: "4548-4", op: pick(">", ">=", "<", "<="), threshold: pick(5, 5.7, 7), ...time },
      );
    });
    const age = pick(null, { min: 18, max: null }, { min: null, max: 50 }, { min: 12, max: 60 });
    return { anchor, ageAtAnchor: anchor ? age : null, criteria };
  });
}

describe("SQL and plans say the same thing", () => {
  it("reads back exactly what it writes", async () => {
    for (const plan of [RESEARCH_PLAN, ...randomPlans(200)]) expect(await read(write(plan))).toEqual(plan);
  });

  it("writes SQL that gives the same count when a real database runs it", async () => {
    const db = await openDatabase();
    await db.run(`ATTACH '${join(work, "out", "clinical.duckdb").replaceAll("\\", "/")}' AS s (READ_ONLY)`);
    // The tables people see list each ingredient of a combined drug on its own row.
    await db.run(`CREATE VIEW patients AS FROM s.patients; CREATE VIEW conditions AS FROM s.conditions; CREATE VIEW observations AS FROM s.observations;
      CREATE VIEW medications AS SELECT patient_key, start_date, age, unnest(string_split(drug, ' + ')) AS drug FROM s.medications`);
    let compared = 0;
    for (const plan of [RESEARCH_PLAN, ...randomPlans(200)]) {
      const answer = await engine.sandbox().ask(plan);
      if (answer.status !== "answered") continue;
      const [row] = await rows<Record<string, bigint>>(db, write(plan));
      expect(Number(Object.values(row)[0]), write(plan)).toBe(answer.count);
      compared++;
    }
    db.closeSync();
    expect(compared).toBeGreaterThan(50);
  });
});

describe("other ways people write the same SQL", () => {
  const diabetes: Criterion = { type: "condition", value: "44054006", has: true, when: "any" };
  const plan = (criteria: Criterion[], rest: Partial<Plan> = {}): Plan => ({ anchor: null, ageAtAnchor: null, criteria, ...rest });
  it.each<[string, Plan]>([
    ["SELECT COUNT(DISTINCT patient_key) FROM conditions WHERE code = '44054006'", plan([diabetes])],
    ["select count(distinct c.patient_key) as n from Conditions c where c.description = 'diabetes';", plan([diabetes])],
    ["SELECT COUNT(*) FROM patients WHERE sex = 'F' AND patient_key IN (SELECT patient_key FROM conditions WHERE code = '44054006')", plan([{ type: "sex", value: "F" }, diabetes])],
    ["SELECT COUNT(*) FROM patients WHERE patient_key NOT IN (SELECT patient_key FROM conditions WHERE code = '44054006')", plan([{ ...diabetes, has: false }])],
    ["SELECT COUNT(DISTINCT p.patient_key) FROM patients p JOIN conditions c ON c.patient_key = p.patient_key JOIN medications m USING (patient_key) WHERE c.code = '44054006' AND m.drug = 'Metformin'", plan([diabetes, { type: "drug", value: "metformin", has: true, when: "any" }])],
    ["SELECT COUNT(DISTINCT c.patient_key) FROM conditions c, observations o WHERE c.patient_key = o.patient_key AND c.code = '44054006' AND o.code = '4548-4' AND 5.7 < o.value", plan([diabetes, { type: "lab", value: "4548-4", op: ">", threshold: 5.7, has: true, when: "any" }])],
    ["SELECT COUNT(*) FROM patients p JOIN (SELECT patient_key, arg_min(age, start_date) AS a FROM medications WHERE drug = 'metformin' GROUP BY patient_key) f USING (patient_key) WHERE f.a BETWEEN 18 AND 40", plan([], { anchor: { type: "drug", value: "metformin" }, ageAtAnchor: { min: 18, max: 40 } })],
  ])("%s", async (sql, expected) => {
    expect(await read(sql)).toEqual(expected);
  });
});

describe("SQL that must not work", () => {
  const F = "WITH f AS (SELECT patient_key, MIN(start_date) AS day, MIN(age) AS age FROM medications WHERE drug = 'metformin' GROUP BY patient_key) SELECT COUNT(DISTINCT o.patient_key) FROM observations o JOIN f USING (patient_key) WHERE o.code = '4548-4' AND o.value > 5.7";
  const D = "SELECT COUNT(DISTINCT patient_key) FROM conditions WHERE code = '44054006'";
  it.each<[string, string]>([
    ["shows records", "SELECT * FROM patients"],
    ["shows IDs", "SELECT patient_key FROM patients WHERE sex = 'F'"],
    ["adds a column to the count", "SELECT COUNT(*), MIN(birth_date) FROM patients WHERE sex = 'F'"],
    ["finds the largest value", "SELECT MAX(value) FROM observations WHERE code = '4548-4'"],
    ["counts something else", "SELECT COUNT(DISTINCT code) FROM conditions"],
    ["counts rows instead of patients", "SELECT COUNT(*) FROM conditions WHERE code = '44054006'"],
    ["picks one patient", "SELECT COUNT(*) FROM patients WHERE patient_key = 'abc'"],
    ["filters on birth date", "SELECT COUNT(*) FROM patients WHERE birth_date = '1950-05-01'"],
    ["filters on race", "SELECT COUNT(*) FROM patients WHERE race = 'white'"],
    ["groups", `${D} GROUP BY start_date`],
    ["uses HAVING", `${D} HAVING COUNT(*) < 5`],
    ["uses LIMIT", `${D} LIMIT 1`],
    ["uses FILTER", "SELECT COUNT(DISTINCT patient_key) FILTER (WHERE code = '1') FROM conditions WHERE code = '44054006'"],
    ["uses UNION", `${D} UNION ALL ${D}`],
    ["uses OR", `${D} OR 1 = 1`],
    ["compares constants", `${D} AND 1 = 1`],
    ["hides a join that is never made", "SELECT COUNT(DISTINCT p.patient_key) FROM patients p, conditions c WHERE c.code = '44054006'"],
    ["uses an outer join", "SELECT COUNT(DISTINCT p.patient_key) FROM patients p LEFT JOIN conditions c USING (patient_key) WHERE c.code = '44054006'"],
    ["forgets to match the patient", "SELECT COUNT(*) FROM patients p WHERE EXISTS (SELECT 1 FROM conditions c WHERE c.code = '44054006')"],
    ["matches a table with itself", "SELECT COUNT(*) FROM patients p WHERE EXISTS (SELECT 1 FROM conditions c WHERE c.patient_key = c.patient_key AND c.code = '44054006')"],
    ["samples patients", "SELECT COUNT(DISTINCT patient_key) FROM conditions TABLESAMPLE 10% WHERE code = '44054006'"],
    ["reads a file", "SELECT COUNT(*) FROM read_csv('patients.csv')"],
    ["reads a file as a table", "SELECT COUNT(*) FROM 'patients.csv'"],
    ["reads system tables", "SELECT COUNT(*) FROM information_schema.tables"],
    ["reaches another schema", "SELECT COUNT(*) FROM secret.patients WHERE sex = 'F'"],
    ["deletes", "DROP TABLE patients"],
    ["hides a second statement", `${D}; DROP TABLE patients`],
    ["copies data out", "COPY patients TO 'x.csv'"],
    ["changes settings", "SET enable_external_access = true"],
    ["breaks out of a string", "SELECT COUNT(*) FROM patients WHERE sex = 'F' OR '1'='1'"],
    ["uses LIKE", "SELECT COUNT(DISTINCT patient_key) FROM conditions WHERE description LIKE '%'"],
    ["asks about a rare description", "SELECT COUNT(DISTINCT patient_key) FROM conditions WHERE description = 'No such thing'"],
    ["uses a calendar date", `${D} AND start_date > '2010-01-01'`],
    ["uses months", `${F} AND o.taken_date > f.day AND o.taken_date <= f.day + INTERVAL 6 MONTH`],
    ["includes the same day", `${F} AND o.taken_date >= f.day`],
    ["limits time without a direction", `${F} AND o.taken_date <= f.day + 183`],
    ["uses two limits on one value", `${F} AND o.value < 9`],
    ["leaves a table empty of meaning", "SELECT COUNT(DISTINCT patient_key) FROM conditions"],
    ["is not SQL", "how many patients have diabetes?"],
    ["is empty", ""],
  ])("%s", async (_name, sql) => {
    await expect(read(sql)).rejects.toThrow(SqlProblem);
  });

  it("gives SQL no way around the limit of 10", async () => {
    const narrow = await read(`${F} AND f.age >= 71`);
    expect((await engine.sandbox().ask(narrow)).status).toBe("refused");
    const rare = await read("SELECT COUNT(DISTINCT patient_key) FROM conditions WHERE code = '999'");
    expect(await engine.sandbox().ask(rare)).toMatchObject({ status: "refused", reason: "small_count" });
  });
});
