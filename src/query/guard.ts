/**
 * The privacy guard decides whether a count may be released. Researchers never see
 * this data: it works on sets of made-up patient IDs inside the server.
 *
 * Check 1, small counts:   refuse any count under 10.
 * Check 2, small gaps:     refuse if one group sits inside an earlier one (or the reverse) and
 *                          only 1 to 9 people separate them. Subtracting would reveal them.
 * Check 3, combined sums:  refuse if ANY adding and subtracting of the released answers, however
 *                          many it takes, gives the size of a group of 1 to 9 people.
 *
 * Check 3 also covers check 2. We keep check 2 because it is quick and gives a clearer message.
 */
export const MINIMUM_COUNT = 10;

export type Cohort = ReadonlySet<string>;

export type RefusalReason = "small_count" | "small_gap" | "combination";

export const REFUSALS: Record<RefusalReason, string> = {
  small_count: `Fewer than ${MINIMUM_COUNT} patients match, or none do. We do not say which.`,
  small_gap: `Compared with an earlier answer, this would reveal a group of fewer than ${MINIMUM_COUNT} patients.`,
  combination: `Combined with several earlier answers, this would reveal a group of fewer than ${MINIMUM_COUNT} patients.`,
};

const isSmall = (n: number) => n > 0 && n < MINIMUM_COUNT;

function countOutside(a: Cohort, b: Cohort): number {
  let n = 0;
  for (const id of a) if (!b.has(id)) n++;
  return n;
}

const sameCohort = (a: Cohort, b: Cohort) => a.size === b.size && countOutside(a, b) === 0;

/** True if one group contains the other and only a few people are left over. */
function smallGap(a: Cohort, b: Cohort): boolean {
  const [larger, smaller] = a.size >= b.size ? [a, b] : [b, a];
  return isSmall(larger.size - smaller.size) && countOutside(smaller, larger) === 0;
}

export class PrivacyGuard {
  /** Every group whose size is public. The total number of patients is public from the start. */
  private readonly released: Cohort[];

  constructor(private readonly everyone: Cohort) {
    this.released = [everyone];
  }

  get cohorts(): Cohort[] {
    return [...this.released];
  }

  /**
   * Checks groups that would be released together, and remembers them if all are safe.
   * Nothing is remembered on refusal, because nothing was revealed.
   */
  review(cohorts: Cohort[]): RefusalReason | null {
    if (cohorts.some((c) => c.size < MINIMUM_COUNT)) return "small_count";

    const accepted = [...this.released];
    for (const cohort of cohorts) {
      if (accepted.some((earlier) => sameCohort(earlier, cohort))) continue;
      if (accepted.some((earlier) => smallGap(cohort, earlier))) return "small_gap";
      accepted.push(cohort);
    }
    if (accepted.length === this.released.length) return null; // nothing new to learn
    if (revealsSmallGroup(this.everyone, accepted)) return "combination";

    this.released.splice(0, this.released.length, ...accepted);
    return null;
  }
}

/** A prime small enough that products of two remainders stay exact in a JavaScript number. */
const PRIME = 67_108_859;

function inverse(value: number): number {
  let [a, b, x, y] = [value, PRIME, 1, 0];
  while (b) {
    const q = Math.floor(a / b);
    [a, b, x, y] = [b, a - q * b, y, x - q * y];
  }
  return ((x % PRIME) + PRIME) % PRIME;
}

/** If there are more combinations than this to test, we refuse rather than guess. */
const MAX_COMBINATIONS = 20_000;

interface Cell {
  size: number;
  inGroup: boolean[];
}

/** Splits patients into cells: people who are in exactly the same released groups. */
function splitIntoCells(everyone: Cohort, cohorts: Cohort[]): Cell[] {
  const cells = new Map<string, Cell>();
  for (const id of everyone) {
    const inGroup = cohorts.map((c) => c.has(id));
    const key = inGroup.map(Number).join("");
    const cell = cells.get(key);
    if (cell) cell.size++;
    else cells.set(key, { size: 1, inGroup });
  }
  return [...cells.values()];
}

