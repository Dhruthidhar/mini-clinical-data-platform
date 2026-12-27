import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hba1cRow, id, KNOWN_ANSWER, madeUpFiles, patientRow, writeFiles, type MadeUpFiles } from "../src/demo/made-up-data";
import { openDatabase, rows } from "../src/pipeline/db";
import { runPipeline } from "../src/pipeline/run";
import { QueryEngine } from "../src/query/engine";
import { independentAnswer } from "../src/research/independent-check";
import { RULES } from "../src/pipeline/rules";
import { RESEARCH_PLAN } from "../src/research/question";

/**
 * Cases taken from published lists: CSV parser suites (csv-spectrum, RFC 4180), the OHDSI
 * Data Quality Dashboard checks, HIPAA Safe Harbor, and OWASP on CSV injection.
 * Every case must give the right answer in BOTH the pipeline and the independent check.
 */
const work = mkdtempSync(join(tmpdir(), "clinical-edge-"));
const keyPath = join(work, "key");
let runs = 0;
beforeAll(() => writeFileSync(keyPath, "k".repeat(64)));
afterAll(() => rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

type Name = keyof MadeUpFiles;

async function run(change: (files: MadeUpFiles) => void, rewrite: (text: string, file: Name) => string | Buffer = (t) => t) {
  const folder = join(work, `run-${++runs}`);
  const [data, out] = [join(folder, "data"), join(folder, "out")];
  const files = madeUpFiles();
  change(files);
  writeFiles(data, files);
  for (const name of Object.keys(files) as Name[]) {
    const path = join(data, `${name}.csv`);
    writeFileSync(path, rewrite(readFileSync(path, "utf8"), name));
  }
  const report = await runPipeline({ dataDir: data, outDir: out, keyPath });
  const engine = await QueryEngine.open(join(out, "clinical.duckdb"));
  const answer = await engine.ask(RESEARCH_PLAN);
  engine.close();
  return { report, out, count: answer.status === "answered" ? answer.count : answer.status, steps: answer.status === "answered" ? answer.steps : [], independent: (await independentAnswer(data)).answer };
}

const metformin = (n: number, date: string, name = "Metformin hydrochloride 500 MG Oral Tablet") => `${date},,${id(n)},,,860975,${name},1,0,1,1,,`;
const diabetes = (n: number, date = "2009-01-05", code = "44054006") => `${date},,${id(n)},,${code},Diabetes`;

/** Adds one patient who has everything needed to be counted, unless the case changes it. */
const patient = (o: { birth?: string; start?: string; drug?: string; code?: string; lab?: string; value?: string; unit?: string }) => (files: MadeUpFiles) => {
  files.patients.push(patientRow(500, o.birth ?? "1960-05-01"));
  files.conditions.push(diabetes(500, "2009-01-05", o.code));
  files.medications.push(metformin(500, o.start ?? "2010-03-10T10:00:00Z", o.drug));
  files.observations.push(hba1cRow(500, o.lab ?? "2011-03-10T10:00:00Z", o.value ?? "7.1", o.unit));
};

describe("the answer survives small steps", () => {
  it("still answers when one metformin patient has no diabetes, and hides that step", async () => {
    const { count, steps } = await run((f) => { f.patients.push(patientRow(500, "1960-05-01")); f.medications.push(metformin(500, "2010-03-10")); });
    expect(count).toBe(KNOWN_ANSWER);
    // 41 adults, 40 with diabetes. Showing both would reveal the one person without it.
    const shown = steps.map((s) => s.patients);
    expect(shown.includes(41) && shown.includes(40)).toBe(false);
    expect(shown).toContain(null);
  });
});

describe("who counts", () => {
  it.each<[string, number, Parameters<typeof patient>[0]]>([
    ["turns 18 on the day metformin starts", 1, { birth: "1992-03-10" }],
    ["turns 18 the day after", 0, { birth: "1992-03-11" }],
    ["born on 29 February, starts on 28 February", 0, { birth: "1992-02-29", start: "2010-02-28T10:00:00Z" }],
    ["born on 29 February, starts on 1 March", 1, { birth: "1992-02-29", start: "2010-03-01T10:00:00Z" }],
    ["HbA1c of 5.71", 1, { value: "5.71" }],
    ["HbA1c of 5.70", 0, { value: "5.70" }],
    ["HbA1c one minute after midnight the next day", 1, { lab: "2010-03-11T00:01:00Z" }],
    ["date written with a time zone offset", 0, { lab: "2010-03-10T23:59:00-05:00" }],
    ["metformin combined with another drug", 1, { drug: "Metformin hydrochloride 500 MG / sitagliptin 50 MG Oral Tablet" }],
    ["metformin in capital letters", 1, { drug: "METFORMIN HYDROCHLORIDE 500 MG ORAL TABLET" }],
    ["prediabetes, which is a different code", 0, { code: "15777000" }],
    ["value with a decimal comma", 0, { value: '"7,1"' }],
    ["value of >14", 0, { value: ">14" }],
    ["value of NaN", 0, { value: "NaN" }],
    ["value of Infinity", 0, { value: "Infinity" }],
    ["value of 0x9", 0, { value: "0x9" }],
    ["value of 1_0", 0, { value: "1_0" }],
    ["negative value", 0, { value: "-7.1" }],
    ["impossibly low value", 0, { value: "0.7" }],
    ["blank unit", 0, { unit: "" }],
    ["mmol/mol value that is really a percentage", 0, { value: "7.1", unit: "mmol/mol" }],
    ["39 mmol/mol, which is 5.72%", 1, { value: "39", unit: "mmol/mol" }],
    ["day and month swapped with slashes", 0, { lab: "13/03/2011" }],
  ])("%s", async (_name, added, change) => {
    const { count, independent } = await run(patient(change));
    expect({ count, independent }).toEqual({ count: KNOWN_ANSWER + added, independent: KNOWN_ANSWER + added });
  });

  it("uses the earliest metformin date even when the file is out of order", async () => {
    const { count, independent } = await run((f) => {
      patient({ start: "2015-01-01T10:00:00Z", lab: "2011-03-10T10:00:00Z" })(f);
      f.medications.push(metformin(500, "2010-01-01T10:00:00Z"));
    });
    expect([count, independent]).toEqual([KNOWN_ANSWER + 1, KNOWN_ANSWER + 1]);
  });

  it("counts a patient once, however many high results they have", async () => {
    const { count } = await run((f) => {
      for (let day = 10; day < 29; day++) f.observations.push(hba1cRow(1, `2012-01-${day}T10:00:00Z`, "8"));
    });
    expect(count).toBe(KNOWN_ANSWER);
  });
});

describe("how the file is written", () => {
  const shuffle = (text: string) => text.split("\n").map((l) => l.split(",").reverse().join(",")).join("\n");
  it.each<[string, (text: string, file: Name) => string | Buffer]>([
    ["byte order mark from Excel", (t) => `\uFEFF${t}`],
    ["Windows line endings", (t) => t.replaceAll("\n", "\r\n")],
    ["no line break at the end", (t) => t.trimEnd()],
    ["blank lines at the end", (t) => `${t}\n\n`],
    ["every field in quotes", (t) => t.trimEnd().split("\n").map((l) => l.split(",").map((c) => `"${c}"`).join(",")).join("\n")],
    ["columns in a different order", shuffle],
    ["an extra unknown column", (t) => t.trimEnd().split("\n").map((l, i) => `${l},${i ? "x" : "EXTRA"}`).join("\n")],
    ["spaces around every field", (t) => t.trimEnd().split("\n").map((l, i) => (i ? l.split(",").map((c) => ` ${c} `).join(",") : l)).join("\n")],
    ["accents and other alphabets", (t) => t.replaceAll("Boston", "São Paulo 東京")],
  ])("%s", async (_name, rewrite) => {
    const { count, independent } = await run(() => {}, rewrite);
    expect({ count, independent }).toEqual({ count: KNOWN_ANSWER, independent: KNOWN_ANSWER });
  });

  it.each<[string, (text: string) => string, RegExp]>([
    ["a completely empty file", () => "", /conditions\.csv/],
    ["semicolons instead of commas", (t) => t.replaceAll(",", ";"), /conditions\.csv/],
    ["the same column twice", (t) => t.replace("STOP", "START"), /conditions\.csv/],
  ])("stops with a clear message: %s", async (_name, rewrite, message) => {
    await expect(run(() => {}, (t, file) => (file === "conditions" ? rewrite(t) : t))).rejects.toThrow(message);
  });

  it("rejects and logs a row with bytes that are not valid text", async () => {
    const { report } = await run(() => {}, (t, file) => (file === "patients" ? Buffer.from(t.replace("Boston", "S\u00e3o"), "latin1") : t));
    expect(report.rules.find((r) => r.rule === "malformed_row")?.rows).toBe(1);
  });

  it("copes with files that have a header but no rows", async () => {
    const { count, report } = await run((f) => { for (const name of Object.keys(f) as Name[]) f[name] = []; });
    expect(count).toBe("refused");
    expect(report.files.every((f) => f.read === 0)).toBe(true);
  });

  it.each([["small", 0], ["large", 60_000]])("stops, instead of losing rows, when a quote is never closed in a %s file", async (_name, extra) => {
    await expect(run((f) => {
      for (let i = 0; i < extra; i++) f.observations.push(hba1cRow(60, `20${10 + (i % 15)}-01-01`, String(5 + (i % 90) / 100)));
      f.observations.splice(extra / 2 + 5, 0, `2011-01-01,${id(60)},,1-1,"never closed,1,x,text`);
    })).rejects.toThrow(/observations\.csv could not be read/);
  });
});

it("has at least one tested example of every cleaning rule", async () => {
  const { report } = await run((f) => {
    const [first] = f.conditions;
    f.patients.push(patientRow(1, "1901-01-01"), patientRow(600, "1960-05-01").replace("1960-05-01,,", "1960-05-01,1950-01-01,"));
    f.patients.push(patientRow(601, "1960-05-01").replace("1960-05-01,,", "1960-05-01,2015-01-01,").replace(/999-10-\d+/, "999-10-1001"));
    f.conditions.push(first, "2009-01-05,,,,1,x", `2009-01-05,,${id(1)},,,No code`, `2009-01-05,2001-01-01,${id(1)},,1,x`, `2009-01-05,soon,${id(1)},,1,x`);
    f.conditions.push("cut,off", `2009-01-05,,${id(999)},,1,x`, `2009-13-05,,${id(1)},,1,x`, `2999-01-05,,${id(1)},,1,x`, `1800-01-05,,${id(1)},,1,x`, `2016-01-05,,${id(601)},,1,x`);
    f.conditions.push(`2009-01-05,,${id(1)},,1,About First1 Last1`);
    f.medications.push(metformin(1, "2012-01-01", "Newbrand 28 Day Pack"));
    f.patients.push(patientRow(602, "1910-05-01"));
    f.conditions.push(`2009-01-05,,${id(602)},,1,x`);
    const day = "2012-01-01";
    f.observations.push(hba1cRow(1, day, ""), hba1cRow(1, day, "high"), hba1cRow(1, day, "7", "mg/dL"), hba1cRow(1, day, "71"), hba1cRow(1, day, "53", "mmol/mol"));
    f.observations.push(`${day},${id(1)},,10834-0,Globulin,2.7,g/L,numeric`, `${day},${id(1)},,1-1,Note,${"long ".repeat(60)},,text`);
    f.observations.push(`${day},${id(1)},,2-2,Enzyme,5,[iU]/L,numeric`);
  });
  const seen = new Set(report.rules.map((r) => r.rule));
  expect(Object.keys(RULES).filter((rule) => !seen.has(rule as keyof typeof RULES))).toEqual([]);
});

describe("privacy of the output", () => {
  it("removes a patient's own name or number written inside a description", async () => {
    const { out } = await run((f) => {
      f.conditions.push(`2009-01-05,,${id(1)},,333,Follow-up for First1 Last1`);
      f.conditions.push(`2009-01-05,,${id(2)},,334,SSN 999-10-1002 on file`);
      f.observations.push(`2011-01-01,${id(3)},,1-1,Note,Call Last3 at 3 Example Street,,text`);
      f.medications.push(metformin(4, "2010-05-05T10:00:00Z", "Metformin for Last4"));
    });
    const db = await openDatabase(join(out, "clinical.duckdb"), true);
    const everything = JSON.stringify([
      await rows(db, "SELECT DISTINCT description FROM conditions"), await rows(db, "SELECT DISTINCT description, text_value FROM observations"),
      await rows(db, "SELECT DISTINCT drug FROM medications"),
    ]);
    db.closeSync();
    expect(everything).not.toMatch(/Last\d|999-10|Example Street/i);
  });

  it("writes no spreadsheet formulas into the rejection log", async () => {
    const { out } = await run((f) => f.conditions.push(`=1+1,,${id(1)},,@SUM(1),"=HYPERLINK(""http://evil.example"")"`));
    const log = readFileSync(join(out, "rejected_rows.csv"), "utf8");
    expect(log).toContain("invalid_date");
    expect(log).not.toMatch(/(^|,)"?[=+@-]/m);
  });
});

describe("both programs agree on random messy data", () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])("mess number %i", async (start) => {
    let seed = start * 7919;
    const pick = <T,>(...list: T[]) => list[(seed = (seed * 48271) % 2147483647) % list.length];
    const { count, independent } = await run((f) => {
      for (let i = 0; i < 400; i++) {
        const n = pick(...Array.from({ length: 60 }, (_, k) => k + 26));
        const date = pick("2009-12-31", "2010-03-10T00:00:00Z", "2010-03-11", "2012-02-30", "2012-02-29T10:00:00Z", "", "2999-01-01", "1890-01-01", "2013-1-5", "20130105");
        const kind = pick("lab", "lab", "lab", "drug", "condition", "patient");
        if (kind === "lab") f.observations.push(hba1cRow(n, date, pick("5.7", "5.8", "7.1", "", "high", "71", "1", "40", "39", "38", " 6.0 ", "6e0", "+6", "0x9", "1_0"), pick("%", "%", "mmol/mol", "", "mg/dL")));
        else if (kind === "drug") f.medications.push(metformin(n, date, pick("Metformin 500 MG", "24 HR metformin 500 MG", "Glipizide 5 MG", "")));
        else if (kind === "condition") f.conditions.push(diabetes(n, date, pick("44054006", "44054006", "15777000", "")));
        else f.patients.push(patientRow(n, pick("1950-05-01", "2001-01-01", "1999-02-29", "")));
      }
    });
    expect(count).toBe(independent);
    expect(independent).toBeGreaterThanOrEqual(KNOWN_ANSWER);
  });
});
