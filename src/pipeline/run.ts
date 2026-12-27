import type { DuckDBConnection } from "@duckdb/node-api";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { count, openDatabase, rows, text } from "./db";
import { genericDrugName } from "./drug-names";
import { PINNED_UNITS, PLAUSIBLE, UNIT_ALIASES, UNIT_RULES } from "./lab-rules";
import { Pseudonymizer, loadKey, type IdKind } from "./pseudonyms";
import { RULES, type RuleName } from "./rules";

const COLUMNS = {
  patients: ["Id", "BIRTHDATE", "DEATHDATE", "SSN", "DRIVERS", "PASSPORT", "FIRST", "LAST", "MAIDEN", "RACE", "ETHNICITY", "GENDER", "ADDRESS", "CITY", "STATE", "ZIP"],
  conditions: ["START", "STOP", "PATIENT", "ENCOUNTER", "CODE", "DESCRIPTION"],
  medications: ["START", "STOP", "PATIENT", "ENCOUNTER", "CODE", "DESCRIPTION"],
  observations: ["DATE", "PATIENT", "ENCOUNTER", "CODE", "DESCRIPTION", "VALUE", "UNITS", "TYPE"],
} as const;

type Table = keyof typeof COLUMNS;
type EventTable = Exclude<Table, "patients">;
const TABLES = Object.keys(COLUMNS) as Table[];
const EVENTS: EventTable[] = ["conditions", "medications", "observations"];

/** Text longer than this is a recording or a note, not a category. */
const LONG_TEXT = 200;

export interface PipelineOptions {
  dataDir: string;
  outDir: string;
  keyPath: string;
  /** Bonus: move each patient's dates by a secret number of days. On by default. */
  shiftDates?: boolean;
  /** For the demo only: rules to switch off, to show what each one protects. */
  switchedOff?: RuleName[];
}

export interface PipelineReport {
  finishedAt: string;
  dateShifting: boolean;
  files: { file: Table; read: number; kept: number; rejected: number; removed: number }[];
  rules: { rule: RuleName; file: Table; action: string; why: string; rows: number }[];
  leakCheck: { valuesChecked: number; identifiersFound: number };
  seconds: number;
}

/** Checks a row against each rule in turn and gives the name of the first one it breaks. */
const firstBroken = (checks: [RuleName, string][], switchedOff: RuleName[]) => {
  const active = checks.filter(([rule]) => !switchedOff.includes(rule));
  return active.length ? `CASE ${active.map(([rule, test]) => `WHEN ${test} THEN '${rule}'`).join("\n             ")} END` : "NULL";
};

type Tally = (file: Table, rule: RuleName, rowCount: number) => void;

// ---------- SQL fragments ----------

/** Reads the calendar date as written. A trailing time is ignored, never converted. */
const asDate = (column: string) =>
  `CASE WHEN regexp_matches(${column}, '^\\d{4}-\\d{2}-\\d{2}([T ].*)?$') THEN TRY_CAST(left(${column}, 10) AS DATE) END`;

/** Whole years between two dates, the way people count birthdays. */
const ageInYears = (birth: string, on: string) =>
  `(date_diff('year', ${birth}, ${on}) - CASE WHEN strftime(${on}, '%m%d') < strftime(${birth}, '%m%d') THEN 1 ELSE 0 END)`;

// ---------- 1. Ingestion ----------

