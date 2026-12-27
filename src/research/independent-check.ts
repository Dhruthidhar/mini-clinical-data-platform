import { createReadStream } from "node:fs";
import { join } from "node:path";

/**
 * Answers the research question a second time, sharing no code with the pipeline:
 * no database, no SQL, no made-up IDs. It streams the original CSV files and uses
 * plain Maps. If both methods agree, a mistake would have to be in both.
 */

/** Yields each CSV record as fields. Handles quotes, and line breaks inside quotes. */
async function* readCsv(path: string): AsyncGenerator<Record<string, string>> {
  let header: string[] | undefined;
  let fields: string[] = [];
  let field = "";
  let quoted = false;
  let sawQuote = false;
  const finish = () => {
    fields.push(field);
    field = "";
    const record = fields;
    fields = [];
    if (!header) {
      header = record.map((h) => h.replace(/^\uFEFF/, "").trim());
      return undefined;
    }
    return record.length === header.length ? Object.fromEntries(header.map((h, i) => [h, record[i].trim()])) : undefined;
  };
  for await (const chunk of createReadStream(path, { encoding: "utf8", highWaterMark: 1 << 20 })) {
    let start = 0;
    const s = chunk as string;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (quoted) {
        if (c === 34) {
          field += s.slice(start, i);
          start = i + 1;
          quoted = false;
          sawQuote = true;
        }
        continue;
      }
      if (c === 34) {
        if (sawQuote) field += '"'; // a doubled quote is a literal quote
        start = i + 1;
        quoted = true;
      } else if (c === 44 || c === 10 || c === 13) {
        field += s.slice(start, i);
        start = i + 1;
        if (c === 44) {
          fields.push(field);
          field = "";
        } else if (fields.length || field) {
          const record = finish();
          if (record) yield record;
        }
      }
      sawQuote = false;
    }
    field += s.slice(start);
  }
  if (fields.length || field) {
    const record = finish();
    if (record) yield record;
  }
}

function calendarDate(value: string): string | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})([T ].*)?$/.exec(value);
  if (!match) return undefined;
  const day = value.slice(0, 10);
  const real = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(real.getTime()) && real.toISOString().startsWith(day) ? day : undefined;
}

/** ISO dates sort as text, so an 18th birthday check needs no date arithmetic. */
function isAdultOn(birth: string, day: string): boolean {
  const birthday18 = `${Number(birth.slice(0, 4)) + 18}${birth.slice(4)}`;
  return day >= birthday18;
}

/** Plain decimal numbers only. JavaScript would also accept "0x9". */
const decimal = (value: string) => (/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(value) ? Number(value) : NaN);

export interface IndependentAnswer {
  startedMetformin: number;
  adultWithDiabetes: number;
  answer: number;
}

export async function independentAnswer(dataDir: string): Promise<IndependentAnswer> {
  const birth = new Map<string, string>();
  for await (const p of readCsv(join(dataDir, "patients.csv"))) {
    const day = calendarDate(p.BIRTHDATE);
    if (p.Id && day && !birth.has(p.Id)) birth.set(p.Id, day);
  }
  const today = new Date().toISOString().slice(0, 10);
  const usable = (patient: string, value: string) => {
    const day = calendarDate(value);
    const born = birth.get(patient);
    return day && born && day >= born && day <= today ? day : undefined;
  };

  const diabetic = new Set<string>();
  for await (const c of readCsv(join(dataDir, "conditions.csv")))
    if (c.CODE === "44054006" && usable(c.PATIENT, c.START)) diabetic.add(c.PATIENT);

  const firstMetformin = new Map<string, string>();
  for await (const m of readCsv(join(dataDir, "medications.csv"))) {
    if (!/metformin/i.test(m.DESCRIPTION) || !m.CODE) continue;
    const day = usable(m.PATIENT, m.START);
    const earliest = firstMetformin.get(m.PATIENT);
    if (day && (!earliest || day < earliest)) firstMetformin.set(m.PATIENT, day);
  }

  const cohort = new Map([...firstMetformin].filter(([id, day]) => diabetic.has(id) && isAdultOn(birth.get(id)!, day)));
  const matched = new Set<string>();
  for await (const o of readCsv(join(dataDir, "observations.csv"))) {
    if (o.CODE !== "4548-4") continue;
    const start = cohort.get(o.PATIENT);
    const day = usable(o.PATIENT, o.DATE);
    if (!start || !day || day <= start || o.VALUE === "") continue;
    const percent = o.UNITS === "%" ? decimal(o.VALUE) : o.UNITS === "mmol/mol" ? decimal(o.VALUE) * 0.09148 + 2.152 : NaN;
    if (percent > 5.7 && percent <= 25) matched.add(o.PATIENT);
  }
  return { startedMetformin: firstMetformin.size, adultWithDiabetes: cohort.size, answer: matched.size };
}
