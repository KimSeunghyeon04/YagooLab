export function assertSeason(season: number): void {
  if (!Number.isInteger(season) || season < 1000 || season > 9999) {
    throw new Error("허용되지 않은 season입니다.");
  }
}
