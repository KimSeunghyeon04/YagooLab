import { type PitchPool, withPitchSnapshot, pitchManifest } from "./pitch-source.js";
import { createHash } from "node:crypto";
import { canonicalStringify, resolveAnalysisScope, type AnalysisScopeQuery } from "@bw/contracts";
import { readPitchRows } from "./pitch-trajectory-input.js";
export class PitchAnglesRepository {
  public constructor(private readonly pool: PitchPool) {}
  public async read(query: AnalysisScopeQuery, pitcherId: string) {
    const scope = resolveAnalysisScope(query, "regular");
    return withPitchSnapshot(this.pool, async (client, release) => {
      const manifest = await pitchManifest(client, scope),
        rows = await readPitchRows(client, scope.season, pitcherId, false, scope, true);
      await release();
      return {
        rows,
        scope,
        pitcherId,
        sourceHash: createHash("sha256")
          .update(
            canonicalStringify({
              policy: "raw-trajectory-middle-plane-v1",
              manifest,
              scope,
              pitcherId,
              // Venue calibration is not an input to raw angles.
              rows: rows.map(({ parkId: _parkId, ...tracking }) => tracking),
            }),
          )
          .digest("hex"),
      };
    });
  }
}
