/**
 * Turns a prescription description into generic ingredient names.
 *   "24 HR Metformin hydrochloride 500 MG Extended Release Oral Tablet" -> "metformin"
 *   "Acetaminophen 325 MG / oxyCODONE Hydrochloride 5 MG Oral Tablet"   -> "acetaminophen + oxycodone"
 */

/** Brand names carry no ingredient in the text, so they need a lookup. */
const BRANDS: [RegExp, string[]][] = [
  [/^(camila|errin|jolivette)\b/i, ["norethindrone"]],
  [/^estrostep/i, ["ethinyl estradiol", "norethindrone"]],
  [/^norinyl/i, ["mestranol", "norethindrone"]],
  [/^(levora|seasonique)\b/i, ["ethinyl estradiol", "levonorgestrel"]],
  [/^(ortho tri-cyclen|trinessa)\b/i, ["ethinyl estradiol", "norgestimate"]],
  [/^natazia/i, ["dienogest", "estradiol valerate"]],
  [/^yaz\b/i, ["drospirenone", "ethinyl estradiol"]],
  [/^nuvaring/i, ["ethinyl estradiol", "etonogestrel"]],
  [/^(kyleena|liletta|mirena)\b/i, ["levonorgestrel"]],
  [/^verzenio/i, ["abemaciclib"]],
  [/^pulmozyme/i, ["dornase alfa"]],
];

/** Salts are part of these names, not a removable suffix. */
const KEEP_WHOLE = ["sodium chloride", "calcium carbonate", "ferrous sulfate"];

const SPELLING: Record<string, string> = {
  "insulin human isophane": "insulin isophane",
  "regular insulin human": "insulin regular",
  "nitrofurantoin macrocrystals": "nitrofurantoin",
  "cyclosporine modified": "cyclosporine",
  "heparin porcine": "heparin",
  "alendronic acid": "alendronate",
  "penicillin v": "penicillin v",
};

const PREFIXES = /^(nda\d+|abuse-deterrent|\d+(\.\d+)?\s*(hr|ml|actuat)|24hr)\s+/i;
const STRENGTH = /\s\d[\d.]*\s*(mg|mcg|g|ml|unt|meq|%)(\/[\d.]*\s*[a-z]+)?\b.*$/i;
const FORM_WORDS =
  /\b(oral|injectable|injection|tablet|capsule|solution|suspension|chewable|extended release|delayed release|transdermal|patch|topical|cream|implant|drug implant|prefilled syringe)\b/gi;
const SALTS =
  /\s(hydrochloride|hydrocholoride|hydrobromide|sulfate|sodium|potassium|maleate|monohydrate|succinate|acetate|bitartrate|propionate|citrate|tartrate|mesylate|besylate|calcium)\b/gi;

function ingredient(part: string): string {
  let name = part.replace(/\[[^\]]*\]/g, " ").trim();
  while (PREFIXES.test(name)) name = name.replace(PREFIXES, "");
  name = ` ${name}`.replace(STRENGTH, "").replace(FORM_WORDS, " ");
  name = name.toLowerCase().replace(/\s+/g, " ").trim();
  if (!KEEP_WHOLE.includes(name)) name = ` ${name}`.replace(SALTS, "").replace(/\s+/g, " ").trim();
  return SPELLING[name] ?? name;
}

export interface DrugName {
  generic: string;
  /** False when nothing usable was left, so a person should look at it. */
  resolved: boolean;
}

export function genericDrugName(description: string): DrugName {
  const text = description.trim();
  const brand = BRANDS.find(([pattern]) => pattern.test(text));
  if (brand) return { generic: brand[1].join(" + "), resolved: true };

  // " / " separates ingredients, while "MG/ML" is a strength.
  const parts = text.split(/\s\/\s|(?<=[a-z]{4})\/(?=[a-z]{4})/i);
  const names = [...new Set(parts.map(ingredient).filter(Boolean))].sort();
  const resolved = names.length > 0 && !/\bday pack\b/i.test(text);
  return { generic: names.join(" + ") || text.toLowerCase(), resolved };
}
