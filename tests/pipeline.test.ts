import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runBadInputs } from "../src/demo/bad-inputs";
import { hba1cRow, id, KNOWN_ANSWER, madeUpFiles, patientRow, writeFiles } from "../src/demo/made-up-data";
import { openDatabase, rows } from "../src/pipeline/db";
import { runPipeline } from "../src/pipeline/run";
import { QueryEngine } from "../src/query/engine";
import { independentAnswer } from "../src/research/independent-check";
import { RESEARCH_PLAN } from "../src/research/question";

const work = mkdtempSync(join(tmpdir(), "clinical-test-"));
const data = join(work, "data");
const keyPath = join(work, "key");
afterAll(() => rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

async function read<T>(out: string, sql: string): Promise<T[]> {
  const db = await openDatabase(join(work, out, "clinical.duckdb"), true);
  try {
    return await rows<T>(db, sql);
  } finally {
    db.closeSync();
  }
}

async function answer(out: string) {
  const engine = await QueryEngine.open(join(work, out, "clinical.duckdb"));
  try {
    return await engine.ask(RESEARCH_PLAN);
  } finally {
    engine.close();
  }
}

beforeAll(async () => {
  const files = madeUpFiles();
  files.patients[0] = files.patients[0].replace("-05-01,,", "-05-01,2015-06-01,");
  files.patients.push(patientRow(90, "1912-05-01"));
  files.conditions.push(`2009-01-05,,${id(90)},,1,Old`);
  files.observations.push(`2011-05-01T08:00:00Z,${id(3)},,10834-0,Globulin,2.7,g/L,numeric`);
  files.observations.push(`2011-05-01T08:00:00Z,${id(3)},,10834-0,Globulin,27,g/L,numeric`);
  files.observations.push(`2011-05-01T08:00:00Z,${id(3)},,29303009,ECG,"${"0.01 -0.02 ".repeat(50)}",,text`);
  // Differs from patient 1's prescription only in price, so it is not a duplicate.
  files.medications.push(files.medications[0].replace(",1.00,0.00,1,1.00,", ",9.00,0.00,1,9.00,"));
  writeFiles(data, files);
  await runPipeline({ dataDir: data, outDir: join(work, "shifted"), keyPath });
  await runPipeline({ dataDir: data, outDir: join(work, "plain"), keyPath, shiftDates: false });
});

describe("pipeline", () => {
  it("finds the known answer, and the independent check agrees", async () => {
    expect(await answer("shifted")).toMatchObject({ status: "answered", count: KNOWN_ANSWER });
    expect((await independentAnswer(data)).answer).toBe(KNOWN_ANSWER);
  });

  it("gives the same answer with and without date shifting", async () => {
    expect(await answer("plain")).toEqual(await answer("shifted"));
  });

  it("includes the last day of a time limit, not the day after, with and without shifting", async () => {
    // Every counted patient has metformin on 2010-03-10 and HbA1c on 2011-03-10: 365 days.
    for (const out of ["plain", "shifted"]) {
      const engine = await QueryEngine.open(join(work, out, "clinical.duckdb"));
      const within = async (withinDays: number) => engine.sandbox().ask({ ...RESEARCH_PLAN, criteria: RESEARCH_PLAN.criteria.map((c) => (c.type === "lab" ? { ...c, withinDays } : c)) });
      expect(await within(365)).toMatchObject({ status: "answered", count: KNOWN_ANSWER });
      expect(await within(364)).toMatchObject({ status: "refused" });
      engine.close();
    }
  });

  it("moves all of one patient's dates by the same amount across all four files, and never by zero", async () => {
    const sql = `SELECT p.patient_key AS k, p.death_date::VARCHAR AS d, min(c.start_date)::VARCHAR AS c, min(m.start_date)::VARCHAR AS m, min(o.taken_date)::VARCHAR AS o
      FROM patients p JOIN conditions c USING (patient_key) JOIN medications m USING (patient_key) JOIN observations o USING (patient_key) GROUP BY ALL ORDER BY k`;
    type Dates = { k: string; d: string | null; c: string; m: string; o: string };
    const [before, after] = [await read<Dates>("plain", sql), await read<Dates>("shifted", sql)];
    const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000;
    let deaths = 0;
    before.forEach((row, i) => {
      const moved = days(row.c, after[i].c);
      expect(moved).not.toBe(0);
      expect([days(row.m, after[i].m), days(row.o, after[i].o)]).toEqual([moved, moved]);
      if (!row.d) return;
      deaths++;
      expect(days(row.d, after[i].d!)).toBe(moved);
    });
    expect(deaths).toBe(1);
  });

  it("keeps only what questions need about a patient", async () => {
    const [patient] = await read<Record<string, unknown>>("shifted", "SELECT * FROM patients LIMIT 1");
    expect(Object.keys(patient)).toEqual(["patient_key", "name_id", "address_id", "ssn_id", "drivers_id", "passport_id", "birth_year", "death_date", "sex"]);
  });

  it("does not show how far over 90 someone is", async () => {
    expect(await read("shifted", "SELECT c.age::INTEGER AS age, p.birth_year FROM conditions c JOIN patients p USING (patient_key) WHERE c.code = '1'")).toEqual([{ age: 90, birth_year: null }]);
  });

  it("corrects a wrong globulin label but converts a real one", async () => {
    const found = await read<{ value: number; unit: string }>("shifted", "SELECT value, unit FROM observations WHERE code = '10834-0'");
    expect(found).toHaveLength(2);
    for (const { value, unit } of found) {
      expect(value).toBeCloseTo(2.7);
      expect(unit).toBe("g/dL");
    }
  });

  it("drops ECG traces, which are unique to one person", async () => {
    expect(await read("shifted", "SELECT text_value FROM observations WHERE code = '29303009'")).toEqual([{ text_value: null }]);
  });

  it("keeps rows that differ only in a column we do not store", async () => {
    const [{ n }] = await read<{ n: bigint }>("shifted", "SELECT count(*) AS n FROM medications");
    expect(Number(n)).toBe(53);
  });

  it("leaves no original identifier in any output file", () => {
    for (const file of ["clinical.duckdb", "report.json", "rejected_rows.csv"]) {
      const bytes = readFileSync(join(work, "shifted", file)).toString("latin1");
      for (const secret of [id(1), "999-10-1001", "S10000001", "X10000001X", "Last1", "Example Street"]) expect(bytes).not.toContain(secret);
    }
  });

  it("explains a missing column instead of guessing", async () => {
    const broken = join(work, "broken");
    writeFiles(broken, madeUpFiles());
    writeFileSync(join(broken, "conditions.csv"), "START,STOP,PATIENT\n2009-01-05,,x\n");
    await expect(runPipeline({ dataDir: broken, outDir: join(work, "o"), keyPath })).rejects.toThrow("conditions.csv is missing these columns: ENCOUNTER, CODE, DESCRIPTION");
  });

  it("handles every bad input", async () => {
    const failures = (await runBadInputs()).filter((r) => !r.handled);
    expect(failures).toEqual([]);
  });

  it("independent check copes with quoted commas and line breaks", async () => {
    const quoted = join(work, "quoted");
    const files = madeUpFiles();
    files.observations.unshift(`2011-01-01T00:00:00Z,${id(60)},,1-1,"a, ""b""\nc",x,,text`);
    files.observations.push(hba1cRow(31, "2012-01-01T00:00:00Z", "8.0"));
    writeFiles(quoted, files);
    expect((await independentAnswer(quoted)).answer).toBe(KNOWN_ANSWER + 1);
  });
});
