import { describe, expect, it } from "vitest";
import { exposedGroups } from "../src/attack/attack";
import { revealsSmallGroup, PrivacyGuard } from "../src/query/guard";

/** People numbered from..to, inclusive. */
const range = (from: number, to: number) => new Set(Array.from({ length: to - from + 1 }, (_, i) => String(from + i)));
const minus = (a: Set<string>, b: Set<string>) => new Set([...a].filter((x) => !b.has(x)));
const everyone = range(1, 200);

describe("privacy guard", () => {
  it("refuses 9 people and releases 10", () => {
    expect(new PrivacyGuard(everyone).review([range(1, 9)])).toBe("small_count");
    expect(new PrivacyGuard(everyone).review([range(1, 10)])).toBeNull();
  });

  it("gives an empty group the same refusal as a small one", () => {
    expect(new PrivacyGuard(everyone).review([new Set()])).toBe("small_count");
  });

  it("refuses a group that is a few people away from an earlier answer", () => {
    const guard = new PrivacyGuard(everyone);
    expect(guard.review([range(1, 100)])).toBeNull();
    expect(guard.review([range(1, 97)])).toBe("small_gap");
    expect(guard.review([range(1, 90)])).toBeNull();
  });

  it("refuses a group that leaves out only a few of all patients", () => {
    expect(new PrivacyGuard(everyone).review([range(1, 195)])).toBe("small_gap");
  });

  it("always repeats an answer it already gave", () => {
    const guard = new PrivacyGuard(everyone);
    guard.review([range(1, 50)]);
    expect(guard.review([range(1, 50)])).toBeNull();
  });

  it("remembers nothing after a refusal", () => {
    const guard = new PrivacyGuard(everyone);
    guard.review([range(1, 100), range(1, 5)]);
    expect(guard.cohorts).toHaveLength(1);
  });

  it("stops three large answers from revealing a small overlap", () => {
    // 5 people (96-100) are in both groups. No single pair of answers gives that away.
    const [a, b] = [range(1, 100), range(96, 160)];
    const [notA, notB] = [minus(everyone, a), minus(everyone, b)];
    const neither = minus(notA, b);
    const guard = new PrivacyGuard(everyone);
    expect(guard.review([notA])).toBeNull();
    expect(guard.review([notB])).toBeNull();
    expect(guard.review([neither])).toBe("combination");
    // The brute-force marker agrees that releasing it would have leaked.
    expect(exposedGroups([everyone, notA, notB, neither])).toBeGreaterThan(0);
    expect(exposedGroups(guard.cohorts)).toBe(0);
  });

  it("stops the general tracker, which pads a small group with a large one", () => {
    // The target is 96-100. The tracker T splits everyone in two, so each question looks large.
    const [a, b] = [range(1, 100), range(96, 160)];
    const inT = (x: string) => Number(x) % 2 === 0;
    const part = (group: Set<string>, even: boolean) => new Set([...group].filter((x) => inT(x) === even));
    const guard = new PrivacyGuard(everyone);
    const questions = [part(a, true), part(a, false), part(minus(a, b), true), part(minus(a, b), false)];
    expect(questions.map((q) => guard.review([q]) === null)).not.toEqual([true, true, true, true]);
    expect(exposedGroups(guard.cohorts)).toBe(0);
  });

  it("does not see a leak when overlaps are large", () => {
    expect(revealsSmallGroup(everyone, [everyone, range(1, 100), range(50, 150)])).toBe(false);
  });

  it("allows two unrelated groups that few people share, because no answer gives the overlap away", () => {
    const guard = new PrivacyGuard(everyone);
    expect(guard.review([range(1, 100)])).toBeNull();
    expect(guard.review([range(96, 160)])).toBeNull();
    expect(guard.review([range(96, 100)])).toBe("small_count");
  });

  it("never exposes a small group across 300 random question sessions", () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    let answered = 0;
    for (let session = 0; session < 300; session++) {
      const people = range(1, 60);
      const traits = Array.from({ length: 4 }, () => new Set([...people].filter(() => random(100) < 45)));
      const guard = new PrivacyGuard(people);
      for (let q = 0; q < 6; q++) {
        const chosen = traits.filter(() => random(2)).map((t) => (random(2) ? t : minus(people, t)));
        if (guard.review([new Set([...people].filter((p) => chosen.every((t) => t.has(p))))]) === null) answered++;
      }
      expect(exposedGroups(guard.cohorts)).toBe(0);
    }
    // Refusing everything would also pass, so check that useful answers still get through.
    expect(answered).toBeGreaterThan(600);
  });
});
