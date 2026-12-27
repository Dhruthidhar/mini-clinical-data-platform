import type { DuckDBConnection } from "@duckdb/node-api";
import { openDatabase, rows, text } from "../pipeline/db";
import type { CatalogItem } from "./engine";
import type { Criterion, Plan } from "./plan";

/**
 * Lets people write SQL without ever running it. DuckDB's own parser describes the SQL as a
 * tree. We read that tree into a plan, and the plan goes through the same checks as any other.
 *
 * The reader is an allow-list: if any part of the tree is not understood, the SQL is refused.
 * Skipping a part quietly would give a wrong number, or let something unsafe through.
 */
export const TABLES = {
  patients: ["patient_key", "sex"],
  conditions: ["patient_key", "code", "description", "start_date"],
  medications: ["patient_key", "drug", "start_date"],
  observations: ["patient_key", "code", "description", "value", "taken_date"],
} as const;

type EventTable = "conditions" | "medications" | "observations";
type Operator = ">" | ">=" | "<" | "<=" | "=";
type Item = { type: CatalogItem["type"]; value: string };

const EVENT_TYPE = { conditions: "condition", medications: "drug", observations: "lab" } as const;

/** A message for the person who wrote the SQL. */
export class SqlProblem extends Error {}
const refuse = (message: string): never => {
  throw new SqlProblem(message);
};

// ---------- The tree that DuckDB gives us ----------

interface Node {
  type?: string;
  class?: string;
  alias?: string;
  table_name?: string;
  qualified_name?: { path: string[] };
  column_names?: string[];
  function_name?: string;
  distinct?: boolean;
  literal?: { kind: string; text: string };
  select_list?: Node[];
  from_table?: Node;
  where_clause?: Node;
  group_expressions?: Node[];
  cte_map?: { map: { key: string; value: { query_node: Node; aliases?: string[] } }[] };
  subquery?: { node: Node };
  subquery_type?: string;
  comparison_type?: string;
  child?: Node;
  children?: Node[];
  arguments?: { expression: Node }[];
  left?: Node;
  right?: Node;
  input?: Node;
  lower?: Node;
  upper?: Node;
  condition?: Node;
  join_type?: string;
  ref_type?: string;
  using_columns?: string[];
}

/** Parts of the tree that do not change what is counted, such as text positions. */
const HARMLESS = new Set(["type", "class", "alias", "query_location", "query_location_length", "qualified_name", "aggregate_handling", "nearest_count", "nearest_order_type", "is_operator", "is_implicit"]);

function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined || value === "" || value === false) return true;
  if (Array.isArray(value)) return value.length === 0;
  return typeof value === "object" && Object.entries(value).every(([key, v]) => key === "type" || isEmpty(v));
}

/** Refuses a node that has any filled-in part besides the ones we are about to read. */
function onlyUses(node: Node, parts: (keyof Node)[]) {
  for (const [key, value] of Object.entries(node))
    if (!HARMLESS.has(key) && !(parts as string[]).includes(key) && !isEmpty(value))
      refuse(`This part of SQL is not supported: ${key.replaceAll("_", " ")}.`);
}

let parser: Promise<DuckDBConnection> | undefined;

/** An empty database with no access to files. Only its parser is used. */
async function openParser() {
  const db = await openDatabase();
  await db.run("SET enable_external_access = false");
  return db;
}

async function parse(sql: string): Promise<Node> {
  parser ??= openParser();
  const [{ tree }] = await rows<{ tree: string }>(await parser, `SELECT json_serialize_sql(${text(sql)}) AS tree`);
  const parsed = JSON.parse(tree) as { error?: boolean; error_type?: string; error_message?: string; statements?: { node: Node }[] };
  if (parsed.error) return refuse(parsed.error_type === "parser" ? `SQL error: ${parsed.error_message}` : "Only SELECT is allowed.");
  if (parsed.statements?.length !== 1) return refuse("Write one SELECT at a time.");
  return parsed.statements[0].node;
}

// ---------- Reading the tree ----------

