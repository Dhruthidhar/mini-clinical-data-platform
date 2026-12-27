import type { CatalogItem } from "../query/engine";
import type { Criterion, Plan } from "../query/plan";

/**
 * Turns a plain-English question into a plan with fixed rules and no AI.
 * It is the backup when Claude is not set up, so it handles common wording only.
 *
 * A wrong number is worse than no number. If any word is left over that these rules do not
 * understand, such as "or", "average" or "within 90 days", there is no plan.
 */
const EVERYDAY_WORDS: [RegExp, CatalogItem["type"], string][] = [
  [/\btype (2|ii|two) diabet(es|ics?)\b|\bdiabet(es|ics?)\b/gi, "condition", "44054006"],
  [/\b(hb ?a1c|a1c)\b/gi, "lab", "4548-4"],
  [/\bhigh blood pressure\b/gi, "condition", "59621000"],
  [/\bsystolic( blood pressure)?\b/gi, "lab", "8480-6"],
  [/\bheart attacks?\b/gi, "condition", "22298006"],
  [/\bobes(e|ity)\b/gi, "condition", "162864005"],
  [/\bbmi\b/gi, "lab", "39156-5"],
  [/\b(blood sugar|glucose)\b/gi, "lab", "2339-0"],
  [/\bldl\b/gi, "lab", "18262-6"],
  [/\bcholesterol\b/gi, "lab", "2093-3"],
  [/\begfr\b/gi, "lab", "33914-3"],
];

/** Words that do not change what is being counted. */
const FILLER = new Set(`how many number of count the a an all any and but also with who whom that their they them those these there is are was were be been
  have has had having patient patients people person women woman female females men man male males adult adults
  both whose at least one result results value values level levels test tests reading readings
  when after before since start starts started starting begin began first date taking take takes took taken on
  being diagnosed diagnosis prescribed prescription for later ever in`.split(/\s+/));

const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const DAYS_IN = { day: 1, week: 7, month: 365.25 / 12, year: 365.25 };
const TIME_LIMIT = new RegExp(`\\b(?:within|in)(?:(?: the)?(?: first| next)? (\\d{1,4}|a|${NUMBER_WORDS.join("|")})| the first) (day|week|month|year)(s?)(?: (?:of|after|before|from|since))?\\b`, "i");

function readTimeLimit(text: string) {
  const match = TIME_LIMIT.exec(text);
  // "In the first months" does not say how many.
  if (!match || (!match[1] && match[3])) return null;
  const word = (match[1] ?? "a").toLowerCase();
  const amount = word === "a" ? 1 : NUMBER_WORDS.includes(word) ? NUMBER_WORDS.indexOf(word) : Number(word);
  const days = Math.round(amount * DAYS_IN[match[2].toLowerCase() as keyof typeof DAYS_IN]);
  return { when: /before$/i.test(match[0]) ? "before" : "after", withinDays: days, start: match.index, length: match[0].length } as const;
}

const NEGATION = /\b(no|not|never|without|excluding)((?:\s+(?:had|have|having|taking|taken|took|been|diagnosed|prescribed|with|on|any|a|an|history|of))*)\s*$/i;

