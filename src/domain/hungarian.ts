const INF = Number.POSITIVE_INFINITY;

function lexSmallest(
  cost: number[][],
  u: number[],
  v: number[],
  matched: readonly number[],
): number[] | null {
  const n = matched.length;
  const m = cost[0]?.length ?? 0;
  const tight: boolean[][] = [];
  for (let i = 0; i < n; i++) {
    const row: boolean[] = [];
    for (let j = 0; j < m; j++) {
      const c = cost[i]![j]!;
      row.push(Number.isFinite(c) && c - u[i + 1]! - v[j + 1]! <= 1e-8);
    }
    row[matched[i]!] = Number.isFinite(cost[i]![matched[i]!]!);
    tight.push(row);
  }

  const assignment = new Array<number>(n).fill(-1);
  const taken = new Array<boolean>(m).fill(false);
  const canFinish = (): boolean => {
    const owner = new Array<number>(m).fill(-1);
    const dfs = (i: number, seen: boolean[]): boolean => {
      for (let j = 0; j < m; j++) {
        if (!tight[i]![j] || taken[j] || seen[j]) continue;
        seen[j] = true;
        const prev = owner[j]!;
        if (prev === -1 || dfs(prev, seen)) {
          owner[j] = i;
          return true;
        }
      }
      return false;
    };
    for (let i = 0; i < n; i++) {
      if (assignment[i] !== -1) continue;
      if (!dfs(i, new Array<boolean>(m).fill(false))) return false;
    }
    return true;
  };

  for (let i = 0; i < n; i++) {
    let picked = -1;
    for (let j = 0; j < m; j++) {
      if (!tight[i]![j] || taken[j]) continue;
      taken[j] = true;
      assignment[i] = j;
      if (canFinish()) {
        picked = j;
        break;
      }
      taken[j] = false;
      assignment[i] = -1;
    }
    if (picked < 0) return null;
  }
  return assignment;
}

/** Min-cost one-to-one assignment. `cost[i][j]` is the cost of row i to column j; non-finite cells are forbidden.
 *  Every row is matched to a distinct column. `assignment[i]` is that column, or the result is null when a row would stay at -1.
 *  A shorter row side is the whole match. Extra columns stay unused. Among equal totals, the lexicographically smallest assignment is returned. */
export function minCostAssignment(cost: number[][]): { cost: number; assignment: number[] } | null {
  const n = cost.length;
  if (n === 0) return { cost: 0, assignment: [] };
  const m = cost[0]!.length;
  if (m === 0 || n > m || cost.some((row) => row.length !== m)) return null;

  if (n === 1) {
    let best = -1;
    let bestCost = INF;
    const row = cost[0]!;
    for (let j = 0; j < m; j++) {
      const c = row[j]!;
      if (!Number.isFinite(c)) continue;
      if (c < bestCost || (c === bestCost && best >= 0 && j < best)) {
        best = j;
        bestCost = c;
      }
    }
    return best < 0 ? null : { cost: bestCost, assignment: [best] };
  }

  const a: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(INF));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < m; j++) {
      const c = cost[i]![j]!;
      if (Number.isFinite(c)) a[i + 1]![j + 1] = c;
    }
  }

  const u = new Array<number>(n + 1).fill(0);
  const v = new Array<number>(m + 1).fill(0);
  const p = new Array<number>(m + 1).fill(0);
  const way = new Array<number>(m + 1).fill(0);

  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array<number>(m + 1).fill(INF);
    const used = new Array<boolean>(m + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0]!;
      let delta = INF;
      let j1 = -1;
      for (let j = 1; j <= m; j++) {
        if (used[j]) continue;
        const cur = a[i0]![j]! - u[i0]! - v[j]!;
        if (cur < minv[j]!) {
          minv[j] = cur;
          way[j] = j0;
        }
        if (minv[j]! < delta) {
          delta = minv[j]!;
          j1 = j;
        }
      }
      if (j1 < 0 || !Number.isFinite(delta)) return null;
      for (let j = 0; j <= m; j++) {
        if (used[j]) {
          u[p[j]!]! += delta;
          v[j]! -= delta;
        } else minv[j]! -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0]!;
      p[j0] = p[j1]!;
      j0 = j1;
    } while (j0 !== 0);
  }

  const matched = new Array<number>(n).fill(-1);
  let total = 0;
  for (let j = 1; j <= m; j++) {
    const row = p[j]!;
    if (row === 0) continue;
    const c = a[row]![j]!;
    if (!Number.isFinite(c)) return null;
    matched[row - 1] = j - 1;
    total += c;
  }
  if (matched.some((j) => j < 0)) return null;

  const lex = lexSmallest(cost, u, v, matched);
  if (!lex) return { cost: total, assignment: matched };
  let lexCost = 0;
  for (let i = 0; i < n; i++) {
    const c = cost[i]![lex[i]!]!;
    if (!Number.isFinite(c)) return { cost: total, assignment: matched };
    lexCost += c;
  }
  if (lexCost > total + 1e-6) return { cost: total, assignment: matched };
  return { cost: lexCost, assignment: lex };
}
