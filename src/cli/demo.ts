import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { demoHospital } from "../demo/demo-hospital";
import { writeFiles } from "../demo/made-up-data";
import { runAndCheck } from "../research/run-and-check";

/** Opens the site with made-up patients, so nobody has to download the real data to try it. */
async function main() {
  const outDir = resolve("out-demo");
  const dataDir = join(outDir, "data");
  writeFiles(dataDir, demoHospital());
  const { report, research } = await runAndCheck({ dataDir, outDir, keyPath: resolve(".secrets/demo.key"), madeUp: true });
  console.log(`Made-up hospital ready in ${report.seconds}s. Answer: ${research.answer}. Second program: ${research.agrees ? "agrees" : "DOES NOT AGREE"}.`);
  console.log("Opening the site. Press Ctrl+C to stop.\n");
  const site = spawn(process.execPath, [resolve("node_modules/next/dist/bin/next"), "dev", ...process.argv.slice(2)], {
    stdio: "inherit", env: { ...process.env, CLINICAL_OUT: outDir },
  });
  site.on("exit", (code) => process.exit(code ?? 0));
}

main().catch((error: Error) => {
  console.error(/EBUSY|EPERM/.test(error.message) ? "The demo is already running. Stop it first." : error.message);
  process.exit(1);
});
