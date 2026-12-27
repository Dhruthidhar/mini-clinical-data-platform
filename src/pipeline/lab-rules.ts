/** Different spellings of the same unit, and the one spelling to store. */
export const UNIT_ALIASES: [from: string, to: string][] = [
  ["[iU]/L", "U/L"],
  ["IU/L", "U/L"],
];

export interface UnitRule {
  code: string;
  from: string;
  to: string;
  factor: number;
  offset: number;
  /** The rule applies when above < value <= upTo. */
  above: number;
  upTo: number;
  rule: "unit_converted" | "unit_label_corrected";
}

const ALL = { above: -1e300, upTo: 1e300 };

export const UNIT_RULES: UnitRule[] = [
  // IFCC to NGSP master equation for HbA1c.
  { code: "4548-4", from: "mmol/mol", to: "%", factor: 0.09148, offset: 2.152, ...ALL, rule: "unit_converted" },
  { code: "2345-7", from: "mmol/L", to: "mg/dL", factor: 18.016, offset: 0, ...ALL, rule: "unit_converted" },
  { code: "2339-0", from: "mmol/L", to: "mg/dL", factor: 18.016, offset: 0, ...ALL, rule: "unit_converted" },
  { code: "29463-7", from: "[lb_av]", to: "kg", factor: 0.45359237, offset: 0, ...ALL, rule: "unit_converted" },
  // Normal serum globulin is about 2-3.5 g/dL (20-35 g/L). The file says "g/L" next to
  // values of 2-3.5, so the label is wrong, not the number. Dividing by 10 would corrupt it.
  { code: "10834-0", from: "g/L", to: "g/dL", factor: 1, offset: 0, above: -1e300, upTo: 10, rule: "unit_label_corrected" },
  { code: "10834-0", from: "g/L", to: "g/dL", factor: 0.1, offset: 0, above: 10, upTo: 1e300, rule: "unit_converted" },
  // LOINC 33914-3 is by definition already normalised to 1.73 m2 of body surface.
  { code: "33914-3", from: "mL/min", to: "mL/min/{1.73_m2}", factor: 1, offset: 0, ...ALL, rule: "unit_label_corrected" },
];

/** The required unit for these tests, by LOINC code. Every other test uses the most common unit in its file. */
export const PINNED_UNITS: Record<string, string> = {
  "4548-4": "%",
  "2345-7": "mg/dL",
  "2339-0": "mg/dL",
  "29463-7": "kg",
  "8302-2": "cm",
  "10834-0": "g/dL",
  "33914-3": "mL/min/{1.73_m2}",
};

/** Outside these limits a value is a recording error, not a sick patient. */
export const PLAUSIBLE: { code: string; min: number; max: number }[] = [
  { code: "4548-4", min: 2, max: 25 },
  { code: "8302-2", min: 20, max: 280 },
  { code: "29463-7", min: 0.2, max: 700 },
];
