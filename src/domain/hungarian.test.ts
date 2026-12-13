import { describe, expect, it } from "vitest";
import { minCostAssignment } from "./hungarian";
import { mulberry32 } from "./random";

function lexLess(a: readonly number[], b: readonly number[]): boolean {
  for (let i = 0; i < a.length; i++) {
    if (a[i]! < b[i]!) return true;
    if (a[i]! > b[i]!) return false;
  }
  return false;
}

function brute(cost: number[][]): { cost: number; assignment: number[] } | null {
  const n = cost.length;
  if (n === 0) return { cost: 0, assignment: [] };
  const m = cost[0]!.length;
  if (m === 0 || n > m || cost.some((row) => row.length !== m)) return null;
  const used = new Array<boolean>(m).fill(false);
  const cur = new Array<number>(n).fill(-1);
  let best: { cost: number; assignment: number[] } | null = null;
  const search = (i: number, sum: number): boolean => {
    if (i === n) {
      const assignment = cur.slice();
      if (!best || sum < best.cost || (sum === best.cost && lexLess(assignment, best.assignment))) {
        best = { cost: sum, assignment };
      }
      return true;
    }
    let any = false;
    for (let j = 0; j < m; j++) {
      const c = cost[i]![j]!;
      if (used[j] || !Number.isFinite(c)) continue;
      used[j] = true;
      cur[i] = j;
      any = search(i + 1, sum + c) || any;
      used[j] = false;
    }
    return any;
  };
  return search(0, 0) ? best : null;
}

function expectSame(cost: number[][]) {
  const fast = minCostAssignment(cost);
  const slow = brute(cost);
  expect(fast).toEqual(slow);
}

describe("min-cost assignment", () => {
  it("matches every arrangement on random cases up to 7 by 7", () => {
    const rand = mulberry32(10);
    let compared = 0;
    for (let n = 0; n <= 7; n++) {
      for (let m = 0; m <= 7; m++) {
        for (let sample = 0; sample < 4; sample++) {
          const cost = Array.from({ length: n }, () =>
            Array.from({ length: m }, () => (rand() < 0.22 ? Number.POSITIVE_INFINITY : Math.floor(rand() * 21) - 5)),
          );
          expectSame(cost);
          compared++;
        }
      }
    }
    expect(compared).toBe(8 * 8 * 4);
  });

  it("breaks equal totals by the lowest column indexes", () => {
    expectSame([
      [5, 5],
      [5, 5],
    ]);
    expect(minCostAssignment([
      [5, 5, 5],
      [5, 5, 5],
    ])).toEqual({ cost: 10, assignment: [0, 1] });
  });

  it("returns null when a row cannot be matched", () => {
    expect(minCostAssignment([[1, 2], [3, 4], [5, 6]])).toBeNull();
    expect(minCostAssignment([[Infinity, Infinity], [1, 2]])).toBeNull();
    expect(minCostAssignment([[1], []])).toBeNull();
  });

  it("uses an extra column and leaves no row at -1", () => {
    const result = minCostAssignment([
      [4, 1, 9],
      [3, 2, 8],
    ]);
    expect(result).toEqual({ cost: 4, assignment: [1, 0] });
    expect(result!.assignment.every((j) => j >= 0)).toBe(true);
  });
});
