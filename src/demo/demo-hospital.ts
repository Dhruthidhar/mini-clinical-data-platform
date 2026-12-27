import { hba1cRow, id, patientRow, type MadeUpFiles } from "./made-up-data";

const PATIENTS = 900;

/**
 * A larger made-up hospital, so the whole site can be tried without downloading the real data.
 * It has the same kinds of mess as the real files, and every example on the site works on it.
 */
export function demoHospital(): MadeUpFiles {
  const files: MadeUpFiles = { patients: [], conditions: [], medications: [], observations: [] };
  let seed = 41;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const chance = (percent: number) => random(100) < percent;
  const day = (year: number, plus = 0) => new Date(Date.UTC(year, 0, 1 + random(360) + plus));
  const later = (date: Date, days: number) => new Date(date.getTime() + days * 86_400_000);
  const iso = (date: Date) => date.toISOString().slice(0, 10);
  const time = (date: Date) => `${iso(date)}T09:30:00Z`;

  const diagnose = (n: number, date: Date, code: string, name: string) => files.conditions.push(`${iso(date)},,${id(n)},${id(9000 + n)},${code},${name}`);
  const prescribe = (n: number, date: Date, code: string, name: string) => files.medications.push(`${time(date)},,${id(n)},${id(8000)},${id(9000 + n)},${code},${name},1.00,0.00,1,1.00,,`);
  const measure = (n: number, date: Date, code: string, name: string, value: number, unit: string) => files.observations.push(`${time(date)},${id(n)},,${code},${name},${value},${unit},numeric`);

  for (let n = 1; n <= PATIENTS; n++) {
    const child = n > 160 && n <= 180;
    files.patients.push(patientRow(n, iso(day(child ? 2001 : 1930 + random(55)))));
    measure(n, day(2012), "39156-5", "Body Mass Index", 19 + random(18), "kg/m2");
    measure(n, day(2012), "8480-6", "Systolic Blood Pressure", 105 + random(60), "mm[Hg]");
    measure(n, day(2013), "18262-6", "Low Density Lipoprotein Cholesterol", 70 + random(90), "mg/dL");
    measure(n, day(2013), "10834-0", "Globulin [Mass/volume] in Serum by calculation", 2 + random(15) / 10, "g/L"); // the wrong label from the real files

    // Metformin: 1-180, of whom 145-160 have no diabetes and 161-180 are children.
    if (n <= 180) {
      const start = day(2010);
      prescribe(n, start, "860975", "24 HR Metformin hydrochloride 500 MG Extended Release Oral Tablet");
      if (n <= 144 || child) diagnose(n, day(2009), "44054006", "Diabetes");
      // 1-60 have a high result later. 61-64 reach exactly 5.8, so asking for 5.8 instead of 5.7 is refused.
      const high = n <= 60 || child ? 6 + random(25) / 10 : n <= 64 ? 5.8 : 5 + random(8) / 10;
      files.observations.push(hba1cRow(n, time(later(start, 60 + random(1500))), String(high)));
      files.observations.push(hba1cRow(n, time(start), "7.5")); // the same day does not count
    } else if (chance(12)) diagnose(n, day(2011), "44054006", "Diabetes");

    if (chance(45)) {
      const found = day(2003);
      diagnose(n, found, "59621000", "Hypertension");
      if (chance(70)) prescribe(n, later(found, 30), "314076", "lisinopril 10 MG Oral Tablet");
      if (chance(12)) diagnose(n, later(found, 200 + random(2500)), "230690007", "Stroke");
    }
    if (chance(30)) prescribe(n, day(2011), "312961", "Simvastatin 20 MG Oral Tablet");
    if (chance(9)) diagnose(n, day(2010), "431855005", "Chronic kidney disease stage 1 (disorder)");
    else if (chance(6)) diagnose(n, day(2012), "431856006", "Chronic kidney disease stage 2 (disorder)");

    // Two pairs of common conditions that only a few people share. Attack mode goes after them.
    if (n > 200 && n <= 320) diagnose(n, day(2008), "128613002", "Seizure disorder");
    if (n > 316 && n <= 430) diagnose(n, day(2009), "239872002", "Osteoarthritis of hip");
    if (n > 500 && n <= 630) diagnose(n, day(2007), "16114001", "Fracture of ankle");
    if (n > 625 && n <= 740) diagnose(n, day(2006), "284551006", "Laceration of hand");
  }

  // Some mess for the cleaning rules to find.
  files.observations.push(...files.observations.slice(0, 12)); // repeats
  files.observations.push(hba1cRow(100, "2016-01-01T08:00:00Z", "36", "mmol/mol"), hba1cRow(101, "2016-01-01T08:00:00Z", "71"), hba1cRow(102, "2016-02-30T08:00:00Z", "8.0"), hba1cRow(7777, "2016-01-01T08:00:00Z", "8.0"));
  files.conditions.push(`2014-03-01,,${id(103)},,185349003,Check-up for First103 Last103`);
  files.observations.push(`2014-03-01T08:00:00Z,${id(104)},,29303009,ECG,${"0.01 -0.02 ".repeat(40)},,text`);
  return files;
}
