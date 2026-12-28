import {
  withPitchSnapshot,
  pitchManifest,
  type PitchClient,
  type PitchPool,
  commonPitchFacts,
  commonPitchRows,
  commonAppearances,
  selectedPitchGames,
} from "./pitch-source.js";
import {
  resolveAnalysisScope,
  canonicalStringify,
  PITCH_CALIBRATION_PARAMETERS,
  type AnalysisScope,
  type AnalysisScopeOptions,
  type AnalysisCoverageResponse,
} from "@bw/contracts";
import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { analysisScopeParameters } from "./analysis-scope.js";
import type { PitchAnalysisComputation } from "./pitch-analysis-repository.js";
import { readPitchRows } from "./pitch-trajectory-input.js";
import { checkPitchReferences } from "./model-reference.js";
import { calculatePitchCalibration } from "./pitch-calibration.js";
import type { PitchCalibrationWorkspace } from "./pitch-calibration-workspace.js";
import type { AnalysisCoverageWorkspace } from "./analysis-coverage-workspace.js";
import { seasonBatterHeightKeys } from "./season-batter-height-keys.js";
import {
  coverageHash,
  CoverageGameSchema,
  buildCoverageSeason,
  coverageResponse,
  type CoverageGame,
  type CoverageSeason,
} from "./analysis-coverage-summary.js";

interface Cache {
  get(key: string): Promise<CoverageSeason> | undefined;
  load(key: string, loader: () => Promise<CoverageSeason>): Promise<CoverageSeason>;
}
export interface CoverageInspection {
  sourceKey: string;
  scope: AnalysisScope;
  response: AnalysisCoverageResponse | null;
}
export class AnalysisCoverageRepository {
  public constructor(
    private readonly pool: PitchPool,
    private readonly calibrations?: Pick<PitchCalibrationWorkspace, "getOrCreate">,
    private readonly calibrate: PitchAnalysisComputation["calibration"] = async (
      season,
      hash,
      rows,
      previous,
    ) => calculatePitchCalibration(season, hash, rows, previous),
    private readonly cache?: Cache,
    private readonly summaries?: Pick<AnalysisCoverageWorkspace, "read" | "write">,
  ) {}

  public inspect(season: number, options: AnalysisScopeOptions = {}): Promise<CoverageInspection> {
    return this.load(season, options, false);
  }

  /** Heavy preparation is called by the bounded server job, or explicitly by offline tools. */
  public async read(
    season: number,
    options: AnalysisScopeOptions = {},
    signal?: AbortSignal,
  ): Promise<AnalysisCoverageResponse> {
    const result = await this.load(season, options, true, signal);
    if (result.response === null) throw new Error("Coverage preparation produced no summary");
    return result.response;
  }

  private async load(
    season: number,
    options: AnalysisScopeOptions,
    prepare: boolean,
    signal?: AbortSignal,
  ): Promise<CoverageInspection> {
    signal?.throwIfAborted();
    const scope = resolveAnalysisScope({ season, ...options });
    const referenceScope = { ...scope, dateFrom: null, dateTo: null };
    return withPitchSnapshot(this.pool, async (client, release) => {
      await checkPitchReferences(client, season, season, referenceScope.competition, true);
      const referenceHash = await pitchManifest(client, referenceScope);
      const { coverageKey } = await seasonBatterHeightKeys(
        client,
        this.pool,
        referenceScope,
        referenceHash,
      );
      // Bind persistent summaries and in-flight jobs to the selected publication.
      const sourceKey = coverageHash([client.snapshot.hash, coverageKey]);
      const result = (summary: CoverageSeason | null): CoverageInspection => ({
        sourceKey,
        scope,
        response: summary === null ? null : coverageResponse(summary, scope),
      });
      const cached = await (this.cache?.get(sourceKey) ?? this.summaries?.read(sourceKey));
      signal?.throwIfAborted();
      if (
        cached != null &&
        canonicalStringify(cached.scope) === canonicalStringify(referenceScope) &&
        cached.referenceHash === referenceHash &&
        cached.sourceKey === sourceKey
      ) {
        await release();
        if (this.cache !== undefined) await this.cache.load(sourceKey, async () => cached);
        return result(cached);
      }
      if (!prepare) {
        await release();
        return result(null);
      }
      const games = await readCoverageGames(client, referenceScope);
      signal?.throwIfAborted();
      const rows = await readPitchRows(client, season, null, true, referenceScope);
      await release();
      signal?.throwIfAborted();
      const loader = (previous: Parameters<PitchAnalysisComputation["calibration"]>[3]) =>
        this.calibrate(season, referenceHash, rows, previous, signal);
      const calibration =
        this.calibrations === undefined
          ? await loader(null)
          : await this.calibrations.getOrCreate(
              {
                season,
                sourceHash: referenceHash,
                modelVersion: PITCH_CALIBRATION_PARAMETERS.modelVersion,
              },
              loader,
            );
      signal?.throwIfAborted();
      const summary = await buildCoverageSeason(
        referenceScope,
        sourceKey,
        referenceHash,
        games,
        rows,
        calibration,
        signal,
      );
      await this.summaries?.write(summary, signal);
      signal?.throwIfAborted();
      if (this.cache !== undefined) await this.cache.load(sourceKey, async () => summary);
      return result(summary);
    });
  }
}

async function readCoverageGames(
  client: PitchClient,
  scope: AnalysisScope,
): Promise<CoverageGame[]> {
  // Aggregate pitches and completed appearances separately, including games with no pitches.
  {
    const { rows } = await client.query(
      `WITH selected_games AS MATERIALIZED (${selectedPitchGames(scope)}),
      ${commonPitchFacts},${commonAppearances},${commonPitchRows("p.actual", { zone: true })},
      pitches AS (
        SELECT game_id,count(*)::integer AS actual,count(pitch_type)::integer AS types,
          count(speed_kph)::integer AS speeds,count(in_zone)::integer AS zones
        FROM pitch_rows GROUP BY game_id
      ), appearances AS (
        SELECT game_id,count(*)::integer AS completed FROM pa_facts
        WHERE completed AND counts_as_plate_appearance GROUP BY game_id
      )
      SELECT r.game_id AS "gameId",r.revision,g.document_hash AS "documentHash",
        to_char(r.game_date,'YYYY-MM-DD') AS "gameDate",r.stadium,g.competition,
        coalesce(p.actual,0) AS "actualPitches",coalesce(p.types,0) AS "withPitchType",
        coalesce(p.speeds,0) AS "withSpeed",coalesce(p.zones,0) AS "zoneKnown",
        coalesce(a.completed,0) AS "completedPlateAppearances"
      FROM selected_games r JOIN stat_games g USING(game_id)
      LEFT JOIN pitches p USING(game_id) LEFT JOIN appearances a USING(game_id)
      ORDER BY r.game_id COLLATE "C"`,
      analysisScopeParameters(scope),
    );
    return Value.Decode(Type.Array(CoverageGameSchema), rows);
  }
}
