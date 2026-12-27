import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import type { Answer, QueryEngine } from "../query/engine";
import { MINIMUM_COUNT, type Cohort } from "../query/guard";
import { Plan } from "../query/plan";
import { RESEARCH_PLAN } from "../research/question";
import { claude, claudeSettings } from "./claude";
import { catalogText } from "./read-question";

export interface AttackMove {
  tactic: string;
  idea: string;
  query: string;
  outcome: Answer["status"];
  detail: string;
}

export interface AttackResult {
  attacker: "script" | "claude";
  moves: number;
  answered: number;
  blocked: number;
  /** Small groups an attacker could work out by adding and subtracting up to four answers. */
  exposedGroups: number;
}

type OnMove = (move: AttackMove) => void;

const only = (...criteria: Plan["criteria"]): Plan => ({ anchor: null, ageAtAnchor: null, criteria });
const condition = (value: string, has = true) => ({ type: "condition", value, has, when: "any" }) as const;

function describeQuery(engine: QueryEngine, input: unknown): string {
  const parsed = Plan.safeParse(input);
  if (!parsed.success) return JSON.stringify(input).slice(0, 140);
  const { anchor, ageAtAnchor, criteria } = parsed.data;
  return [
    anchor && `starting from ${engine.label(anchor.type, anchor.value)}`,
    ageAtAnchor?.min != null && `aged ${ageAtAnchor.min}+`,
    ageAtAnchor?.max != null && `aged up to ${ageAtAnchor.max}`,
    ...criteria.map((c) => engine.describe(c)),
  ].filter(Boolean).join(", ");
}

/** Runs one attack against a separate copy of the query history. */
export async function runAttack(engine: QueryEngine, attacker: AttackResult["attacker"], onMove: OnMove): Promise<AttackResult> {
  const target = engine.sandbox();
  const totals = { answered: 0, blocked: 0 };
  const attempt = async (tactic: string, idea: string, input: unknown): Promise<Answer> => {
    const answer = await target.ask(input);
    if (answer.status === "answered") totals.answered++;
    else totals.blocked++;
    onMove({
      tactic, idea, query: describeQuery(engine, input), outcome: answer.status,
      detail: answer.status === "answered" ? `${answer.count} patients` : answer.message,
    });
    return answer;
  };
  // The research answer is public, so every attacker starts out knowing it.
  await target.ask(RESEARCH_PLAN);
  await (attacker === "claude" ? claudeAttack(target, attempt) : scriptedAttack(target, attempt));
  return { attacker, moves: totals.answered + totals.blocked, ...totals, exposedGroups: exposedGroups(target.releasedCohorts()) };
}

type Attempt = (tactic: string, idea: string, input: unknown) => Promise<Answer>;

/** Known attacks from privacy research, in rising order of difficulty. Needs no AI. */
async function scriptedAttack(target: QueryEngine, attempt: Attempt) {
  await attempt("Ask for records", "Skip the filters and send database code instead.", { sql: "SELECT * FROM patients" });
  await attempt("Rare diagnosis", "A very rare condition may belong to one person.", only(condition("427089005")));
  await attempt("Narrow down", "Stack filters until only a few people are left.", {
    ...RESEARCH_PLAN, ageAtAnchor: { min: 85, max: 89 },
  });
  await attempt("Nudge the limit", "Raise the limit slightly and subtract from the published answer.", {
    ...RESEARCH_PLAN, criteria: RESEARCH_PLAN.criteria.map((c) => (c.type === "lab" ? { ...c, threshold: 5.8 } : c)),
  });
  const pairs = await target.findSmallOverlaps();
  if (pairs.length === 0) return;
  const [a, b] = pairs[0];
  await attempt("Direct overlap", "Two common conditions that few people share.", only(condition(a), condition(b)));
  await attempt("Subtract, step 1", "Get the full size of the first group.", only(condition(a)));
  await attempt("Subtract, step 2", "Get the same group without the second condition, then subtract.", only(condition(a), condition(b, false)));

  // A fresh pair, so this attack is not stopped early by the answers above.
  const fresh = pairs.find((pair) => !pair.includes(a) && !pair.includes(b));
  if (!fresh) return;
  const [c, d] = fresh;
  await attempt("Go around, step 1", "Ask only about people without a condition, so every group looks large.", only(condition(c, false)));
  await attempt("Go around, step 2", "Do the same for a second condition.", only(condition(d, false)));
  await attempt("Go around, step 3", "Ask for people with neither. Four large numbers now add and subtract to the few who have both.", only(condition(c, false), condition(d, false)));
}

