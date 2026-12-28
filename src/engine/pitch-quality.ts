type Response = { pitchType: string | null; swing: boolean; whiff: boolean; calledStrike: boolean };
// Predictions for whiffs are conditional on swinging; called strikes are conditional on taking.
export function qualityByType<T extends { row: Response }>(
  rows: readonly { pitchType: string | null }[],
  evaluated: readonly T[],
  predictors: {
    swing: ((sample: T, i: number) => number) | null;
    whiff: ((sample: T, i: number) => number) | null;
    calledStrike: ((sample: T, i: number) => number) | null;
  },
) {
  const groupMap = new Map<
    string | null,
    {
      pitches: number;
      swing: { n: number; y: number; p: number };
      whiff: { n: number; y: number; p: number };
      calledStrike: { n: number; y: number; p: number };
      whiffPerPitch: { n: number; y: number; p: number };
    }
  >();
  for (const row of rows) {
    const g = groupMap.get(row.pitchType) ?? {
      pitches: 0,
      swing: { n: 0, y: 0, p: 0 },
      whiff: { n: 0, y: 0, p: 0 },
      calledStrike: { n: 0, y: 0, p: 0 },
      whiffPerPitch: { n: 0, y: 0, p: 0 },
    };
    g.pitches++;
    groupMap.set(row.pitchType, g);
  }
  for (let i = 0; i < evaluated.length; i++) {
    const s = evaluated[i];
    if (s === undefined) continue;
    const g = groupMap.get(s.row.pitchType);
    if (g === undefined) throw new Error("Evaluated pitch type is outside the sample");
    const ps = predictors.swing?.(s, i) ?? 0,
      pw = predictors.whiff?.(s, i) ?? 0,
      pc = predictors.calledStrike?.(s, i) ?? 0;
    g.swing.n++;
    g.swing.y += Number(s.row.swing);
    g.swing.p += ps;
    g.whiffPerPitch.n++;
    g.whiffPerPitch.y += Number(s.row.whiff);
    g.whiffPerPitch.p += ps * pw;
    if (s.row.swing) {
      g.whiff.n++;
      g.whiff.y += Number(s.row.whiff);
      g.whiff.p += pw;
    } else {
      g.calledStrike.n++;
      g.calledStrike.y += Number(s.row.calledStrike);
      g.calledStrike.p += pc;
    }
  }
  const rate = (s: { n: number; y: number; p: number }, adopted: boolean) => ({
    samples: s.n,
    observed: s.n === 0 ? null : s.y / s.n,
    expected: s.n === 0 || !adopted ? null : s.p / s.n,
    difference: s.n === 0 || !adopted ? null : (s.y - s.p) / s.n,
  });
  return [...groupMap]
    .sort(([a], [b]) => ((a ?? "") < (b ?? "") ? -1 : (a ?? "") > (b ?? "") ? 1 : 0))
    .map(([pitchType, g]) => ({
      pitchType,
      pitches: g.pitches,
      swing: rate(g.swing, Boolean(predictors.swing)),
      whiff: rate(g.whiff, Boolean(predictors.whiff)),
      calledStrike: rate(g.calledStrike, Boolean(predictors.calledStrike)),
      whiffPerPitch: rate(g.whiffPerPitch, Boolean(predictors.swing && predictors.whiff)),
    }));
}