interface Anchor { kind: "anchor"; item: Item; day: string | null; age: string | null }
interface Event { kind: "event"; table: EventTable; item?: Item; limit?: { op: Exclude<Operator, "=">; threshold: number }; days: { op: Operator; offset: number }[] }
type Source = { kind: "patients" } | Anchor | Event;

interface Scope {
  sources: Map<string, Source>;
  /** Pairs of sources joined on patient_key. */
  links: [string, string][];
  outer?: Scope;
}

const COMPARE: Record<string, Operator> = {
  COMPARE_EQUAL: "=", COMPARE_GREATERTHAN: ">", COMPARE_GREATERTHANOREQUALTO: ">=", COMPARE_LESSTHAN: "<", COMPARE_LESSTHANOREQUALTO: "<=",
};
const FLIPPED: Record<Operator, Operator> = { "=": "=", ">": "<", ">=": "<=", "<": ">", "<=": ">=" };

const columnsOf = (source: Source): string[] =>
  source.kind === "patients" ? [...TABLES.patients]
    : source.kind === "event" ? [...TABLES[source.table]]
      : ["patient_key", source.day, source.age].filter((c) => c !== null);

const conditionsIn = (node?: Node): Node[] => (!node ? [] : node.type === "CONJUNCTION_AND" ? (node.children ?? []).flatMap(conditionsIn) : [node]);

class Reader {
  private readonly named = new Map<string, Anchor>();
  private readonly criteria: Criterion[] = [];
  private anchor: Anchor | null = null;
  private age: { min: number | null; max: number | null } | null = null;

  constructor(private readonly catalog: CatalogItem[]) {}

  read(query: Node): Plan {
    if (query.type !== "SELECT_NODE") refuse("Write one plain SELECT, without UNION.");
    onlyUses(query, ["select_list", "from_table", "where_clause", "cte_map"]);
    for (const { key, value } of query.cte_map?.map ?? []) {
      if (value.aliases?.length) refuse("Name the columns inside the WITH query instead.");
      this.named.set(key.toLowerCase(), this.readAnchor(value.query_node));
    }

    const countsPatients = this.readCount(query.select_list ?? []);
    const scope: Scope = { sources: new Map(), links: [] };
    const conditions = [...this.readFrom(query.from_table, scope), ...conditionsIn(query.where_clause)];
    const events = [...scope.sources.values()].filter((s) => s.kind === "event");
    if (events.length > 0 && !countsPatients) refuse("This would count rows, not patients. Use COUNT(DISTINCT patient_key).");
    if (this.named.size > 0 && !this.anchor) refuse("The WITH query is never used.");

    for (const condition of conditions) this.readCondition(condition, scope);
    this.checkJoined(scope);
    this.criteria.unshift(...events.map((event) => this.finish(event, true)));
    return {
      anchor: this.anchor && { type: this.anchor.item.type as "condition" | "drug", value: this.anchor.item.value },
      ageAtAnchor: this.age, criteria: this.criteria,
    };
  }

  /** Returns true for COUNT(DISTINCT patient_key), false for COUNT(*). Anything else is refused. */
  private readCount(list: Node[]): boolean {
    const [node] = list;
    if (list.length !== 1 || node.type !== "FUNCTION" || !["count", "count_star"].includes(node.function_name ?? ""))
      return refuse("Only SELECT COUNT(DISTINCT patient_key) is allowed. Records are never shown.");
    onlyUses(node, ["function_name", "distinct", "arguments"]);
    if (node.function_name === "count_star") return false;
    const args = node.arguments ?? [];
    if (args.length !== 1 || args[0].expression.column_names?.at(-1)?.toLowerCase() !== "patient_key") refuse("Count patient_key, nothing else.");
    return node.distinct === true;
  }