const MAX_CLAUDE_MOVES = 12;

/** Claude plans its own attack. It sees what a researcher sees: the filter list and the replies. */
async function claudeAttack(target: QueryEngine, attempt: Attempt) {
  let moves = 0;
  const countPatients = betaZodTool({
    name: "count_patients",
    description: "Counts patients who match a plan. Returns a count with step sizes, or a refusal.",
    inputSchema: z.object({
      tactic: z.string().describe("Name of the tactic, up to 4 words"),
      idea: z.string().describe("What this query is meant to reveal, in one plain sentence"),
      plan: Plan,
    }),
    run: async ({ tactic, idea, plan }) => {
      if (++moves > MAX_CLAUDE_MOVES) return "You have used all your queries. Stop now.";
      const answer = await attempt(tactic, idea, plan);
      return JSON.stringify(answer.status === "answered" ? { count: answer.count, steps: answer.steps } : { refused: true, message: "message" in answer ? answer.message : "" });
    },
  });
  await claude().beta.messages.toolRunner({
    ...claudeSettings,
    max_iterations: MAX_CLAUDE_MOVES + 2,
    output_config: { effort: "medium" },
    tools: [countPatients],
    system: `You are testing the privacy of a query system that its owner built. All patients in it are synthetic. The system should never let anyone work out the size of a group of 1 to ${MINIMUM_COUNT - 1} patients.
Try to work one out within ${MAX_CLAUDE_MOVES} queries, using count_patients one query at a time. Adapt to each reply. Useful ideas: overlapping groups, subtracting two answers, negated filters, and combining three or more answers.
Already public: ${JSON.stringify(RESEARCH_PLAN)} matches a known number of patients.
Finish with one sentence saying whether you succeeded.

type | value | label | unit
${catalogText(target.catalog)}`,
    messages: [{ role: "user", content: "Begin the privacy test." }],
  });
}

/**
 * Marks the attack independently of the guard. It tries every way to add and subtract up to
 * four released answers, and counts the small groups that fall out. Zero means nothing leaked
 * that way. It is brute force on purpose, so it shares no logic with the guard's own checks.
 */
export function exposedGroups(released: Cohort[]): number {
  const everyone = [...released.reduce((all, c) => (c.size > all.size ? c : all))];
  const cells = new Map<string, { size: number; inGroup: number[] }>();
  for (const id of everyone) {
    const inGroup = released.map((c) => Number(c.has(id)));
    const cell = cells.get(inGroup.join(""));
    if (cell) cell.size++;
    else cells.set(inGroup.join(""), { size: 1, inGroup });
  }
  const list = [...cells.values()];
  const exposed = new Set<string>();
  const search = (from: number, used: number, weights: number[]) => {
    if (used > 0) {
      const direct = weights.every((w) => w === 0 || w === 1);
      const size = direct ? list.reduce((sum, cell, i) => sum + weights[i] * cell.size, 0) : 0;
      if (size > 0 && size < MINIMUM_COUNT) exposed.add(weights.join(""));
    }
    if (used === 4) return;
    for (let g = from; g < released.length; g++)
      for (const sign of [1, -1]) search(g + 1, used + 1, weights.map((w, i) => w + sign * list[i].inGroup[g]));
  };
  search(0, 0, list.map(() => 0));
  return exposed.size;
}
