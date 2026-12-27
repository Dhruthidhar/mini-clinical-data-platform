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
  given when they start starts started starting begin began first date taking take takes took taken on
  being diagnosed diagnosis prescribed prescription for ever in`.split(/\s+/));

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
  const young = /\b(?:before|younger than) (?:the )?(?:age (?:of )?|turning )(\d{1,2})\b/i.exec(q);
  if (young) return { age: { min: null, max: Number(young[1]) - 1 }, text: young[0] };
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

/** Words that point at the event everything else is measured from, such as "after starting". */
const BEFORE_ANCHOR = "(?:taking |their |a |an |the |first |being |diagnosed with |diagnosis of |starting |they |were |was |started )*$";
const RELATION = new RegExp(`\\b(?:after|before|since|(?:day|week|month|year)s? (?:of|from)) ${BEFORE_ANCHOR}`, "i");
const START = new RegExp(`\\b(?:start(?:ed|ing)?|began|first|when) ${BEFORE_ANCHOR}`, "i");
const DIRECTION = /\b(after|afterwards|since|before)\b/i;

export interface RulesReading {
  plan: Plan | null;
  notUnderstood: string[];
  /** The same question with a word swapped for something that is in the data. */
  suggestions: string[];
}

export function readWithRules(question: string, catalog: CatalogItem[]): RulesReading {
  const mentions = findMentions(question, catalog);
  const { age, text: ageText } = readAge(question);
  const same = (a: Mention | undefined, b: Mention | undefined) => a?.type === b?.type && a?.value === b?.value;

  // Everything the rules use is blanked out here. Whatever is left was not understood.
  let unused = question.replace(ageText, (used) => " ".repeat(used.length));
  const markUsed = (start: number, length: number) => {
    unused = unused.slice(0, start) + " ".repeat(length) + unused.slice(start + length);
  };
  for (const m of mentions) markUsed(m.start, m.end - m.start);
  const unclear = new Set<string>();

  // The anchor is the event that dates and ages are measured from.
  const events = mentions.filter((m) => m.type !== "lab");
  const textBefore = (m: Mention) => `${question.slice(0, m.start).replace(/\s+/g, " ").trimEnd()} `;
  const anchor = events.find((m) => RELATION.test(textBefore(m))) ?? (age || /\b(start|began|when)/i.test(question) || TIME_LIMIT.test(question) || DIRECTION.test(question) ? events.find((m) => START.test(textBefore(m))) : undefined);

  const criteria: Criterion[] = [];
  mentions.forEach((m, i) => {
    if (same(m, anchor)) return;
    const previousEnd = mentions[i - 1]?.end ?? 0;
    const before = question.slice(previousEnd, m.start);
    const following = question.slice(m.end, mentions[i + 1]?.start ?? question.length);
    if (criteria.some((c) => c.type === m.type && c.value === m.value)) {
      unclear.add(question.slice(m.start, m.end).toLowerCase());
      return;
    }
    const negation = NEGATION.exec(before);
    if (negation) markUsed(m.start - before.length + negation.index, negation[0].length);
    const has = !negation;

    // Timing must point at the anchor. "After" something else is a different question.
    const limit = readTimeLimit(following);
    const word = limit ? null : DIRECTION.exec(following);
    let time: { when: "any" | "before" | "after"; withinDays?: number } = { when: "any" };
    if ((limit || word) && anchor && (i === mentions.length - 1 || same(mentions[i + 1], anchor))) {
      time = limit ? { when: limit.when, withinDays: limit.withinDays } : { when: /before/i.test(word![0]) ? "before" : "after" };
      if (limit) markUsed(m.end + limit.start, limit.length);
      else markUsed(m.end + word!.index, word![0].length);
      // We can check for a prescription after a date, not that it was the very first one.
      if (m.type !== "lab" && time.when === "after" && /\b(start\w*|began|first)\b/i.test(before)) unclear.add("started");
    }

    if (m.type !== "lab") {
      criteria.push({ type: m.type, value: m.value, has, ...time });
      return;
    }
    // "First" or "latest" result is a different question from "at least one".
    if (/\bfirst\s*$/i.test(before)) unclear.add("first");
    for (const [pattern, op] of COMPARISONS) {
      const match = pattern.exec(following);
      if (!match) continue;
      const unit = catalog.find((c) => c.type === "lab" && c.value === m.value)?.unit ?? "";
      const after = following.slice(match.index + match[0].length);
      const unitText = [unit, "%"].find((u) => u && after.trimStart().toLowerCase().startsWith(u.toLowerCase()) && (u !== "%" || unit === "%"));
      markUsed(m.end + match.index, match[0].length + (unitText ? after.length - after.trimStart().length + unitText.length : 0));
      criteria.push({ type: "lab", value: m.value, op, threshold: Number(match[1]), has, ...time });
      return;
    }
    unclear.add(`${question.slice(m.start, m.end)} without a limit`);
  });
  if (/\b(women|woman|females?)\b/i.test(question)) criteria.push({ type: "sex", value: "F" });
  else if (/\b(men|man|males?)\b/i.test(question)) criteria.push({ type: "sex", value: "M" });

  if (age) {
    // Age needs a moment. "Aged 65 with diabetes" could mean now, or when it was diagnosed.
    const when = /\bwhen\b/i.exec(question);
    if (!anchor || (when && !same(mentions.find((m) => m.start > when.index), anchor))) unclear.add(`${ageText || "adults"} at what moment`);
  }

  const words = [...unused.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu)].map((m) => ({ text: m[0].replace(/[.'’-]+$/, ""), start: m.index }));
  const strange = words.filter((w) => !FILLER.has(w.text.toLowerCase()));
  for (const w of strange) unclear.add(w.text.toLowerCase());
  if (unclear.size > 0 || (!anchor && criteria.length === 0)) return { plan: null, notUnderstood: [...unclear], suggestions: suggest(question, strange, catalog) };
  return {
    plan: { anchor: anchor ? { type: anchor.type as "condition" | "drug", value: anchor.value } : null, ageAtAnchor: age, criteria },
    notUnderstood: [], suggestions: [],
  };
}

/** Everyday words for groups of items, and words to look for in the data's own names. */
const FAMILIES: Record<string, RegExp> = {
  cancer: /cancer|carcinoma|malignant/i, statin: /statin$/i, statins: /statin$/i, opioid: /codone|morphine|meperidine/i, opioids: /codone|morphine|meperidine/i,
};

/** Offers the closest items in the data instead of guessing which one was meant. */
function suggest(question: string, strange: { text: string; start: number }[], catalog: CatalogItem[]): string[] {
  for (let from = 0; from < strange.length; from++) {
    // Try the longest run of neighbouring words first, such as "chronic kidney disease".
    for (let to = Math.min(strange.length, from + 4); to > from; to--) {
      const run = strange.slice(from, to);
      const [start, end] = [run[0].start, run[run.length - 1].start + run[run.length - 1].text.length];
      const phrase = question.slice(start, end);
      if (/[^\p{L}\s'-]/u.test(phrase) || phrase.length < 4) continue;
      const parts = phrase.toLowerCase().split(/\s+/);
      const family = FAMILIES[phrase.toLowerCase()];
      const found = catalog.filter((c) => c.type !== "lab" && (family ? family.test(c.label) : parts.every((p) => new RegExp(`(?<!\\p{L})${escape(p)}`, "iu").test(c.label))));
      if (found.length > 0) return found.slice(0, 4).map((c) => question.slice(0, start) + shortLabel(c.label) + question.slice(end));
    }
  }
  return [];
}
