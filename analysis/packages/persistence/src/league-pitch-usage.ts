import {
  pitchQuery,
  type PitchPool,
  withPitchSnapshot,
  pitchManifest,
  commonPitchFacts,
  selectedPitchGames,
} from "./pitch-source.js";
import { Value } from "@sinclair/typebox/value";
import {
  LeaguePitchUsageQuerySchema,
  LeaguePitchUsageSchema,
  resolveAnalysisSampleScope,
  canonicalStringify,
  type LeaguePitchUsage,
  type LeaguePitchUsageQuery,
} from "@bw/contracts";
import { analysisGameSelection } from "./analysis-scope.js";

interface UsageCache {
  get(key: string): Promise<LeaguePitchUsage> | undefined;
  load(key: string, read: () => Promise<LeaguePitchUsage>): Promise<LeaguePitchUsage>;
}

export function readLeaguePitchUsage(
  pool: PitchPool,
  input: LeaguePitchUsageQuery,
  cache?: UsageCache,
) {
  const scope = resolveAnalysisSampleScope(Value.Decode(LeaguePitchUsageQuerySchema, input));
  const selection = analysisGameSelection(scope);
  return withPitchSnapshot(pool, async (client, release) => {
    const sourceHash = await pitchManifest(
      client,
      scope.sample === undefined ? scope : { ...scope, sample: "career" },
    );
    const key = canonicalStringify([scope, sourceHash, client.snapshot.hash]);
    const cached = cache?.get(key);
    if (cached !== undefined) {
      await release();
      return cached;
    }
    const read = async () => {
      const { rows } = await pitchQuery(
        client,
        `WITH selected_games AS MATERIALIZED (
 ${scope.sample === undefined || scope.sample === "career" ? selectedPitchGames(scope) : `SELECT r.game_id,r.revision AS fact_revision,r.source_revision AS revision,r.season,r.game_date,r.stadium,r.venue_id,r.game_status,r.dataset_id,r.snapshot_id FROM stat_games r WHERE r.competition=$2 AND r.season IN (SELECT r.season FROM stat_games r WHERE ${selection.where})`}
 ),${commonPitchFacts}
 SELECT pitch_type AS "pitchType",count(*)::integer AS pitches FROM pitch_facts WHERE actual AND pitch_type IS NOT NULL GROUP BY pitch_type ORDER BY count(*) DESC,pitch_type COLLATE "C"`,
        selection.parameters,
      );
      return Value.Decode(LeaguePitchUsageSchema, { scope, sourceHash, types: rows });
    };
    return cache === undefined ? read() : cache.load(key, read);
  });
}
