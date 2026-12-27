import { z } from "zod";

/**
 * A plan is the only thing the query API accepts. It is a short list of filters with
 * no free-form code, so neither a person nor an AI can ask for names, rows or SQL.
 */
const when = z.enum(["any", "before", "after"]).describe("Compared with the anchor date. before/after mean a different calendar day.");
// Days, not months. Months differ in length, so after date shifting "6 months" could end on a
// different day and change the answer. A number of days never changes.
const withinDays = z.number().int().min(1).max(36_500).optional().describe("Only with before/after: at most this many days from the anchor date. 1 month = 30, 6 months = 183, 1 year = 365");
const has = z.boolean().describe("true = the patient has this, false = the patient does not");

export const Criterion = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("condition"), value: z.string().describe("SNOMED code"), has, when, withinDays }),
  z.strictObject({ type: z.literal("drug"), value: z.string().describe("generic drug name"), has, when, withinDays }),
  z.strictObject({
    type: z.literal("lab"),
    value: z.string().describe("LOINC code"),
    op: z.enum([">", ">=", "<", "<="]),
    threshold: z.number(),
    has,
    when,
    withinDays,
  }),
  z.strictObject({ type: z.literal("sex"), value: z.enum(["F", "M"]) }),
]);

export const Plan = z.strictObject({
  anchor: z
    .strictObject({ type: z.enum(["condition", "drug"]), value: z.string() })
    .nullable()
    .describe("The event that starts the clock: the first time a patient had this condition or drug"),
  ageAtAnchor: z.strictObject({ min: z.number().int().nullable(), max: z.number().int().nullable() }).nullable(),
  criteria: z.array(Criterion),
});

export type Criterion = z.infer<typeof Criterion>;
export type Plan = z.infer<typeof Plan>;

export const MAX_CRITERIA = 5;

/** Checks that need the whole plan. Returns a message for the user, or null if fine. */
export function planProblem(plan: Plan): string | null {
  if (!plan.anchor && plan.criteria.length === 0) return "Choose at least one filter.";
  if (plan.criteria.length > MAX_CRITERIA) return `Use at most ${MAX_CRITERIA} filters. Long lists of filters can single people out.`;
  if (!plan.anchor && plan.ageAtAnchor) return "Age needs a starting point, such as the first metformin date.";
  if (!plan.anchor && plan.criteria.some((c) => "when" in c && c.when !== "any")) return "Before and after need a starting point, such as a first drug date.";
  if (plan.criteria.some((c) => "when" in c && c.when === "any" && c.withinDays !== undefined)) return "A time limit needs before or after.";
  const { min, max } = plan.ageAtAnchor ?? { min: null, max: null };
  if ([min, max].some((age) => age !== null && (age < 0 || age > 89))) return "Ages must be 0 to 89. People of 90 and over are too few to separate.";
  if (min !== null && max !== null && min > max) return "The minimum age is higher than the maximum age.";
  return null;
}
