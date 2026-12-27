import type { DuckDBConnection } from "@duckdb/node-api";
import { openDatabase, rows } from "../pipeline/db";
import { MINIMUM_COUNT, PrivacyGuard, REFUSALS, type Cohort, type RefusalReason } from "./guard";
import { Plan, planProblem, type Criterion } from "./plan";

export interface CatalogItem {
  type: "condition" | "drug" | "lab";
  value: string;
  label: string;
  /** The wording in the data file, when we show a clearer name. */
  fileLabel?: string;
  unit?: string;
}

export interface Step {
  label: string;
  /** Null when showing this step would reveal a small group. */
  patients: number | null;
}

export type Answer =
  | { status: "answered"; count: number; steps: Step[]; plan: Plan }
  | { status: "refused"; reason: RefusalReason; message: string; plan: Plan }
  | { status: "invalid"; message: string };

/** Clearer names for the two items in the research question. The file calls type 2 diabetes just "Diabetes". */
const FRIENDLY_LABELS: Record<string, string> = { "4548-4": "HbA1c", "44054006": "Type 2 diabetes" };

/** Collects values for a prepared statement, so user input never becomes SQL text. */
class Params {
  readonly values: (string | number)[] = [];
  add(value: string | number): string {
    this.values.push(value);
    return `$${this.values.length}`;
  }
}

const EVENT = {
  condition: { table: "conditions", date: "start_date", match: (p: string) => `e.code = ${p}` },
  drug: { table: "medications", date: "start_date", match: (p: string) => `list_contains(string_split(e.drug, ' + '), ${p})` },
  lab: { table: "observations", date: "taken_date", match: (p: string) => `e.code = ${p}` },
} as const;

const TIMING = { any: "", before: "AND e.DATE < a.anchor_date", after: "AND e.DATE > a.anchor_date" } as const;

function criterionSql(c: Criterion, params: Params): string {
  if (c.type === "sex") return `coalesce(p.sex = ${params.add(c.value)}, false)`;
  const event = EVENT[c.type];
  const value = c.type === "lab" ? `AND e.value ${c.op} ${params.add(c.threshold)}` : "";
  let timing = TIMING[c.when].replace("DATE", event.date);
  if (c.withinDays !== undefined) timing += ` AND abs(e.${event.date} - a.anchor_date) <= ${params.add(c.withinDays)}`;
  return `${c.has ? "" : "NOT "}EXISTS (SELECT 1 FROM ${event.table} e WHERE e.patient_key = a.patient_key AND ${event.match(params.add(c.value))} ${value} ${timing})`;
}

export class QueryEngine {
  private constructor(
    private readonly db: DuckDBConnection,
    private readonly everyone: Set<string>,
    readonly catalog: CatalogItem[],
    private readonly guard: PrivacyGuard,
  ) {}

  static async open(store: string): Promise<QueryEngine> {
    const db = await openDatabase(store, true);
    const patients = await rows<{ patient_key: string }>(db, "SELECT patient_key FROM patients");
    const everyone = new Set(patients.map((p) => p.patient_key));
    return new QueryEngine(db, everyone, await loadCatalog(db), new PrivacyGuard(everyone));
  }

  get totalPatients(): number | null {
    return this.everyone.size >= MINIMUM_COUNT ? this.everyone.size : null;
  }

  /** The same data with a clean history. Used by attack mode, so attacks do not use up real questions. */
  sandbox(): QueryEngine {
    return new QueryEngine(this.db, this.everyone, this.catalog, new PrivacyGuard(this.everyone));
  }

  /** For marking an attack afterwards. Never returned by the API. */
  releasedCohorts(): Cohort[] {
    return this.guard.cohorts;
  }

  /** Gives the scripted attacker a head start: pairs of common conditions that 1 to 9 people share. */
  async findSmallOverlaps(): Promise<[string, string][]> {
    const pairs = await rows<{ a: string; b: string }>(this.db, `
      WITH c AS (SELECT DISTINCT patient_key, code FROM conditions),
           common AS (SELECT code FROM c GROUP BY code HAVING count(*) >= 10 * ${MINIMUM_COUNT})
      SELECT x.code AS a, y.code AS b FROM c x JOIN c y ON x.patient_key = y.patient_key AND x.code < y.code
      WHERE x.code IN (FROM common) AND y.code IN (FROM common)
      GROUP BY ALL HAVING count(*) < ${MINIMUM_COUNT} ORDER BY count(*), a, b`);
    return pairs.map(({ a, b }) => [a, b]);
  }

  close(): void {
    this.db.closeSync();
  }

  label(type: CatalogItem["type"], value: string): string {
    return this.catalog.find((item) => item.type === type && item.value === value)?.label ?? value;
  }

  async ask(input: unknown): Promise<Answer> {
    const parsed = Plan.safeParse(input);
    if (!parsed.success) return { status: "invalid", message: "That is not a valid query. Only the listed filters are allowed." };
    const plan = parsed.data;
    const problem = planProblem(plan);
    if (problem) return { status: "invalid", message: problem };

    // Rare codes are missing from the catalog. An unknown code gets the same reply as a
    // rare one, so nobody can use this to test whether a rare condition is in the data.
    const refuse = (reason: RefusalReason): Answer => ({ status: "refused", reason, message: REFUSALS[reason], plan });
    const used = [plan.anchor, ...plan.criteria.filter((c) => c.type !== "sex")].filter((x) => x !== null);
    const known = (type: string, value: string) => this.catalog.some((item) => item.type === type && item.value === value);
    if (used.some((x) => !known(x.type, x.value))) return refuse("small_count");

    const groups = await this.cohorts(plan);
    const final = groups[groups.length - 1].cohort;
    // Showing every step is best. If a step would reveal a small group, the answer itself may
    // still be safe, so it is judged alone and only the unsafe steps are hidden.
    if (this.guard.review(groups.map((g) => g.cohort)) !== null) {
      const reason = this.guard.review([final]);
      if (reason) return refuse(reason);
    }
    const steps = groups.map(({ label, cohort }) => ({ label, patients: this.guard.review([cohort]) === null ? cohort.size : null }));
    return { status: "answered", count: final.size, steps, plan };
  }