interface Mention {
  type: CatalogItem["type"];
  value: string;
  start: number;
  end: number;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const shortLabel = (label: string) => label.replace(/\s*[([].*$/, "").trim();

function findMentions(question: string, catalog: CatalogItem[]): Mention[] {
  const found: Mention[] = [];
  const add = (pattern: RegExp, type: Mention["type"], value: string) => {
    for (const m of question.matchAll(pattern)) found.push({ type, value, start: m.index, end: m.index + m[0].length });
  };
  const inCatalog = (type: string, value: string) => catalog.some((c) => c.type === type && c.value === value);
  for (const [pattern, type, value] of EVERYDAY_WORDS) if (inCatalog(type, value)) add(pattern, type, value);
  for (const item of catalog) {
    const label = shortLabel(item.label);
    if (label.length >= 4) add(new RegExp(`(?<![\\w-])${escape(label)}(?![\\w-])`, "gi"), item.type, item.value);
  }
  // Prefer the longest match, so "diabetic renal disease" is not read as "diabetes".
  found.sort((a, b) => b.end - b.start - (a.end - a.start));
  const chosen: Mention[] = [];
  for (const m of found) if (!chosen.some((c) => m.start < c.end && c.start < m.end)) chosen.push(m);
  return chosen.sort((a, b) => a.start - b.start);
}

function readAge(q: string): { age: Plan["ageAtAnchor"]; text: string } {
  const between = /\b(?:aged?|ages) (?:between )?(\d{1,2})\s*(?:-|to|and)\s*(\d{1,2})\b/i.exec(q);
  if (between) return { age: { min: Number(between[1]), max: Number(between[2]) }, text: between[0] };
  const min = /\baged? (?:at least |over )?(\d{1,2})(?: years)?(?: old)?(?: or (?:over|older|above)|\+)?|\b(\d{1,2}) years (?:old )?or (?:over|older)|\b(?:patients|people|those|women|men|females|males|adults) over (\d{1,2})\b/i.exec(q);
  const max = /\b(?:aged? )?(?:under|younger than) (\d{1,2})\b(?!\s*(?:%|\.\d))/i.exec(q);
  if (max) return { age: { min: null, max: Number(max[1]) - 1 }, text: max[0] };
  if (min) {
    const age = Number(min[1] ?? min[2] ?? min[3]);
    const strictlyOver = min[3] !== undefined || /\bover \d/i.test(min[0]);
    return { age: { min: strictlyOver ? age + 1 : age, max: null }, text: min[0] };
  }
  return { age: /\badults?\b/i.test(q) ? { min: 18, max: null } : null, text: "" };
}

const COMPARISONS: [RegExp, ">" | ">=" | "<" | "<="][] = [
  [/(?:at least|>=|no less than)\s*(\d+(?:\.\d+)?)/i, ">="],
  [/(?:at most|<=|no more than|up to)\s*(\d+(?:\.\d+)?)/i, "<="],
  [/(?:above|over|more than|greater than|higher than|>)\s*(\d+(?:\.\d+)?)/i, ">"],
  [/(?:below|under|less than|lower than|<)\s*(\d+(?:\.\d+)?)/i, "<"],
];

export const planFromRules = (question: string, catalog: CatalogItem[]): Plan | null => readWithRules(question, catalog).plan;

export function readWithRules(question: string, catalog: CatalogItem[]): { plan: Plan | null; notUnderstood: string[] } {
  const mentions = findMentions(question, catalog);
  const { age, text: ageText } = readAge(question);
  const hasTiming = /\b(after|before|since|started|starting|when they)\b/i.test(question) || TIME_LIMIT.test(question);

  let anchor: Mention | undefined;
  if (age || hasTiming) {
    const events = mentions.filter((m) => m.type !== "lab");
    const started = events.find((m) => /\b(start(ed|ing)?|began|first|after|before|since|(day|week|month|year)s? (of|from))\s+(taking\s+|their\s+|a\s+|first\s+|being\s+|diagnosed\s+with\s+|diagnosis\s+of\s+)*$/i.test(question.slice(0, m.start)));
    anchor = started ?? events.find((m) => m.type === "drug") ?? events[0];
  }

  // Everything the rules use is blanked out here. Whatever is left was not understood.
  let unused = question.replace(ageText, (used) => " ".repeat(used.length));
  const markUsed = (start: number, length: number) => {
    unused = unused.slice(0, start) + " ".repeat(length) + unused.slice(start + length);
  };
  for (const m of mentions) markUsed(m.start, m.end - m.start);

  const criteria: Criterion[] = [];
  mentions.forEach((m, i) => {
    if (anchor && m.type === anchor.type && m.value === anchor.value) return;
    if (criteria.some((c) => c.type === m.type && c.value === m.value)) return;
    const before = question.slice(mentions[i - 1]?.end ?? 0, m.start);
    const following = question.slice(m.end, mentions[i + 1]?.start ?? question.length);
    const negation = NEGATION.exec(before);
    if (negation) markUsed(m.start - before.length + negation.index, negation[0].length);
    const has = !negation;
    const timing = anchor && /\b(after|since)\b/i.test(following) ? "after" : anchor && /\bbefore\b/i.test(following) ? "before" : "any";
    const limit = anchor ? readTimeLimit(following) : null;
    const time = limit ? { when: limit.when, withinDays: limit.withinDays } : { when: timing } as const;
    if (limit) markUsed(m.end + limit.start, limit.length);
    if (m.type !== "lab") {
      criteria.push({ type: m.type, value: m.value, has, ...time });
      return;
    }
    for (const [pattern, op] of COMPARISONS) {
      const match = pattern.exec(following);
      if (!match) continue;
      const unit = catalog.find((c) => c.type === "lab" && c.value === m.value)?.unit ?? "";
      const after = following.slice(match.index + match[0].length);
      const unitText = [unit, "%"].find((u) => u && after.trimStart().toLowerCase().startsWith(u.toLowerCase()) && (u !== "%" || unit === "%"));
      markUsed(m.end + match.index, match[0].length + (unitText ? after.length - after.trimStart().length + unitText.length : 0));
      criteria.push({ type: "lab", value: m.value, op, threshold: Number(match[1]), has, ...time });
      break;
    }
  });
  if (/\b(women|woman|females?)\b/i.test(question)) criteria.push({ type: "sex", value: "F" });
  else if (/\b(men|man|males?)\b/i.test(question)) criteria.push({ type: "sex", value: "M" });

  const words = unused.match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) ?? [];
  const notUnderstood = [...new Set(words.map((w) => w.toLowerCase().replace(/[.'’-]+$/, "")))].filter((w) => !FILLER.has(w));
  // A lab test without a limit, or an age with nothing to measure it from, is also not usable.
  const labWithoutLimit = mentions.some((m) => m.type === "lab" && !criteria.some((c) => c.type === "lab" && c.value === m.value));
  if (notUnderstood.length > 0 || labWithoutLimit || (age && !anchor) || (!anchor && criteria.length === 0)) return { plan: null, notUnderstood };
  const plan: Plan = { anchor: anchor ? { type: anchor.type as "condition" | "drug", value: anchor.value } : null, ageAtAnchor: age, criteria };
  return { plan, notUnderstood: [] };
}