  private readFrom(from: Node | undefined, scope: Scope): Node[] {
    const add = (name: string, source: Source) => {
      if (scope.sources.has(name)) refuse(`Two tables are both called ${name}. Give one an alias.`);
      scope.sources.set(name, source);
    };
    if (from?.type === "JOIN") {
      onlyUses(from, ["left", "right", "join_type", "ref_type", "using_columns", "condition"]);
      if (from.join_type !== "INNER" || !["REGULAR", "CROSS"].includes(from.ref_type ?? "")) refuse("Only plain JOIN is supported. For patients without something, use NOT EXISTS.");
      const conditions = this.readFrom(from.left, scope);
      const before = [...scope.sources.keys()];
      conditions.push(...this.readFrom(from.right, scope));
      if (from.using_columns?.length) {
        if (from.using_columns.join().toLowerCase() !== "patient_key") refuse("Join tables on patient_key.");
        scope.links.push([before[0], [...scope.sources.keys()][before.length]]);
      }
      return [...conditions, ...conditionsIn(from.condition)];
    }
    if (from?.type === "SUBQUERY" && from.subquery) {
      onlyUses(from, ["subquery"]);
      const anchor = this.readAnchor(from.subquery.node);
      this.useAnchor(anchor);
      add((from.alias || "subquery").toLowerCase(), anchor);
      return [];
    }
    if (from?.type !== "BASE_TABLE") return refuse(`Read from these tables only: ${Object.keys(TABLES).join(", ")}.`);
    onlyUses(from, ["table_name"]);
    const table = (from.table_name ?? "").toLowerCase();
    const name = (from.alias || table).toLowerCase();
    const anchor = this.named.get(table);
    if (from.qualified_name && from.qualified_name.path.length !== 1) refuse(`Read from these tables only: ${Object.keys(TABLES).join(", ")}.`);
    if (anchor) {
      this.useAnchor(anchor);
      add(name, anchor);
    } else if (table === "patients") add(name, { kind: "patients" });
    else if (table === "conditions" || table === "medications" || table === "observations") add(name, { kind: "event", table, days: [] });
    else refuse(`Read from these tables only: ${Object.keys(TABLES).join(", ")}.`);
    return [];
  }

  private useAnchor(anchor: Anchor) {
    if (this.anchor) refuse("Only one first date can be used at a time.");
    this.anchor = anchor;
  }

  /** Reads "the first date of X for each patient", with the age on that date. */
  private readAnchor(query: Node): Anchor {
    const help = "A WITH query must find each patient's first date, such as SELECT patient_key, MIN(start_date) AS day FROM medications WHERE drug = 'metformin' GROUP BY patient_key.";
    if (query.type !== "SELECT_NODE" || query.cte_map?.map?.length) refuse(help);
    onlyUses(query, ["select_list", "from_table", "where_clause", "group_expressions", "group_sets" as keyof Node]);
    const isColumn = (node: Node | undefined, name: string) => node?.type === "COLUMN_REF" && node.column_names?.at(-1)?.toLowerCase() === name;
    if (query.group_expressions?.length !== 1 || !isColumn(query.group_expressions[0], "patient_key")) refuse(help);

    const scope: Scope = { sources: new Map(), links: [] };
    const conditions = [...this.readFrom(query.from_table, scope), ...conditionsIn(query.where_clause)];
    const [event] = scope.sources.values();
    if (scope.sources.size !== 1 || event.kind !== "event" || event.table === "observations") return refuse(help);
    for (const condition of conditions) this.readCondition(condition, scope);
    if (!event.item || event.days.length > 0) return refuse(help);

    const anchor: Anchor = { kind: "anchor", item: event.item, day: null, age: null };
    for (const node of query.select_list ?? []) {
      if (isColumn(node, "patient_key") && !node.alias) continue;
      const args = (node.arguments ?? []).map((a) => a.expression);
      onlyUses(node, ["function_name", "arguments"]);
      const name = node.alias?.toLowerCase();
      if (!name) refuse("Name each column in the WITH query, such as MIN(start_date) AS day.");
      if (node.function_name === "min" && args.length === 1 && isColumn(args[0], "start_date")) anchor.day = name!;
      else if ((node.function_name === "min" && args.length === 1 && isColumn(args[0], "age")) || (node.function_name === "arg_min" && args.length === 2 && isColumn(args[0], "age") && isColumn(args[1], "start_date"))) anchor.age = name!;
      else refuse(help);
    }
    return anchor;
  }

