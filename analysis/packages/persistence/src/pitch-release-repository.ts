import { type PitchPool, withPitchSnapshot, pitchManifest } from "./pitch-source.js";
import { resolveAnalysisScope, type PitchReleaseQuery } from "@bw/contracts";
import { readSeasonPitchReleaseRows } from "./pitch-trajectory-input.js";

export class PitchReleaseRepository {
  public constructor(private readonly pool: PitchPool) {}

  public async read(query: PitchReleaseQuery, pitcherId: string) {
    const scope = resolveAnalysisScope(query);
    return withPitchSnapshot(this.pool, async (client) => {
      const sourceHash = await pitchManifest(client, scope);
      const rows = await readSeasonPitchReleaseRows(client, scope, pitcherId);
      return { rows, scope, pitcherId, sourceHash };
    });
  }
}