async function loadRawFile(db: DuckDBConnection, dataDir: string, table: Table, tally: Tally) {
  const path = join(dataDir, `${table}.csv`);
  if (!existsSync(path)) throw new Error(`Missing file: ${table}.csv was not found in ${dataDir}`);
  const source = `read_csv(${text(path)}, header = true, all_varchar = true, delim = ',', quote = '"', escape = '"',
    store_rejects = true, rejects_table = 'malformed_${table}', rejects_scan = 'scan_${table}')`;

  const unreadable = (error: unknown) =>
    new Error(`${table}.csv could not be read as a comma-separated file. Look for a quote that is never closed.`, { cause: error });

  const found = (await rows<{ column_name: string }>(db, `DESCRIBE SELECT * FROM ${source}`).catch((error) => { throw unreadable(error); })).map((r) => r.column_name);
  const missing = COLUMNS[table].filter((c) => !found.includes(c));
  if (missing.length) throw new Error(`${table}.csv is missing these columns: ${missing.join(", ")}`);

  // Blank and whitespace-only fields become NULL, so later rules see one kind of "empty".
  const cleaned = COLUMNS[table].map((c) => `nullif(trim("${c}"), '') AS "${c}"`).join(", ");
  // The fingerprint covers every column in the file, including ones we do not keep. Two
  // prescriptions that differ only in cost are different rows, not duplicates.
  const everything = found.map((c) => `coalesce(trim("${c.replaceAll('"', '""')}"), chr(0))`).join(", ");
  await db.run(`CREATE TABLE raw_${table} AS
    SELECT row_number() OVER () AS source_row, md5(concat_ws(chr(1), ${everything})) AS fingerprint, ${cleaned} FROM ${source}`).catch((error) => { throw unreadable(error); });

  // An unclosed quote swallows every line after it, so going on would lose rows without a trace.
  const [open] = await rows<{ line: bigint }>(db, `SELECT line FROM malformed_${table} WHERE error_message ILIKE '%unterminated quote%' ORDER BY line LIMIT 1`);
  if (open) throw new Error(`${table}.csv could not be read past line ${open.line}: a quote is opened there and never closed.`);

  await db.run(`INSERT INTO rejected SELECT DISTINCT '${table}', line, 'malformed_row' FROM malformed_${table}`);
  tally(table, "malformed_row", await count(db, `SELECT count(DISTINCT line) AS n FROM malformed_${table}`));
}

// ---------- 2. Patients ----------

async function judgePatients(db: DuckDBConnection, switchedOff: RuleName[]) {
  // Without the conflict rule, the newest row for a patient would quietly win.
  const order = switchedOff.includes("conflicting_patient") ? "source_row DESC" : "source_row";
  await db.run(`
    CREATE TABLE judged_patients AS
    WITH parsed AS (
      SELECT *, ${asDate('"BIRTHDATE"')} AS birth, ${asDate('"DEATHDATE"')} AS death
      FROM raw_patients
    ), valid AS (
      SELECT *, CASE
        WHEN "Id" IS NULL THEN 'missing_patient'
        WHEN birth IS NULL THEN 'invalid_date'
        WHEN birth > current_date THEN 'future_date' END AS problem
      FROM parsed
    )
    SELECT *, coalesce(problem, CASE
        WHEN row_number() OVER same_person > 1 AND fingerprint = first_value(fingerprint) OVER same_person THEN 'exact_duplicate'
        WHEN row_number() OVER same_person > 1 THEN 'conflicting_patient' END) AS rule
    FROM valid
    WINDOW same_person AS (PARTITION BY "Id", problem IS NULL ORDER BY ${order})`);
}

// ---------- 3. Pseudonyms ----------

const NAME = `nullif(concat_ws(' ', "FIRST", "LAST", "MAIDEN"), '')`;
const ADDRESS = `nullif(concat_ws(', ', "ADDRESS", "CITY", "STATE", "ZIP"), '')`;

async function buildIdMaps(db: DuckDBConnection, pseudonymizer: Pseudonymizer) {
  const sources: Record<IdKind, string> = {
    patient: `SELECT "Id" AS v FROM judged_patients WHERE rule IS NULL`,
    encounter: EVENTS.map((t) => `SELECT "ENCOUNTER" AS v FROM raw_${t}`).join(" UNION "),
    name: `SELECT ${NAME} AS v FROM raw_patients`,
    address: `SELECT ${ADDRESS} AS v FROM raw_patients`,
    ssn: `SELECT "SSN" AS v FROM raw_patients`,
    drivers: `SELECT "DRIVERS" AS v FROM raw_patients`,
    passport: `SELECT "PASSPORT" AS v FROM raw_patients`,
  };
  await db.run(`CREATE TABLE id_map (kind VARCHAR, raw VARCHAR, made_up VARCHAR, shift_days INTEGER)`);
  const appender = await db.createAppender("id_map");
  for (const kind of Object.keys(sources) as IdKind[]) {
    const values = await rows<{ v: string }>(db, `SELECT DISTINCT v FROM (${sources[kind]}) WHERE v IS NOT NULL`);
    for (const { v } of values) {
      appender.appendVarchar(kind);
      appender.appendVarchar(v);
      appender.appendVarchar(pseudonymizer.id(kind, v));
      appender.appendInteger(kind === "patient" ? pseudonymizer.shiftDays(v) : 0);
      appender.endRow();
    }
  }
  appender.closeSync();
}

