import { reIndex, reState, RE_STATES } from "./re24.js";

export type CountRunCellState = { outs: number; bases: number; balls: number; strikes: number };

const STRIKE_STATES = 3;
const COUNTS_PER_BASE_OUT = 4 * STRIKE_STATES;

export const COUNT_RUN_CELL_COUNT = RE_STATES * COUNTS_PER_BASE_OUT;
export function countRunCellIndex({ outs, bases, balls, strikes }: CountRunCellState): number {
  return reIndex(outs, bases) * COUNTS_PER_BASE_OUT + balls * STRIKE_STATES + strikes;
}

export function countRunCellAt(index: number): CountRunCellState & { re24Index: number } {
  // Each RE24 state occupies one contiguous block of ball-strike counts.
  const re24Index = Math.floor(index / COUNTS_PER_BASE_OUT);
  return {
    re24Index,
    ...reState(re24Index),
    balls: Math.floor((index % COUNTS_PER_BASE_OUT) / STRIKE_STATES),
    strikes: index % STRIKE_STATES,
  };
}
