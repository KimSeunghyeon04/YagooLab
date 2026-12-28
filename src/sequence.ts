import { z } from "zod";
import type { Game, Play } from "./facts.ts";
export const Observation = z.strictObject({
  pn: z.int().positive(),
  day: z.string().regex(/^2024\d{4}$/),
  site: z.string().min(1),
  sequence: z.string().max(256),
  left1: z.string().nullable(),
  left2: z.string().nullable(),
  left3: z.string().nullable(),
  nump: z.int().nonnegative().nullable(),
  responsible: z.string().nullable(),
});
export const Slot = z.strictObject({
  player: z.string(),
  team: z.string(),
  slot: z.int().positive(),
  order: z.int().positive(),
  runner: z.int().min(0).max(1),
  row: z.int().positive(),
});
export const Schedule = z.strictObject({
  resume: z
    .string()
    .regex(/^2024\d{4}$/)
    .nullable(),
  automatic: z.literal(2),
});
export type Observation = z.infer<typeof Observation>;
export function segment(current: Observation, previous?: Observation) {
  const prefix = previous ? previous.sequence + "." : "";
  if (!current.sequence.startsWith(prefix)) return null;
  const source = current.sequence.slice(prefix.length);
  // A/V are automatic calls. N, pickoffs, separators and runner markers are not delivered pitches.
  if (/[^BCFHIKLMOPQRSTXYAVN123+*.>]/.test(source)) return null;
  const actual = source.replace(/[AVN123+*.>]/g, "");
  if (current.nump === null || actual.length !== current.nump) return null;
  return actual;
}
export function continues(prev?: Play) {
  return !!prev && !prev.pa && prev.post < 3;
}
export function sequences(g: Game) {
  const data = g.extra;
  if (!data) return [];
  return data.observations.map((o, i) => {
    const prev = g.plays[i - 1],
      p = g.plays[i];
    if (!p) throw Error("관측 연결 오류");
    const linked = continues(prev);
    const actual = segment(o, linked ? data.observations[i - 1] : undefined);
    const marker = p.code === "NP" && !o.sequence && o.nump === null;
    const interrupted = !!prev && o.day !== data.observations[i - 1]?.day;
    return {
      actual,
      marker,
      linked,
      interrupted,
      change:
        linked && (prev?.batter !== p.batter || prev.pitcher !== p.pitcher),
      partial: !p.pa && p.post === 3,
    };
  });
}
