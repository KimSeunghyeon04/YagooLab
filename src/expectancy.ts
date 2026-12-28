import {
  after,
  isWalkoff,
  check,
  during,
  type Play,
  type Game,
} from "./facts.ts";
import { continues } from "./sequence.ts";
import {
  occupiedBases,
  reIndex,
  recordRuns,
  mean,
  runValue,
  conserved,
  type Table,
} from "./engine/re24.ts";
export { emptyTable, mean, type Table, type Cell } from "./engine/re24.ts";
export function state(outs: number, bases: readonly (string | null)[]) {
  return reIndex(outs, occupiedBases(bases));
}
export function halves(g: Game) {
  const groups: Play[][] = [];
  for (const p of g.plays) {
    const group = groups.at(-1);
    if (!group || group[0]?.inning !== p.inning || group[0]?.side !== p.side)
      groups.push([p]);
    else group.push(p);
  }
  return groups;
}
export function observe(
  g: Game,
  table: Table,
  visit?: (key: number, p: Play) => void,
) {
  for (const half of halves(g)) {
    const head = half[0],
      last = half.at(-1);
    if (
      !head ||
      !last ||
      head.inning > 8 ||
      head.pre !== 0 ||
      during(head).some(Boolean) ||
      last.post !== 3
    )
      continue;
    const score = head.side ? last.home : last.away;
    let prev: Play | undefined;
    for (const p of half) {
      // A runner-only play can precede the PA result or end the inning mid-count.
      if (!continues(prev)) {
        const key = state(p.pre, during(p));
        visit?.(key, p);
        recordRuns(table, key, score + last.runs - (p.side ? p.home : p.away));
      }
      prev = p;
    }
  }
}
export function playValue(p: Play, table: Table) {
  const before = mean(table, state(p.pre, during(p)));
  const end =
    p.post === 3
      ? 0
      : isWalkoff(p)
        ? null
        : mean(table, state(p.post, after(p)));
  return {
    before,
    end,
    value: runValue(p.runs, before, end),
  };
}
export function verifyValues(groups: Play[][], table: Table) {
  let checked = 0,
    skipped = 0;
  for (const half of groups) {
    const first = half[0],
      last = half.at(-1);
    if (!first || last?.post !== 3) {
      skipped++;
      continue;
    }
    const initial = mean(table, state(first.pre, during(first)));
    const values = half.map((p) => playValue(p, table).value);
    if (initial === null || values.some((v) => v === null)) {
      skipped++;
      continue;
    }
    const sum = values.reduce<number>((s, v) => s + (v ?? 0), 0);
    check(
      conserved(
        half.reduce((s, p) => s + p.runs, 0),
        initial,
        sum,
      ),
      "반이닝 가치 합 불일치",
    );
    checked++;
  }
  return { checked, skipped };
}
