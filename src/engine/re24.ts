export type Cell = { count: number; runs: number };
export type Table = Cell[];
export const BASE_STATES = 8;
export const RE_STATES = 3 * BASE_STATES;
export function occupiedBases<T extends string | object>(bases: readonly (T | null)[]) {
  if (bases.length !== 3) throw new RangeError("Invalid base count");
  return bases.reduce((mask, id, i) => mask + (id === null ? 0 : 2 ** i), 0);
}
export function reIndex(outs: number, bases: number) {
  if (
    !Number.isInteger(outs) ||
    outs < 0 ||
    outs > 2 ||
    !Number.isInteger(bases) ||
    bases < 0 ||
    bases >= BASE_STATES
  )
    throw new RangeError("Invalid RE state");
  return outs * BASE_STATES + bases;
}
export function reState(index: number) {
  if (!Number.isInteger(index) || index < 0 || index >= RE_STATES)
    throw new RangeError("Invalid RE index");
  return { outs: Math.floor(index / BASE_STATES), bases: index % BASE_STATES };
}
export function emptyTable(): Table {
  return Array.from({ length: RE_STATES }, () => ({ count: 0, runs: 0 }));
}
export function recordRuns(table: Table, key: number, remainingRuns: number) {
  const cell = table[key];
  if (!cell) throw new RangeError("Invalid RE state");
  if (!Number.isSafeInteger(remainingRuns) || remainingRuns < 0)
    throw new RangeError("Invalid remaining runs");
  cell.count++;
  cell.runs += remainingRuns;
}
export function mean(table: readonly Cell[], key: number) {
  const cell = table[key];
  return cell?.count ? cell.runs / cell.count : null;
}
export function runValue(runs: number, before: number | null, after: number | null) {
  return before === null || after === null ? null : runs + after - before;
}
export function conserved(runs: number, start: number | null, sum: number | null) {
  return start === null || sum === null ? null : Math.abs(sum - (runs - start)) < 1e-8;
}
