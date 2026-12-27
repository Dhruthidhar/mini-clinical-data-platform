import { join, resolve } from "node:path";
import { runAttack } from "../ai/attack";
import { claudeAvailable } from "../ai/claude";
import { QueryEngine } from "../query/engine";

async function main() {
  const attacker = process.argv.includes("--claude") ? "claude" : "script";
  if (attacker === "claude" && !claudeAvailable()) throw new Error("Set ANTHROPIC_API_KEY to let Claude attack. The scripted attack needs no key.");
  const engine = await QueryEngine.open(join(resolve(process.env.CLINICAL_OUT ?? "out"), "clinical.duckdb"));
  const result = await runAttack(engine, attacker, (m) => console.log(`${m.outcome === "answered" ? "answered" : "BLOCKED "}  ${m.tactic}: ${m.idea}\n          ${m.query}\n          ${m.detail}\n`));
  console.log(`${result.blocked} of ${result.moves} blocked. Small groups exposed by combining the answers: ${result.exposedGroups}`);
  engine.close();
  if (result.exposedGroups > 0) process.exitCode = 1;
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
