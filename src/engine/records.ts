export type Affiliation = { identity: string; teamId: string };
export function statisticsIdentityKey({ identity, teamId }: Affiliation) {
  return JSON.stringify([identity.normalize("NFC"), teamId.normalize("NFC")]);
}
export function groupRecords<T, K>(rows: readonly T[], key: (row: T) => K) {
  const groups = new Map<K, T[]>();
  for (const row of rows) {
    const id = key(row);
    const group = groups.get(id);
    if (group) group.push(row);
    else groups.set(id, [row]);
  }
  return groups;
}
type Page = { page: number; limit: number };
function rank<T extends Affiliation>(
  input: readonly T[],
  { page, limit }: Page,
  eligible: (row: T) => boolean,
  metric: (row: T) => number | null,
  ascending: boolean,
) {
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(limit) || limit < 1)
    throw new RangeError("Invalid page");
  const rows = input
    .filter(eligible)
    .map((row) => ({ row, value: metric(row), key: statisticsIdentityKey(row) }));
  rows.sort((a, b) => {
    if (a.value === b.value) return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    if (a.value === null) return 1;
    if (b.value === null) return -1;
    return ascending ? a.value - b.value : b.value - a.value;
  });
  return {
    rows: rows.slice((page - 1) * limit, page * limit).map((item) => item.row),
    total: rows.length,
  };
}
type BattingSort = "ops" | "avg" | "plateAppearances" | "homeRuns" | "relativeBattingValue";
type Workload = "battersFaced" | "outsRecorded";
type PitchingSort = "era" | "fip" | "relativePitchingValue" | "kMinusBbRate" | Workload;
export function rankBatting<
  S extends BattingSort,
  T extends Affiliation & { plateAppearances: number } & Record<S, number | null>,
>(rows: readonly T[], query: Page & { minPA: number; sort: S }) {
  return rank(
    rows,
    query,
    (r) => r.plateAppearances >= query.minPA,
    (r) => r[query.sort],
    false,
  );
}
export function rankPitching<
  S extends PitchingSort,
  T extends Affiliation & { battersFaced: number } & Record<S, number | null>,
>(rows: readonly T[], query: Page & { minBF: number; sort: S }) {
  return rank(
    rows,
    query,
    (r) => r.battersFaced >= query.minBF,
    (r) => r[query.sort],
    query.sort === "era" || query.sort === "fip",
  );
}
