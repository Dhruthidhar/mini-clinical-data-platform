/** Every rule the pipeline can apply. The report counts the rows each one touched. */
export type Action = "rejected" | "removed" | "changed" | "kept and flagged";

export const RULES = {
  malformed_row: ["rejected", "The line does not fit the file's columns."],
  missing_patient: ["rejected", "No patient ID, so the record cannot belong to anyone."],
  unknown_patient: ["rejected", "The patient is not in patients.csv, or was rejected there."],
  invalid_date: ["rejected", "The date is blank, impossible, or not YYYY-MM-DD."],
  future_date: ["rejected", "The date is after the day the pipeline ran."],
  before_birth: ["rejected", "The event happened before the patient was born."],
  missing_code: ["rejected", "No code, so we cannot tell what was recorded."],
  missing_value: ["rejected", "A lab result with no value."],
  not_a_number: ["rejected", "A numeric lab result whose value is not a number."],
  unknown_unit: ["rejected", "The unit differs from the standard one and no conversion is known."],
  implausible_value: ["rejected", "The value is not possible for a living person."],
  conflicting_patient: ["rejected", "The same patient ID appears again with different details."],
  exact_duplicate: ["removed", "Every field matches an earlier row. The first copy is kept."],
  timestamp_to_date: ["changed", "Timestamp cut to its calendar date, exactly as written (no time zone shift)."],
  generic_drug_name: ["changed", "Drug text replaced by its generic ingredients."],
  unit_spelling: ["changed", "Same unit written differently, such as [iU]/L and U/L."],
  unit_converted: ["changed", "Value converted to the standard unit."],
  unit_label_corrected: ["changed", "The unit label was wrong but the value was right, so only the label changed."],
  long_text_withheld: ["changed", "Long free text (such as an ECG trace) is unique to one person, so the text is dropped."],
  age_grouped: ["changed", "Ages over 90 are stored as 90, because few people are that old."],
  identifier_in_text: ["changed", "The patient's own name, address or ID number was written inside a description, so it was cut out."],
  stop_before_start: ["changed", "The end date is before the start date, so the end date is blanked."],
  invalid_stop_date: ["changed", "The end date is unreadable, so it is blanked."],
  death_before_birth: ["changed", "The death date is unreadable or before birth, so it is blanked."],
  open_ended: ["kept and flagged", "A blank end date means the condition or drug is ongoing."],
  blank_encounter: ["kept and flagged", "No visit ID. The record still has a patient and a date."],
  after_death: ["kept and flagged", "Dated after death. Mostly death certificates, so the row is kept."],
  unresolved_drug_name: ["kept and flagged", "The generic name could not be worked out. Needs a person to check."],
  shared_ssn: ["kept and flagged", "Two different patients share an SSN. We join on patient ID only."],
} as const satisfies Record<string, readonly [Action, string]>;

export type RuleName = keyof typeof RULES;