const madeUp = (kind: IdKind, column: string) =>
  `(SELECT made_up FROM id_map WHERE kind = '${kind}' AND raw = ${column})`;

async function writePatients(db: DuckDBConnection, shift: string, tally: Tally) {
  await db.run(`
    CREATE TABLE known_patients AS
    SELECT p."Id" AS raw_id, m.made_up AS patient_key, ${shift} AS shift_days, p.birth,
           CASE WHEN p.death >= p.birth THEN p.death END AS death
    FROM judged_patients p JOIN id_map m ON m.kind = 'patient' AND m.raw = p."Id" WHERE p.rule IS NULL`);
  await db.run(`
    CREATE TABLE clean.patients AS
    SELECT k.patient_key,
           ${madeUp("name", NAME)} AS name_id, ${madeUp("address", ADDRESS)} AS address_id,
           ${madeUp("ssn", '"SSN"')} AS ssn_id, ${madeUp("drivers", '"DRIVERS"')} AS drivers_id,
           ${madeUp("passport", '"PASSPORT"')} AS passport_id,
           k.birth + k.shift_days AS birth_date, k.death + k.shift_days AS death_date,
           p."GENDER" AS sex, p."RACE" AS race, p."ETHNICITY" AS ethnicity
    FROM judged_patients p JOIN known_patients k ON k.raw_id = p."Id" WHERE p.rule IS NULL
    ORDER BY k.patient_key`);
  tally("patients", "death_before_birth",
    await count(db, `SELECT count(*) AS n FROM judged_patients WHERE rule IS NULL AND "DEATHDATE" IS NOT NULL AND (death IS NULL OR death < birth)`));
  tally("patients", "shared_ssn",
    await count(db, `SELECT coalesce(sum(c), 0) AS n FROM (SELECT count(*) AS c FROM judged_patients WHERE rule IS NULL AND "SSN" IS NOT NULL GROUP BY "SSN" HAVING c > 1)`));
}

/** Cuts the patient's own name, address and ID numbers out of free text. The row itself is kept. */
async function removeIdentifiersFromText(db: DuckDBConnection, tally: Tally) {
  await db.run(`
    CREATE TABLE own_identifiers AS
    SELECT "Id" AS id, list_filter([lower("LAST"), lower("MAIDEN"), lower("ADDRESS"), lower("SSN"), lower("DRIVERS"), lower("PASSPORT"), lower("Id")], lambda x: length(x) >= 3) AS telling,
           list_filter(["FIRST", "LAST", "MAIDEN", "ADDRESS", "SSN", "DRIVERS", "PASSPORT", "Id"], lambda x: length(x) >= 2) AS every_one
    FROM judged_patients WHERE rule IS NULL`);
  for (const table of EVENTS) {
    const columns = table === "observations" ? ['"DESCRIPTION"', '"VALUE"'] : ['"DESCRIPTION"'];
    const whole = (list: string) => `'(?i)(^|[^\\pL\\pN])(' || array_to_string(list_transform(${list}, lambda x: regexp_escape(x)), '|') || ')($|[^\\pL\\pN])'`;
    let changed = 0;
    for (const column of columns) {
      // The quick test finds candidates. The slower one insists on whole words.
      const hit = `list_bool_or(list_transform(telling, lambda x: contains(lower(${column}), x))) AND regexp_matches(${column}, ${whole("telling")})`;
      const where = `FROM own_identifiers WHERE id = "PATIENT" AND length(${column}) <= ${LONG_TEXT} AND ${column} LIKE '% %' AND ${hit}`;
      changed += await count(db, `SELECT count(*) AS n FROM raw_${table} t WHERE EXISTS (SELECT 1 ${where})`);
      // Twice, because "First Last" share the space between them and one pass sees only the first.
      const cutOnce = (text: string) => `regexp_replace(${text}, ${whole("every_one")}, '\\1[removed]\\3', 'g')`;
      const cut = cutOnce(cutOnce(column));
      await db.run(`UPDATE raw_${table} SET ${column} = ${cut} ${where}`);
    }
    tally(table, "identifier_in_text", changed);
  }
}