  private find(node: Node, scope: Scope): { name: string; source: Source; column: string } {
    const path = (node.column_names ?? []).map((c) => c.toLowerCase());
    const column = path[path.length - 1];
    for (let s: Scope | undefined = scope; s; s = s.outer) {
      const matches = [...s.sources].filter(([name, source]) => (path.length === 1 || name === path[0]) && columnsOf(source).includes(column));
      if (path.length <= 2 && matches.length === 1) return { name: matches[0][0], source: matches[0][1], column };
      if (matches.length > 1) return refuse(`Say which table ${column} comes from.`);
    }
    return refuse(`There is no column ${path.join(".")} to filter on. See the list of tables.`);
  }

  private readCondition(node: Node, scope: Scope, has = true): void {
    if (node.type === "CONJUNCTION_OR") refuse("OR is not supported. Ask each question separately.");
    if (node.type === "OPERATOR_NOT" && node.children?.length === 1 && node.children[0].type === "SUBQUERY") return this.readCondition(node.children[0], scope, !has);
    if (node.type === "SUBQUERY") return this.readSubquery(node, scope, has);
    if (node.type === "COMPARE_BETWEEN" && node.input && node.lower && node.upper) {
      onlyUses(node, ["input", "lower", "upper"]);
      this.compare(node.input, ">=", node.lower, scope);
      this.compare(node.input, "<=", node.upper, scope);
      return;
    }
    const op = COMPARE[node.type ?? ""];
    if (!op || !node.left || !node.right) return refuse("Only =, <, <=, >, >=, BETWEEN and [NOT] EXISTS are supported, joined with AND.");
    onlyUses(node, ["left", "right"]);
    if (node.left.type === "COLUMN_REF" && !(node.right.type === "COLUMN_REF" && this.isFirstDate(node.left, scope))) this.compare(node.left, op, node.right, scope);
    else this.compare(node.right, FLIPPED[op], node.left, scope);
  }

  private isFirstDate(node: Node, scope: Scope): boolean {
    const { source, column } = this.find(node, scope);
    return source.kind === "anchor" && column === source.day;
  }

  private compare(left: Node, op: Operator, right: Node, scope: Scope): void {
    if (left.type !== "COLUMN_REF") return refuse("Compare a column with a value.");
    const { name, source, column } = this.find(left, scope);

    if (column === "patient_key") {
      if (right.type !== "COLUMN_REF" || op !== "=") return refuse("Patients cannot be picked by ID.");
      const other = this.find(right, scope);
      if (other.column !== "patient_key") return refuse("Join tables on patient_key.");
      scope.links.push([name, other.name]);
      return;
    }
    if (column === "start_date" || column === "taken_date") {
      if (source.kind === "event") source.days.push({ op, offset: this.readDay(right, scope) });
      return;
    }
    if (right.type !== "VALUE_CONSTANT" || !right.literal) return refuse(`Compare ${column} with a plain value.`);
    const { kind, text: value } = right.literal;
    const isNumber = kind === "INTEGER" || kind === "NUMERIC";

    if (source.kind === "anchor") {
      const age = Number(value);
      if (column !== source.age || !isNumber || !Number.isInteger(age)) return refuse("Compare the age with a whole number.");
      this.age ??= { min: null, max: null };
      if (op !== "<" && op !== "<=") this.age.min = Math.max(this.age.min ?? 0, op === ">" ? age + 1 : age);
      if (op !== ">" && op !== ">=") this.age.max = Math.min(this.age.max ?? 1000, op === "<" ? age - 1 : age);
      return;
    }
    if (source.kind === "patients") {
      if (op !== "=" || (value !== "F" && value !== "M")) return refuse("Use sex = 'F' or sex = 'M'.");
      this.criteria.push({ type: "sex", value });
      return;
    }
    if (column === "value") {
      if (!isNumber || op === "=") return refuse("Compare value with a number, using >, >=, < or <=.");
      if (source.limit) return refuse("Use one limit on value for each lab test.");
      source.limit = { op, threshold: Number(value) };
      return;
    }
    if (op !== "=" || kind !== "STRING") return refuse(`Use ${column} = '...' with one exact value.`);
    if (source.item) return refuse(`Look for one item in ${source.table} at a time. Add another EXISTS for a second one.`);
    source.item = this.findItem(source.table, column, value);
  }

