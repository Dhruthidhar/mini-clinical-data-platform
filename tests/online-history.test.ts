import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { RESEARCH_PLAN } from "../src/research/question";
import { loadOnlineHistory, saveOnlineHistory } from "../src/server/online-history";

/** A small stand-in for Supabase, so the tests need no account and no network. */
let server: Server;
let saved: unknown[] = [];
let keys: (string | undefined)[] = [];
let broken = false;

beforeAll(async () => {
  server = createServer((request, response) => {
    let body = "";
    request.on("data", (part) => (body += part));
    request.on("end", () => {
      keys.push(request.headers.apikey as string | undefined);
      response.setHeader("Content-Type", "application/json");
      if (broken) return response.writeHead(500).end('{"message":"down"}');
      if (request.method === "POST") {
        saved.push(JSON.parse(body));
        return response.writeHead(201).end();
      }
      response.end(JSON.stringify([...saved].reverse()));
    });
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
});
afterAll(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  server.close();
});
beforeEach(() => {
  saved = [];
  keys = [];
  broken = false;
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("SUPABASE_URL", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  vi.stubEnv("SUPABASE_SECRET_KEY", "not-a-real-key");
});

describe("shared history of the public demo", () => {
  it("gives back what was saved, oldest first, and stores filters only", async () => {
    const second = { ...RESEARCH_PLAN, criteria: [] };
    await saveOnlineHistory(RESEARCH_PLAN);
    await saveOnlineHistory(second);
    expect(saved).toEqual([{ plan: RESEARCH_PLAN }, { plan: second }]);
    expect(await loadOnlineHistory(20)).toEqual([RESEARCH_PLAN, second]);
    expect(keys.every((k) => k === "not-a-real-key")).toBe(true);
  });

  it("keeps the site working when Supabase is down", async () => {
    broken = true;
    await expect(saveOnlineHistory(RESEARCH_PLAN)).resolves.toBeUndefined();
    expect(await loadOnlineHistory(20)).toEqual([]);
  });

  it("does nothing when Supabase is not set up", async () => {
    vi.stubEnv("SUPABASE_SECRET_KEY", "");
    await saveOnlineHistory(RESEARCH_PLAN);
    expect(await loadOnlineHistory(20)).toEqual([]);
    expect(keys).toEqual([]);
  });
});
