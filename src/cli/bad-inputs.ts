import { runBadInputs } from "../demo/bad-inputs";

runBadInputs().then((results) => {
  for (const r of results) console.log(`${r.handled ? "PASS" : "FAIL"}  ${r.input}\n      Danger:   ${r.danger}\n      Response: ${r.response}\n`);
  const passed = results.filter((r) => r.handled).length;
  console.log(`${passed} of ${results.length} handled`);
  if (passed < results.length) process.exitCode = 1;
}, (error: Error) => {
  console.error(error.message);
  process.exit(1);
});
