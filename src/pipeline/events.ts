import type { DuckDBConnection } from "@duckdb/node-api";
import { count, rows, text } from "./db";
import { genericDrugName } from "./drug-names";
import { PINNED_UNITS, PLAUSIBLE, UNIT_ALIASES, UNIT_RULES } from "./lab-rules";
import type { RuleName } from "./rules";
import { ageInYears, asDate, EVENTS, firstBroken, LONG_TEXT, OLDEST_AGE, type EventTable, type Tally } from "./schema";

/** Step 4. Cleans, judges and stores diagnoses, prescriptions and lab results. */
export async function loadReferenceTables(db: DuckDBConnection) {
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

  // The standard unit for each test: the one set in lab-rules.ts, otherwise the most common in the file.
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
export async function measureObservations(db: DuckDBConnection) {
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
export async function judgeEvents(db: DuckDBConnection, table: EventTable, switchedOff: RuleName[]) {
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

export async function writeEvents(db: DuckDBConnection, table: EventTable) {
  const shifted = (column: string) => `j.${column} + j.shift_days`;
  const encounter = `m.made_up AS encounter_key`;
  // Ages come from the true dates. Counting them after shifting could be a day off around
  // leap years, which would move people across an age limit.
  const age = `least(${ageInYears("birth", "event_date")}, ${OLDEST_AGE}) AS age`;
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
export async function tallyChanges(db: DuckDBConnection, tally: Tally) {
  const kept = (table: EventTable, where: string, join = "") =>
    count(db, `SELECT count(*) AS n FROM judged_${table} ${join} WHERE rule IS NULL AND (${where})`);

  for (const table of EVENTS) {
    const dateColumn = table === "observations" ? '"DATE"' : '"START"';
    tally(table, "timestamp_to_date", await kept(table, `length(${dateColumn}) > 10`));
    tally(table, "blank_encounter", await kept(table, `"ENCOUNTER" IS NULL`));
    tally(table, "age_grouped", await kept(table, `${ageInYears("birth", "event_date")} > ${OLDEST_AGE}`));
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
