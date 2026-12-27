import { runBadInputs } from "@/demo/bad-inputs";
import { handle } from "@/server/http";

/** Runs the real pipeline on a small made-up hospital with bad rows added. */
export async function POST() {
  return handle(async () => Response.json(await runBadInputs()));
}