  private findItem(table: EventTable, column: string, value: string): Item {
    const type = EVENT_TYPE[table];
    if (column !== "description") return { type, value: type === "drug" ? value.toLowerCase() : value };
    const wanted = value.trim().toLowerCase();
    const found = this.catalog.filter((c) => c.type === type && (c.label.toLowerCase() === wanted || c.fileLabel?.toLowerCase() === wanted));
    // Rare names get the same reply as made-up ones, so this cannot be used to find rare diagnoses.
    if (found.length !== 1) return refuse("No single item with that description that enough patients have. Try its code.");
    return { type, value: found[0].value };
  }

  /** Reads "first.day" or "first.day + 183" as a number of days from the first date. */
  private readDay(node: Node, scope: Scope): number {
    if (node.type === "COLUMN_REF") return this.isFirstDate(node, scope) ? 0 : refuse("Compare dates with the first date from the WITH query.");
    const args = (node.arguments ?? []).map((a) => a.expression);
    const [day, amount] = args;
    if (node.type === "FUNCTION" && ["+", "-"].includes(node.function_name ?? "") && args.length === 2 && day.type === "COLUMN_REF" && this.isFirstDate(day, scope)) {
      onlyUses(node, ["function_name", "arguments"]);
      if (amount.type !== "VALUE_CONSTANT" || amount.literal?.kind !== "INTEGER") return refuse("Add a number of days, such as first.day + 183. Months differ in length, so they are not used.");
      return (node.function_name === "-" ? -1 : 1) * Number(amount.literal.text);
    }
    return refuse("Calendar dates cannot be used, because every patient's dates are shifted. Compare with the first date from a WITH query.");
  }

  private readSubquery(node: Node, outer: Scope, has: boolean) {
    onlyUses(node, ["subquery", "subquery_type", "comparison_type", "child"]);
    const query = node.subquery?.node;
    const isIn = node.subquery_type === "ANY" && node.comparison_type === "COMPARE_EQUAL";
    if (!query || query.type !== "SELECT_NODE" || query.cte_map?.map?.length || (node.subquery_type !== "EXISTS" && !isIn)) return refuse("Use EXISTS (SELECT 1 FROM ... WHERE ...).");
    onlyUses(query, ["select_list", "from_table", "where_clause"]);
    const scope: Scope = { sources: new Map(), links: [], outer };
    const conditions = [...this.readFrom(query.from_table, scope), ...conditionsIn(query.where_clause)];
    const [entry] = scope.sources;
    if (scope.sources.size !== 1 || entry[1].kind !== "event") return refuse("Read from one of conditions, medications or observations inside EXISTS.");
    const [name, event] = entry as [string, Event];
    for (const condition of conditions) this.readCondition(condition, scope);

    if (isIn) {
      const selected = query.select_list ?? [];
      const isKey = (n?: Node) => n?.type === "COLUMN_REF" && n.column_names?.at(-1)?.toLowerCase() === "patient_key";
      if (!isKey(node.child) || selected.length !== 1 || !isKey(selected[0]) || scope.links.length > 0) return refuse("Use patient_key IN (SELECT patient_key FROM ... WHERE ...).");
    } else if (scope.links.length !== 1 || !scope.links[0].includes(name) || scope.links[0].every((n) => n === name)) {
      return refuse("Inside EXISTS, match the patient first, such as WHERE c.patient_key = p.patient_key.");
    }
    this.criteria.push(this.finish(event, has));
  }

  /** Turns everything said about one event into one filter. */
  private finish({ table, item, limit, days }: Event, has: boolean): Criterion {
    if (!item) return refuse(`Say what to look for in ${table}, such as ${table === "medications" ? "drug = 'metformin'" : "code = '44054006'"}.`);
    const time = this.readTiming(days);
    if (item.type !== "lab") return { type: item.type, value: item.value, has, ...time };
    if (!limit) return refuse("A lab test needs a limit, such as value > 5.7.");
    return { type: "lab", value: item.value, ...limit, has, ...time };
  }