// ---------- 4. Normalisation ----------

async function loadReferenceTables(db: DuckDBConnection) {
  await db.run(`CREATE TABLE drug_map (raw VARCHAR, generic VARCHAR, resolved BOOLEAN)`);
  const drugs = await rows<{ d: string }>(db, `SELECT DISTINCT "DESCRIPTION" AS d FROM raw_medications WHERE "DESCRIPTION" IS NOT NULL`);
  const appender = await db.createAppender("drug_map");
  for (const { d } of drugs) {
    const { generic, resolved } = genericDrugName(d);
    appender.appendVarchar(d);
    appender.appendVarchar(generic);
    appender.appendBoolean(resolved);
    appender.endRow();
  }
  appender.closeSync();

  await db.run(`CREATE TABLE unit_alias (a VARCHAR, b VARCHAR)`);
  for (const [a, b] of UNIT_ALIASES) await db.run(`INSERT INTO unit_alias VALUES (${text(a)}, ${text(b)})`);

  await db.run(`CREATE TABLE unit_rule (code VARCHAR, from_unit VARCHAR, to_unit VARCHAR, factor DOUBLE, shift DOUBLE, above DOUBLE, up_to DOUBLE, rule VARCHAR)`);
  for (const r of UNIT_RULES)
    await db.run(`INSERT INTO unit_rule VALUES (${text(r.code)}, ${text(r.from)}, ${text(r.to)}, ${r.factor}, ${r.offset}, ${r.above}, ${r.upTo}, '${r.rule}')`);

  await db.run(`CREATE TABLE plausible (code VARCHAR, lo DOUBLE, hi DOUBLE)`);
  for (const p of PLAUSIBLE) await db.run(`INSERT INTO plausible VALUES (${text(p.code)}, ${p.min}, ${p.max})`);

  // The standard unit for each test: ours if pinned, otherwise the most common in the file.
  await db.run(`
    CREATE TABLE standard_unit AS
    SELECT "CODE" AS code, arg_max(unit, n) AS unit FROM (
      SELECT "CODE", coalesce(b, "UNITS") AS unit, count(*) AS n
      FROM raw_observations LEFT JOIN unit_alias ON a = "UNITS"
      WHERE "TYPE" = 'numeric' AND "UNITS" IS NOT NULL GROUP BY ALL) GROUP BY "CODE"`);
  for (const [code, unit] of Object.entries(PINNED_UNITS)) {
    await db.run(`DELETE FROM standard_unit WHERE code = ${text(code)}`);
    await db.run(`INSERT INTO standard_unit VALUES (${text(code)}, ${text(unit)})`);
  }
}

/** Works out value and unit for each observation before the rules look at them. */
async function measureObservations(db: DuckDBConnection) {
  const pinned = Object.keys(PINNED_UNITS).map(text).join(", ");
  await db.run(`
    CREATE TABLE measured_observations AS
    WITH typed AS (
      SELECT o.*, coalesce(o."TYPE" = 'numeric', false) OR coalesce(o."CODE" IN (${pinned}), false) AS is_number,
             CASE WHEN regexp_matches(o."VALUE", '^[+-]?(\\d+\\.?\\d*|\\.\\d+)([eE][+-]?\\d+)?$') THEN TRY_CAST(o."VALUE" AS DOUBLE) END AS number, coalesce(a.b, o."UNITS") AS unit, a.b IS NOT NULL AS respelled
      FROM raw_observations o LEFT JOIN unit_alias a ON a.a = o."UNITS"
    )
    SELECT t.* EXCLUDE (unit, number),
           t.number, coalesce(r.to_unit, t.unit) AS unit, r.rule AS unit_change,
           CASE WHEN r.code IS NULL THEN t.number ELSE t.number * r.factor + r.shift END AS amount,
           s.unit AS wanted_unit, p.lo, p.hi
    FROM typed t
    LEFT JOIN unit_rule r ON r.code = t."CODE" AND r.from_unit = t.unit AND t.number > r.above AND t.number <= r.up_to
    LEFT JOIN standard_unit s ON s.code = t."CODE"
    LEFT JOIN plausible p ON p.code = t."CODE"`);
}

