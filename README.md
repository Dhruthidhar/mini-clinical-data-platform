# Mini Clinical Data Platform

**[Try the live site](https://mini-clinical-data-platform-six.vercel.app)** | **[Watch the 3-minute demo](https://youtu.be/3nUt3hjlxp4)** | [Read the one-page proposal](docs/proposal.pdf)

The live site uses 900 made-up patients, so its answer is 64. On the real files the answer is 66.

Turns four raw patient files into one clean, private store, then answers research questions with counts and never with records. Built for the Dumroo Hackathon 2026, Problem 3.

**Research answer: 66 patients.** A second program that shares no code with the pipeline reads the original files and gets the same number.

![The dashboard, with the research answer of 66 patients](docs/screenshot.png)

## Try it in a minute, without the data

```
npm install
npm run demo
```

This opens the site at http://localhost:3000 with 900 made-up patients. The answer there is 64, and every page works. You need Node.js 22 or newer.

## Run it on the real files

The data is not in this repository, so download it from the link in the problem statement and unzip it.

```
npm install
npm run pipeline -- --data path/to/coherent-clinical-data-csv
npm run dev
```

The second command does everything: load, clean, remove identities, answer the question and check the answer. It takes about 10 to 35 seconds and works on any folder with the same four files. The third opens the demo at http://localhost:3000.

| Command | What it does |
|---|---|
| `npm run bad-inputs` | Feeds bad rows and hostile queries to the real pipeline and shows each response |
| `npm run switch-off` | Switches off one cleaning rule at a time and shows what goes wrong without it |
| `npm run attack` | Tries known privacy attacks on the query system. |
| `npm run measure-guard` | Compares the privacy guard with the basic "refuse under 10" rule on your data. Takes under a minute |
| `npm test` | Runs the automated tests. They use made-up data, so no download is needed |

Options for the pipeline: `--out <folder>` changes where results go (default `out`), and `--no-date-shift` turns date shifting off so you can see that the answer stays the same.

## Tech stack

TypeScript, Next.js, React, Tailwind CSS, DuckDB, Zod and Vitest. The live demo runs on Vercel, with Supabase for its question history.

## How it works

![Pipeline diagram: four CSV files are loaded, checked, cleaned and stripped of identity into a clean store. Questions become a plan, patients are counted, and a privacy guard decides whether the count is released](docs/pipeline.svg)

| Folder | What is in it |
|---|---|
| `src/pipeline` | One file per step: `ingest.ts`, `patients.ts`, `privacy.ts`, `events.ts`. `run.ts` runs them in order |
| `src/query` | Reading English and SQL into a plan, the counting engine and the privacy guard |
| `src/research` | The research question, the independent check and the comparison of both answers |
| `src/attack` | Attack mode, and the separate check that looks for leaks |
| `src/demo` | The made-up hospitals, the bad inputs and the rule switches |
| `src/app`, `src/components`, `src/server` | The API and the demo page |

## Does it work?

| Claim | Test | Result |
|---|---|---|
| The answer is right | A second program, sharing no code, counts from the original files | Both say 66 |
| It works on other patients | The patients split into three separate hospitals | 27 + 21 + 18 = 66 |
| Shifting dates changes nothing | Run with date shifting on and off | 66 both times |
| Few details are kept | Count patients who are unique by birth date, sex, race and ethnicity, then by what is stored now: birth year and sex | 3,374 before, 1 now |
| No identity is left | Search the finished store for every original name, address and ID number | 0 in 246,682 values |
| Combined answers stay private | 150 sessions of 6 overlapping questions, then a separate search for groups under 10 | 86 sessions leak with the basic rule, 0 with the guard |
| The SQL box counts correctly | 219 random questions, with their SQL also run on a normal database | 219 match |
| Bad input is handled | 15 bad inputs | 15 handled |

## Cleaning rules and rows affected

| File | Read | Kept | Rejected | Repeats removed |
|---|---|---|---|---|
| patients.csv | 3,539 | 3,539 | 0 | 0 |
| conditions.csv | 35,874 | 35,874 | 0 | 0 |
| medications.csv | 371,210 | 371,210 | 0 | 0 |
| observations.csv | 1,480,409 | 1,479,160 | 0 | 1,249 |

| Rule | File | Action | Rows |
|---|---|---|---|
| Two different patients share an SSN. We join on patient ID only. | patients | kept and flagged | 14 |
| Every field matches an earlier row. The first copy is kept. | observations | removed | 1,249 |
| Ages over 90 are stored as 90, because few people are that old. | conditions | changed | 1,602 |
| A blank end date means the condition or drug is ongoing. | conditions | kept and flagged | 22,007 |
| Timestamp cut to its calendar date, exactly as written (no time zone shift). | medications | changed | 371,210 |
| Ages over 90 are stored as 90, because few people are that old. | medications | changed | 39,426 |
| Dated after death. Mostly death certificates, so the row is kept. | medications | kept and flagged | 141 |
| A blank end date means the condition or drug is ongoing. | medications | kept and flagged | 11,819 |
| The end date is before the start date, so the end date is blanked. | medications | changed | 70 |
| Timestamp cut to its calendar date, exactly as written (no time zone shift). | observations | changed | 1,479,160 |
| No visit ID. The record still has a patient and a date. | observations | kept and flagged | 69,531 |
| Ages over 90 are stored as 90, because few people are that old. | observations | changed | 205,710 |
| Dated after death. Mostly death certificates, so the row is kept. | observations | kept and flagged | 2,081 |
| Drug text replaced by its generic ingredients. | medications | changed | 371,210 |
| Same unit written differently, such as [iU]/L and U/L. | observations | changed | 30 |
| The unit label was wrong but the value was right, so only the label changed. | observations | changed | 27,413 |
| Long free text (such as an ECG trace) is unique to one person, so the text is dropped. | observations | changed | 2,144 |

These rules found nothing in this data. They are there for other folders, and the tests cover them:

| Rule | Action |
|---|---|
| The line does not fit the file's columns. | rejected |
| No patient ID, so the record cannot belong to anyone. | rejected |
| The patient is not in patients.csv, or was rejected there. | rejected |
| The date is blank, impossible, or not YYYY-MM-DD. | rejected |
| The date is after the day the pipeline ran. | rejected |
| The event happened before the patient was born. | rejected |
| No code, so we cannot tell what was recorded. | rejected |
| A lab result with no value. | rejected |
| A numeric lab result whose value is not a number. | rejected |
| The unit differs from the standard one and no conversion is known. | rejected |
| The value is not possible for a living person. | rejected |
| The same patient ID appears again with different details. | rejected |
| Value converted to the standard unit. | changed |
| The patient's own name, address or ID number was written inside a description, so it was cut out. | changed |
| The end date is unreadable, so it is blanked. | changed |
| The death date is unreadable or before birth, so it is blanked. | changed |
| The generic name could not be worked out. Needs a person to check. | kept and flagged |

## Query API

`POST /api/query` takes a plan. This one asks the research question:

```json
{
  "anchor": { "type": "drug", "value": "metformin" },
  "ageAtAnchor": { "min": 18, "max": null },
  "criteria": [
    { "type": "condition", "value": "44054006", "has": true, "when": "any" },
    { "type": "lab", "value": "4548-4", "op": ">", "threshold": 5.7, "has": true, "when": "after" }
  ]
}
```

The anchor is the event that dates and ages are measured from: the first time a patient had that drug or condition. `after` and `before` mean a different calendar day. Add `"withinDays": 183` next to either one for a time limit. Limits are in days because months differ in length, so after date shifting "6 months" could end on a different day. The reply is a count with the patients left after each filter, or `null` for a step that would reveal a small group (200), a refusal (403) or an explanation of what is wrong with the plan (400). `POST /api/ask` takes `{ "question": "..." }` instead. `POST /api/sql` takes `{ "sql": "..." }`. `GET /api/catalog` lists every diagnosis, drug and lab test you can ask about.

### Asking in English

The fixed rules would rather give no number than a wrong one. Every word must be understood, and words such as "after" must point at a known event. If something is unclear, the reply says which words and suggests the closest questions the data can answer.

### Asking in SQL

The SQL page accepts normal SQL that counts patients:

```sql
SELECT COUNT(DISTINCT p.patient_key)
FROM patients p
JOIN conditions c ON c.patient_key = p.patient_key
WHERE p.sex = 'F' AND c.description = 'Hypertension'
```

**The SQL is never run on the data.** DuckDB's parser describes it as a tree, in an empty database with no access to files. An allow-list turns that tree into the same plan as above, and the plan goes through the same privacy guard. Anything the reader does not understand is refused with a reason, because skipping it could give a wrong number. JOIN, `EXISTS`, `IN`, `BETWEEN` and a `WITH` query for a first date are supported. `OR`, `GROUP BY`, `LIKE` and calendar dates are not.

Every plain-English answer also shows its SQL. The tests run that SQL on a real database and check that the counts match.

## Files the pipeline writes

| File | Who it is for |
|---|---|
| `out/clinical.duckdb` | The clean store. No original identifiers, but keep it private: a full medical history can still be unique |
| `out/report.json` | Rows touched by each rule, and the leak check |
| `out/rejected_rows.csv` | Data owner only. Row numbers point back to the original files |
| `out/released_queries.jsonl` | Past answered queries, so a restart does not reset the privacy checks. Delete it to start over |
| `.secrets/pseudonym.key` | The secret behind the made-up IDs. Keep it to get the same IDs next time, and never share it |

All of these are ignored by Git. The design, its limits and the AI log are in [docs/proposal.pdf](docs/proposal.pdf).

## The live site

On Vercel the app always builds the made-up hospital, so real data can never be served there. Its servers come and go, so [Supabase](https://supabase.com) can keep the shared question history that the privacy guard needs. It stores filters only, never patients or counts.

This is optional, and the site works without it. To set it up, run `supabase/schema.sql` in the Supabase SQL editor, then add `SUPABASE_URL` and `SUPABASE_SECRET_KEY` as environment variables in Vercel. The table has row level security with no policies, so only the server can use it.

## Where the test cases come from

| Tests | Source |
|---|---|
| `tests/guard.test.ts` | Tracker attacks: [Denning, Denning and Schwartz](https://faculty.nps.edu/dedennin/publications/TrackerThreat.pdf) |
| `tests/injection.test.ts` | [OWASP prompt injection cheat sheet](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html) |
| `tests/edge-cases.test.ts` | [OHDSI data quality checks](https://ohdsi.github.io/DataQualityDashboard/articles/CheckTypeDescriptions), [csv-spectrum](https://www.npmjs.com/package/csv-spectrum), [OWASP on CSV injection](https://owasp.org/www-community/attacks/CSV_Injection) |

Data: [Coherent Data Set](https://registry.opendata.aws/synthea-coherent-data/), MITRE, CC BY 4.0. All patients are synthetic.