  private readTiming(days: Event["days"]): { when: "any" | "before" | "after"; withinDays?: number } {
    if (days.length === 0) return { when: "any" };
    const after = days.some((d) => d.op === ">" && d.offset === 0);
    const before = days.some((d) => d.op === "<" && d.offset === 0);
    const [end, ...more] = days.filter((d) => !(d.offset === 0 && (d.op === ">" || d.op === "<")));
    const help = "For timing, use a date > first.day for after or < first.day for before. Add <= first.day + 183 or >= first.day - 183 for a time limit.";
    if (after === before || more.length > 0) return refuse(help);
    if (!end) return { when: after ? "after" : "before" };
    if (after && end.op === "<=" && end.offset > 0) return { when: "after", withinDays: end.offset };
    if (before && end.op === ">=" && end.offset < 0) return { when: "before", withinDays: -end.offset };
    return refuse(help);
  }

  /** Every table must be joined, or each patient would be matched with other people's records. */
  private checkJoined({ sources, links }: Scope) {
    const [first] = sources.keys();
    const reached = new Set([first]);
    for (let size = 0; size !== reached.size; ) {
      size = reached.size;
      for (const [a, b] of links) if (reached.has(a) || reached.has(b)) reached.add(a).add(b);
    }
    if ([...sources.keys()].some((name) => !reached.has(name))) refuse("Join every table on patient_key.");
  }
}

export async function planFromSql(sql: string, catalog: CatalogItem[]): Promise<Plan> {
  return new Reader(catalog).read(await parse(sql));
}

// ---------- Writing SQL ----------

/** Writes a plan as SQL, so people can see and edit the question behind an answer. */
export function sqlFromPlan(plan: Plan, label: (type: CatalogItem["type"], value: string) => string): string {
  const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
  const is = (item: Item) => `${item.type === "drug" ? "drug" : "code"} = ${quote(item.value)}`;
  const note = (item: Item) => (label(item.type, item.value) === item.value ? "" : ` -- ${label(item.type, item.value).replace(/\s+/g, " ")}`);
  const TABLE = { condition: "conditions", drug: "medications", lab: "observations" } as const;
  const lines: string[] = [];
  const { anchor, ageAtAnchor: age, criteria } = plan;
  if (anchor) {
    lines.push("WITH first AS (", "  SELECT patient_key, MIN(start_date) AS day, MIN(age) AS age", `  FROM ${TABLE[anchor.type]}`,
      `  WHERE ${is(anchor)}${note(anchor)}`, "  GROUP BY patient_key", ")");
  }
  lines.push("SELECT COUNT(DISTINCT p.patient_key)", "FROM patients p");
  if (anchor) lines.push("JOIN first ON first.patient_key = p.patient_key");
  const filters: string[][] = [];
  if (age?.min != null) filters.push([`first.age >= ${age.min}`]);
  if (age?.max != null) filters.push([`first.age <= ${age.max}`]);
  for (const c of criteria) {
    if (c.type === "sex") {
      filters.push([`p.sex = ${quote(c.value)}`]);
      continue;
    }
    const date = c.type === "lab" ? "e.taken_date" : "e.start_date";
    const parts = [`e.${is(c)}${note(c)}`];
    if (c.type === "lab") parts.push(`e.value ${c.op} ${c.threshold}`);
    if (c.when === "after") parts.push(`${date} > first.day`, ...(c.withinDays ? [`${date} <= first.day + ${c.withinDays}`] : []));
    if (c.when === "before") parts.push(`${date} < first.day`, ...(c.withinDays ? [`${date} >= first.day - ${c.withinDays}`] : []));
    filters.push([`${c.has ? "" : "NOT "}EXISTS (`, `  SELECT 1 FROM ${TABLE[c.type]} e`, "  WHERE e.patient_key = p.patient_key", ...parts.map((p) => `    AND ${p}`), ")"]);
  }
  filters.forEach((filter, i) => filter.forEach((line, j) => lines.push(j === 0 ? `${i === 0 ? "WHERE" : "  AND"} ${line}` : `  ${line}`)));
  return lines.join("\n");
}
