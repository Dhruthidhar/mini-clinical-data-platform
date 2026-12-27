import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { count, openDatabase, rows, text } from "./db";
import { judgeEvents, loadReferenceTables, measureObservations, tallyChanges, writeEvents } from "./events";
import { loadRawFile } from "./ingest";
import { judgePatients, writePatients } from "./patients";
import { buildIdMaps, checkForLeaks, removeIdentifiersFromText, type LeakCheck } from "./privacy";
import { loadKey, Pseudonymizer } from "./pseudonyms";
import { RULES, type RuleName } from "./rules";
import { EVENTS, TABLES, type Table, type Tally } from "./schema";

export interface PipelineOptions {
  dataDir: string;
  outDir: string;
  keyPath: string;
  /** Moves all of a patient's dates by the same secret number of days, so the gaps between them stay right. On by default. */
  shiftDates?: boolean;
  /** Cleaning rules to skip. Only the Rule switches page uses this, to show what each rule protects. */
  switchedOff?: RuleName[];
}

export interface PipelineReport {
  finishedAt: string;
  dateShifting: boolean;
  files: { file: Table; read: number; kept: number; rejected: number; removed: number }[];
  rules: { rule: RuleName; file: Table; action: string; why: string; rows: number }[];
  leakCheck: LeakCheck;
  seconds: number;
}

/** Runs every step in order. Each step lives in its own file. */
export async function runPipeline(options: PipelineOptions): Promise<PipelineReport> {
  const started = Date.now();
  const dataDir = resolve(options.dataDir);
  const outDir = resolve(options.outDir);
  const shiftDates = options.shiftDates ?? true;
  const switchedOff = options.switchedOff ?? [];
  if (!existsSync(dataDir)) throw new Error(`Data folder not found: ${dataDir}`);
  if (outDir === dataDir) throw new Error("The output folder must be different from the data folder.");

  mkdirSync(outDir, { recursive: true });
  const store = join(outDir, "clinical.duckdb");
  for (const file of readdirSync(outDir).filter((f) => f.startsWith("clinical.duckdb"))) rmSync(join(outDir, file));

  const report: PipelineReport = {
    finishedAt: "", dateShifting: shiftDates, files: [], rules: [], leakCheck: { valuesChecked: 0, identifiersFound: 0 }, seconds: 0,
  };
  const tally: Tally = (file, rule, rowCount) => {
    const [action, why] = RULES[rule];
    if (rowCount > 0) report.rules.push({ rule, file, action, why, rows: rowCount });
  };

  // Raw data lives only in this in-memory database, which is gone when the run ends.
  const db = await openDatabase();
  try {
    await db.run(`ATTACH ${text(store)} AS clean`);
    await db.run(`CREATE TABLE rejected (file VARCHAR, source_row BIGINT, rule VARCHAR)`);
    for (const table of TABLES) await loadRawFile(db, dataDir, table, tally);

    await judgePatients(db, switchedOff);
    await buildIdMaps(db, new Pseudonymizer(loadKey(options.keyPath)));
    await writePatients(db, shiftDates ? "m.shift_days" : "0", tally);

    if (!switchedOff.includes("identifier_in_text")) await removeIdentifiersFromText(db, tally);
    await loadReferenceTables(db);
    await measureObservations(db);
    for (const table of EVENTS) {
      await judgeEvents(db, table, switchedOff);
      await writeEvents(db, table);
    }

    for (const table of TABLES) {
      await db.run(`INSERT INTO rejected SELECT '${table}', source_row, rule FROM judged_${table} WHERE rule IS NOT NULL`);
      const stopped = await rows<{ rule: RuleName; n: bigint }>(db, `SELECT rule, count(*) AS n FROM judged_${table} WHERE rule IS NOT NULL GROUP BY rule ORDER BY rule`);
      for (const { rule, n } of stopped) tally(table, rule, Number(n));
      const total = (action: string) => report.rules.filter((r) => r.file === table && r.action === action).reduce((sum, r) => sum + r.rows, 0);
      const malformed = report.rules.find((r) => r.file === table && r.rule === "malformed_row")?.rows ?? 0;
      report.files.push({
        file: table,
        read: (await count(db, `SELECT count(*) AS n FROM raw_${table}`)) + malformed,
        kept: await count(db, `SELECT count(*) AS n FROM clean.${table}`),
        rejected: total("rejected"),
        removed: total("removed"),
      });
    }
    await tallyChanges(db, tally);
    report.leakCheck = await checkForLeaks(db);

    // Row numbers point back into the original files, so this log is for the data owner only.
    const reasons = Object.entries(RULES).map(([rule, [action, why]]) => `(${text(rule)}, ${text(action)}, ${text(why)})`).join(", ");
    await db.run(`COPY (SELECT file, source_row, action, rule, why AS reason FROM rejected JOIN (VALUES ${reasons}) AS r(name, action, why) ON name = rule ORDER BY file, source_row)
      TO ${text(join(outDir, "rejected_rows.csv"))} (HEADER)`);
    await db.run(`DETACH clean`);
  } finally {
    db.closeSync();
  }

  report.finishedAt = new Date().toISOString();
  report.seconds = Math.round((Date.now() - started) / 100) / 10;
  writeFileSync(join(outDir, "report.json"), JSON.stringify(report, null, 2));
  return report;
}
