import { describe, expect, it } from "vitest";
import { runSwitchedOff, type SwitchRule } from "../src/demo/switch-off";

describe("switching off a rule", () => {
  it("gives the right answer and a clean store when every rule is on", async () => {
    expect(await runSwitchedOff([])).toEqual({ answer: 25, rightAnswer: 25, badRowsLetIn: 0, identifiersFound: 0 });
  });

  it.each<[SwitchRule, object]>([
    ["unknown_unit", { answer: 26, badRowsLetIn: 1 }],
    ["implausible_value", { answer: 26, badRowsLetIn: 1 }],
    ["future_date", { answer: 26, badRowsLetIn: 1 }],
    ["conflicting_patient", { answer: 26, badRowsLetIn: 0 }],
    ["identifier_in_text", { answer: 25, badRowsLetIn: 0, identifiersFound: 1 }],
    ["exact_duplicate", { answer: 25, badRowsLetIn: 1 }],
    ["unknown_patient", { answer: 25, badRowsLetIn: 1 }],
    ["invalid_date", { answer: 25, badRowsLetIn: 1 }],
    ["not_a_number", { answer: 25, badRowsLetIn: 1 }],
  ])("without %s", async (rule, expected) => {
    expect(await runSwitchedOff([rule])).toMatchObject(expected);
  });

  it("adds up the damage when several are off", async () => {
    expect(await runSwitchedOff(["unknown_unit", "implausible_value", "future_date", "conflicting_patient"])).toMatchObject({ answer: 29 });
  });
});
