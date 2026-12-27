import { runSwitchedOff, SWITCHES } from "../demo/switch-off";

async function main() {
  const show = (name: string, r: Awaited<ReturnType<typeof runSwitchedOff>>, note = "") =>
    console.log(`${r.answer === r.rightAnswer ? "right" : "WRONG"}  answer ${r.answer}, bad rows let in ${r.badRowsLetIn}, names leaked ${r.identifiersFound}  ${name}\n       ${note}\n`);
  show("Every rule on", await runSwitchedOff([]), "The known right answer.");
  for (const { rule, name, without } of SWITCHES) show(`Off: ${name}`, await runSwitchedOff([rule]), without);
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
