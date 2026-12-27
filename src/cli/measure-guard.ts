import { join, resolve } from "node:path";
import { exposedGroups } from "../attack/attack";
import { QueryEngine } from "../query/engine";
import { MINIMUM_COUNT, type Cohort } from "../query/guard";
import type { Plan } from "../query/plan";

/**
 * Compares our privacy guard with the basic rule, "refuse counts under 10", on the real data.
 * In each session someone asks six overlapping questions about four random diagnoses or drugs.
 * Afterwards a separate brute-force check looks for small groups in what they were told.
 */
const SESSIONS = 150;
const QUESTIONS = 6;

/** Fixed random numbers, so everyone gets the same questions. */
let seed = 2027;
const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;

async function main() {
  const engine = await QueryEngine.open(join(resolve(process.env.CLINICAL_OUT ?? "out"), "clinical.duckdb"));
  const items = engine.catalog.filter((c) => c.type !== "lab");
  const basic = { answered: 0, leaks: 0 };
  const ours = { answered: 0, leaks: 0 };
  const times: number[] = [];

  for (let session = 0; session < SESSIONS; session++) {
    const topics = Array.from({ length: 4 }, () => items[random(items.length)]);
    const guarded = engine.sandbox();
    const told: Cohort[] = guarded.releasedCohorts(); // everyone knows the total number of patients
    for (let q = 0; q < QUESTIONS; q++) {
      const chosen = topics.filter(() => random(2)).slice(0, 2);
      if (chosen.length === 0) chosen.push(topics[random(4)]);
      const criteria = chosen.map((c) => ({ type: c.type as "condition" | "drug", value: c.value, has: random(2) > 0, when: "any" as const }));
      const plan: Plan = { anchor: null, ageAtAnchor: null, criteria };

      const groups = (await engine.cohorts(plan)).map((g) => g.cohort);
      if (groups[groups.length - 1].size >= MINIMUM_COUNT) {
        basic.answered++;
        for (const group of groups) if (!told.some((t) => t.size === group.size && [...group].every((id) => t.has(id)))) told.push(group);
      }
      const start = performance.now();
      if ((await guarded.ask(plan)).status === "answered") ours.answered++;
      times.push(performance.now() - start);
    }
    if (exposedGroups(told) > 0) basic.leaks++;
    if (exposedGroups(guarded.releasedCohorts()) > 0) ours.leaks++;
  }
  engine.close();

  const asked = SESSIONS * QUESTIONS;
  console.log(`${SESSIONS} sessions, ${asked} questions`);
  console.log(`Refuse under 10 only:  ${basic.answered} answered, ${basic.leaks} sessions leaked a small group`);
  console.log(`Our privacy guard:     ${ours.answered} answered, ${ours.leaks} sessions leaked a small group`);
  console.log(`Middle time per question: ${Math.round(times.sort((a, b) => a - b)[times.length >> 1])} ms`);
  if (ours.leaks > 0) process.exitCode = 1;
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
