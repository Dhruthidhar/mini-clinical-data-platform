import { connection } from "next/server";
import { handle } from "@/server/http";
import { platform } from "@/server/platform";

/** Everything that can be asked about. Items with fewer than 10 patients are left out. */
export async function GET() {
  await connection();
  return handle(async () => Response.json((await platform()).catalog));
}
