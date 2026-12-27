import type { Plan } from "../query/plan";

export const QUESTION =
  "How many patients aged 18 or over when they started metformin, with type 2 diabetes, had at least one HbA1c above 5.7% after their first metformin date?";

/** The hackathon's research question, written as an ordinary query plan. */
export const RESEARCH_PLAN: Plan = {
  anchor: { type: "drug", value: "metformin" },
  ageAtAnchor: { min: 18, max: null },
  criteria: [
    { type: "condition", value: "44054006", has: true, when: "any" },
    { type: "lab", value: "4548-4", op: ">", threshold: 5.7, has: true, when: "after" },
  ],
};