const EVENT_CHECKS: [RuleName, string][] = [
  ["missing_patient", `"PATIENT" IS NULL`],
  ["unknown_patient", "patient_key IS NULL"],
  ["invalid_date", "event_date IS NULL"],
  ["future_date", "event_date > current_date"],
  ["before_birth", "event_date < birth"],
  ["missing_code", `"CODE" IS NULL`],
];
const LAB_CHECKS: [RuleName, string][] = [
  ["missing_value", `"VALUE" IS NULL`],
  ["not_a_number", "is_number AND (number IS NULL OR NOT isfinite(number))"],
  ["unknown_unit", "is_number AND unit IS DISTINCT FROM wanted_unit"],
  ["implausible_value", "is_number AND (amount < lo OR amount > hi)"],
];

/** Gives every event row its verdict: NULL means keep, otherwise the rule that stopped it. */
async function judgeEvents(db: DuckDBConnection, table: EventTable, switchedOff: RuleName[]) {
  const isLab = table === "observations";
  const dateColumn = isLab ? '"DATE"' : '"START"';
  await db.run(`
    CREATE TABLE judged_${table} AS
    WITH parsed AS (
      SELECT e.*, k.patient_key, k.shift_days, k.birth, k.death, ${asDate(dateColumn)} AS event_date
             ${isLab ? "" : `, ${asDate('"STOP"')} AS stop_date`}
      FROM ${isLab ? "measured_observations" : `raw_${table}`} e LEFT JOIN known_patients k ON k.raw_id = e."PATIENT"
    ), checked AS (
      SELECT *, ${firstBroken(isLab ? [...EVENT_CHECKS, ...LAB_CHECKS] : EVENT_CHECKS, switchedOff)} AS problem
      FROM parsed
    )
    SELECT *, coalesce(problem, ${firstBroken([["exact_duplicate", "row_number() OVER (PARTITION BY problem IS NULL, fingerprint ORDER BY source_row) > 1"]], switchedOff)}) AS rule
    FROM checked`);
}

async function writeEvents(db: DuckDBConnection, table: EventTable) {
  const shifted = (column: string) => `j.${column} + j.shift_days`;
  const encounter = `m.made_up AS encounter_key`;
  // Ages come from the true dates. Counting them after shifting could be a day off around
  // leap years, which would move people across an age limit.
  const age = `${ageInYears("birth", "event_date")} AS age`;
  const columns: Record<EventTable, string> = {
    conditions: `patient_key, ${encounter}, ${shifted("event_date")} AS start_date,
      CASE WHEN stop_date >= event_date THEN ${shifted("stop_date")} END AS stop_date, ${age}, "CODE" AS code, "DESCRIPTION" AS description`,
    medications: `patient_key, ${encounter}, ${shifted("event_date")} AS start_date,
      CASE WHEN stop_date >= event_date THEN ${shifted("stop_date")} END AS stop_date, ${age}, "CODE" AS code, d.generic AS drug`,
    observations: `patient_key, ${encounter}, ${shifted("event_date")} AS taken_date, ${age}, "CODE" AS code, "DESCRIPTION" AS description,
      CASE WHEN is_number THEN amount END AS value, CASE WHEN is_number THEN unit END AS unit,
      CASE WHEN NOT is_number AND length("VALUE") <= ${LONG_TEXT} THEN "VALUE" END AS text_value`,
  };
  const drugJoin = table === "medications" ? `LEFT JOIN drug_map d ON d.raw = j."DESCRIPTION"` : "";
  // Sorting by made-up ID breaks the link to the row order of the original file.
  await db.run(`
    CREATE TABLE clean.${table} AS SELECT ${columns[table]}
    FROM judged_${table} j LEFT JOIN id_map m ON m.kind = 'encounter' AND m.raw = j."ENCOUNTER" ${drugJoin}
    WHERE j.rule IS NULL ORDER BY patient_key, ${shifted("event_date")}`);
}