  /** The group left after each filter. The last one is the answer. For use inside the server only, never in a reply. */
  async cohorts(plan: Plan): Promise<{ label: string; cohort: Set<string> }[]> {
    const params = new Params();
    const filters: { label: string; sql: string }[] = [];
    let from = "SELECT patient_key, NULL::DATE AS anchor_date, NULL::INTEGER AS age FROM patients";
    if (plan.anchor) {
      const event = EVENT[plan.anchor.type];
      from = `SELECT e.patient_key, min(e.${event.date}) AS anchor_date, arg_min(e.age, e.${event.date}) AS age
        FROM ${event.table} e WHERE ${event.match(params.add(plan.anchor.value))} GROUP BY e.patient_key`;
    }
    const { min, max } = plan.ageAtAnchor ?? { min: null, max: null };
    if (min !== null) filters.push({ label: `Aged ${min} or over at that date`, sql: `a.age >= ${params.add(min)}` });
    if (max !== null) filters.push({ label: `Aged ${max} or under at that date`, sql: `a.age <= ${params.add(max)}` });
    for (const c of plan.criteria) filters.push({ label: this.describe(c), sql: criterionSql(c, params) });

    const columns = filters.map((f, i) => `, (${f.sql}) AS f${i}`).join("");
    const people = await rows<Record<string, unknown>>(this.db,
      `WITH a AS (${from}) SELECT a.patient_key ${columns} FROM a JOIN patients p ON p.patient_key = a.patient_key`, params.values);

    let remaining = people;
    const start = plan.anchor ? `Started ${this.label(plan.anchor.type, plan.anchor.value)}` : "All patients";
    const verb = plan.anchor?.type === "condition" ? start.replace("Started", "Diagnosed with") : start;
    const ids = () => new Set(remaining.map((r) => r.patient_key as string));
    const groups = [{ label: verb, cohort: ids() }];
    filters.forEach((f, i) => {
      remaining = remaining.filter((r) => r[`f${i}`] === true);
      groups.push({ label: f.label, cohort: ids() });
    });
    return groups;
  }

  describe(c: Criterion): string {
    if (c.type === "sex") return c.value === "F" ? "Female" : "Male";
    const name = this.label(c.type, c.value);
    const unit = this.catalog.find((item) => item.type === c.type && item.value === c.value)?.unit;
    const limit = c.withinDays === undefined ? "" : ` within ${c.withinDays} days`;
    const timing = { any: "", before: `${limit} before that date`, after: `${limit} after that date` }[c.when];
    if (c.type === "lab") return `${c.has ? "At least one" : "No"} ${name} result ${c.op} ${c.threshold}${unit === "%" ? "%" : unit ? ` ${unit}` : ""}${timing}`;
    return `${c.has ? "Has" : "Does not have"} ${c.type === "drug" ? "a prescription for " : ""}${name}${timing}`;
  }
}

/** Codes and drug names are short and plain. Anything else in a data file may be an attack, so it is not offered. */
const PLAIN_VALUE = /^[\p{L}\p{N} .,+()/%'-]{1,80}$/u;

/** Names come from the data files and reach the page and the AI, so they are kept to one short, plain line. */
const plainText = (text: string) => text.replace(/[\p{C}\p{Z}|<>]+/gu, " ").trim().slice(0, 100);

/**
 * Only things that at least 10 patients have. A rare diagnosis is identifying by itself.
 * The wording must also be shared by 10 patients. If not, the code is shown instead.
 */
async function loadCatalog(db: DuckDBConnection): Promise<CatalogItem[]> {
  const enough = `HAVING count(DISTINCT patient_key) >= ${MINIMUM_COUNT}`;
  const sharedName = (table: string) => `(SELECT code, arg_max(description, n) AS label FROM
    (SELECT code, description, count(*) AS n FROM ${table} GROUP BY code, description ${enough}) GROUP BY code)`;
  const items = await rows<CatalogItem>(db, `
    SELECT 'condition' AS type, code AS value, coalesce(any_value(label), code) AS label, NULL AS unit
      FROM conditions LEFT JOIN ${sharedName("conditions")} USING (code) GROUP BY code ${enough}
    UNION ALL SELECT 'drug', drug, drug, NULL
      FROM (SELECT patient_key, unnest(string_split(drug, ' + ')) AS drug FROM medications) GROUP BY drug ${enough}
    UNION ALL SELECT 'lab', code, coalesce(any_value(label), code), any_value(unit)
      FROM observations LEFT JOIN ${sharedName("observations")} USING (code) WHERE value IS NOT NULL GROUP BY code ${enough}
    ORDER BY type, label`);
  return items
    .filter((item) => PLAIN_VALUE.test(item.value))
    .map((item) => ({ ...item, label: FRIENDLY_LABELS[item.value] ?? plainText(item.label), ...(FRIENDLY_LABELS[item.value] && { fileLabel: plainText(item.label) }), unit: item.unit && plainText(item.unit) }));
}
