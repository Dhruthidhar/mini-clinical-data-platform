import { createClient } from "@supabase/supabase-js";
import type { Plan } from "../query/plan";

/**
 * The public demo runs on servers that come and go, so each one would forget what the others
 * answered. Supabase keeps the shared history. It holds filters only, never patients or counts.
 * The demo works without it, because every patient there is made up.
 */
const TABLE = "released_queries";
const WAIT_MS = 3000;

function connect() {
  const { SUPABASE_URL: url, SUPABASE_SECRET_KEY: key } = process.env;
  return url && key ? createClient(url, key, { auth: { persistSession: false } }) : null;
}

/** Plans answered in the last hour, oldest first. Empty if Supabase is not set up or not reachable. */
export async function loadOnlineHistory(limit: number): Promise<unknown[]> {
  try {
    const anHourAgo = new Date(Date.now() - 3_600_000).toISOString();
    const result = await connect()?.from(TABLE).select("plan").gt("created_at", anHourAgo).order("id", { ascending: false }).limit(limit).abortSignal(AbortSignal.timeout(WAIT_MS));
    if (result?.error) throw new Error(result.error.message);
    return (result?.data ?? []).map((row) => row.plan as unknown).reverse();
  } catch (error) {
    console.error("The shared history could not be read:", error instanceof Error ? error.message : error);
    return [];
  }
}

export async function saveOnlineHistory(plan: Plan): Promise<void> {
  try {
    const result = await connect()?.from(TABLE).insert({ plan }).abortSignal(AbortSignal.timeout(WAIT_MS));
    if (result?.error) throw new Error(result.error.message);
  } catch (error) {
    console.error("The shared history could not be saved:", error instanceof Error ? error.message : error);
  }
}
