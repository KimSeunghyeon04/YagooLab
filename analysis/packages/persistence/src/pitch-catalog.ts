import {
  type PitchPool,
  type PitchClient,
  withPitchReadSnapshot,
  commonCatalogSql,
} from "./pitch-source.js";
import { canonicalStringify, type AnalysisScope } from "@bw/contracts";
import { analysisGameSelection } from "./analysis-scope.js";

// Switch-hitter detection also uses games outside the selected competition.
async function battingProfileHash(client: PitchClient, season: number) {
  return client.snapshot.hash;
}

export class PitchCatalogRows {
  private readonly seasons = new Map<number, { key: string; rows: Record<string, unknown>[] }>();
  constructor(private readonly role: "batter" | "pitcher") {}

  async read(pool: PitchPool, scope: AnalysisScope) {
    const selection = analysisGameSelection(scope);
    const scoped =
      scope.competition !== "regular" ||
      scope.dateFrom !== null ||
      scope.dateTo !== null ||
      scope.sample !== undefined;

    return withPitchReadSnapshot(pool, async (snapshot) => {
      const read = async () =>
        (await snapshot.client.query(commonCatalogSql(scope, this.role), selection.parameters))
          .rows;
      if (scoped) return read();
      const key = canonicalStringify([
        await snapshot.sourceHash(scope),
        this.role === "batter" ? await battingProfileHash(snapshot.client, scope.season) : null,
      ]);
      const cached = this.seasons.get(scope.season);
      if (cached?.key === key) return structuredClone(cached.rows);
      const rows = await read();
      this.seasons.set(scope.season, { key, rows: structuredClone(rows) });
      if (this.seasons.size > 4) {
        const oldest = this.seasons.keys().next().value;
        if (oldest !== undefined) this.seasons.delete(oldest);
      }
      return rows;
    });
  }
}