/** Simplifies the equations in place (Gaussian elimination). Returns the pivot column of each row. */
function eliminate(matrix: number[][], columns: number): number[] {
  const pivots: number[] = [];
  for (let col = 0; col < columns && pivots.length < matrix.length; col++) {
    const row = pivots.length;
    const found = matrix.findIndex((r, i) => i >= row && r[col] !== 0);
    if (found < 0) continue;
    [matrix[row], matrix[found]] = [matrix[found], matrix[row]];
    const scale = inverse(matrix[row][col]);
    matrix[row] = matrix[row].map((v) => (v * scale) % PRIME);
    for (let i = 0; i < matrix.length; i++) {
      const factor = matrix[i][col];
      if (i === row || factor === 0) continue;
      matrix[i] = matrix[i].map((v, j) => (v - ((factor * matrix[row][j]) % PRIME) + PRIME) % PRIME);
    }
    pivots.push(col);
  }
  return pivots;
}

/**
 * Each released count is an equation: the total of the cells it covers. An attacker can add
 * and subtract those equations freely, so we do the same and look for a small group.
 *
 * A group of 1 to 9 people can only be made of cells of 1 to 9 people. So we first cancel
 * out every large cell. The equations left over mention small cells only, and any small group
 * an attacker could work out must be a sum of those. We then test those sums.
 */
export function revealsSmallGroup(everyone: Cohort, cohorts: Cohort[]): boolean {
  const cells = splitIntoCells(everyone, cohorts).sort((a, b) => b.size - a.size);
  const firstSmall = cells.findIndex((c) => isSmall(c.size));
  if (firstSmall < 0) return false;

  const matrix = cohorts.map((_, group) => cells.map((cell) => Number(cell.inGroup[group])));
  const pivots = eliminate(matrix, cells.length);
  const leftOver = pivots
    .map((col, row) => ({ pivotSize: cells[col].size, equation: matrix[row], small: col >= firstSmall }))
    .filter((r) => r.small);

  // After elimination each pivot cell appears in one equation only. A real group contains a
  // cell fully or not at all, so each equation is either added once or left out.
  let tested = 0;
  const search = (sum: number[], pivotTotal: number, available: number[]): boolean => {
    if (++tested > MAX_COMBINATIONS) return true;
    const helps = (i: number, cell: number) => leftOver[i].equation[cell] !== 0 && isSmall(pivotTotal + leftOver[i].pivotSize);

    // A cell with a total other than 0 or 1 is not a real group yet. Some other equation must
    // fix it, so we only try those that touch it. This skips nearly all useless combinations.
    let candidates: number[] | null = null;
    for (let cell = 0; cell < sum.length; cell++) {
      if (sum[cell] === 0 || sum[cell] === 1) continue;
      const fixes = available.filter((i) => helps(i, cell));
      if (fixes.length === 0) return false;
      if (!candidates || fixes.length < candidates.length) candidates = fixes;
    }
    if (!candidates) {
      if (isSmall(sum.reduce((n, v, cell) => n + v * cells[cell].size, 0))) return true;
      // A real group, but a large one. Equations that touch it might still cut it down.
      const inside = sum.flatMap((v, cell) => (v ? [cell] : []));
      candidates = available.filter((i) => inside.some((cell) => helps(i, cell)));
    }

    let rest = available;
    for (const i of candidates) {
      rest = rest.filter((other) => other !== i); // never try the same combination twice
      if (search(sum.map((v, cell) => (v + leftOver[i].equation[cell]) % PRIME), pivotTotal + leftOver[i].pivotSize, rest)) return true;
    }
    return false;
  };
  return leftOver.some((start, i) => search(start.equation, start.pivotSize, leftOver.map((_, j) => j).slice(i + 1)));
}