/** Counts what the "changed" and "kept and flagged" rules did to the rows we kept. */
async function tallyChanges(db: DuckDBConnection, tally: Tally) {
  const kept = (table: EventTable, where: string, join = "") =>
    count(db, `SELECT count(*) AS n FROM judged_${table} ${join} WHERE rule IS NULL AND (${where})`);

  for (const table of EVENTS) {
    const dateColumn = table === "observations" ? '"DATE"' : '"START"';
    tally(table, "timestamp_to_date", await kept(table, `length(${dateColumn}) > 10`));
    tally(table, "blank_encounter", await kept(table, `"ENCOUNTER" IS NULL`));
    tally(table, "after_death", await kept(table, `event_date > death`));
    if (table === "observations") continue;
    tally(table, "open_ended", await kept(table, `"STOP" IS NULL`));
    tally(table, "invalid_stop_date", await kept(table, `"STOP" IS NOT NULL AND stop_date IS NULL`));
    tally(table, "stop_before_start", await kept(table, `stop_date < event_date`));
  }
  const withDrug = `JOIN drug_map ON raw = "DESCRIPTION"`;
  tally("medications", "generic_drug_name", await kept("medications", `generic <> "DESCRIPTION"`, withDrug));
  tally("medications", "unresolved_drug_name", await kept("medications", `NOT resolved`, withDrug));
  tally("observations", "unit_spelling", await kept("observations", `is_number AND respelled`));
  tally("observations", "unit_converted", await kept("observations", `is_number AND unit_change = 'unit_converted'`));
  tally("observations", "unit_label_corrected", await kept("observations", `is_number AND unit_change = 'unit_label_corrected'`));
  tally("observations", "long_text_withheld", await kept("observations", `NOT is_number AND length("VALUE") > ${LONG_TEXT}`));
}

// ---------- 5. Leak check ----------

/** Searches every text value in the finished store for any original identifier. */
async function checkForLeaks(db: DuckDBConnection): Promise<PipelineReport["leakCheck"]> {
  const columns = await rows<{ t: string; c: string }>(db,
    `SELECT table_name AS t, column_name AS c FROM duckdb_columns() WHERE database_name = 'clean' AND data_type = 'VARCHAR'`);
  await db.run(`CREATE TABLE output_values AS ${columns.map(({ t, c }) => `SELECT DISTINCT "${c}" AS v FROM clean."${t}"`).join(" UNION ")}`);
  await db.run(`
    CREATE TABLE raw_identifiers AS
    SELECT raw AS v FROM id_map UNION SELECT "ADDRESS" FROM raw_patients
    UNION SELECT concat_ws(' ', "FIRST", "LAST") FROM raw_patients UNION SELECT "Id" FROM raw_patients`);
  return {
    valuesChecked: await count(db, `SELECT count(*) AS n FROM output_values WHERE v IS NOT NULL`),
    identifiersFound: await count(db, `
      SELECT count(*) AS n FROM output_values WHERE v IN (SELECT v FROM raw_identifiers WHERE v IS NOT NULL)
        OR regexp_matches(v, '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}') OR regexp_matches(v, '\\b\\d{3}-\\d{2}-\\d{4}\\b')
        OR (v LIKE '% %' AND EXISTS (SELECT 1 FROM raw_identifiers i WHERE i.v LIKE '% %' AND contains(lower(output_values.v), lower(i.v))))`),
  };
}

// ---------- The pipeline ----------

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

  // Raw data lives only in this in-memory database, which disappears when we finish.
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
