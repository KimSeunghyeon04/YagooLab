import { activeLeague } from "../league";
import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { PlayerPeriodComparison } from "../analysis/player-period-comparison";
import { Value } from "@sinclair/typebox/value";
import {
  PlayerSeasonStatisticsQuerySchema,
  type DisciplineCatalog,
  type PitchAnalysisCatalog,
} from "@bw/contracts";
import { Link } from "react-router-dom";
import { AnalysisEmptyState } from "../analysis/analysis-empty-state";
import { PlayerReportPeriod } from "../analysis/player-report-period";
import { analysisScopeSearch } from "../analysis/analysis-scope";
import {
  analysisCatalogPlayers,
  selectedPlayerRole,
  playerRoleForRecord,
  playerRecordId,
  playerAnalysisHref,
  playerReportTabPath,
  playerReportTabs,
} from "../analysis/player-analysis-navigation";
import { findDirectoryPlayer, usePlayerDirectory } from "../analysis/player-directory";
import { PlayerSeasonRecords } from "../analysis/player-season-records";
import { PlayerLeagueComparison } from "../analysis/player-league-comparison";
import { useAnalysisScope } from "../analysis/use-analysis-scope";
import {
  batterCatalogQueryOptions,
  pitcherCatalogQueryOptions,
} from "../api/analysis-catalog-query-options";
import { seasonRecordOptions } from "../api/player-report-queries";
import { preparePlayerReport } from "../analysis/prepare-player-report";
import "../styles/analysis-workspace.css";

export function PlayerBasicStatisticsPage() {
  const { params, season, scope: selectedScope, sample, change } = useAnalysisScope();
  // Basic records only support dates within a single season. Keep multi-season
  // dates in navigation, without sending them to the annual or league endpoints.
  const careerDates =
    sample === "career" &&
    (selectedScope.options.dateFrom !== undefined || selectedScope.options.dateTo !== undefined);
  const scope = careerDates
    ? { ...selectedScope, options: { competition: selectedScope.options.competition ?? "regular" } }
    : selectedScope;
  const role = selectedPlayerRole(params);
  const identity = params.get("player");
  const directory = usePlayerDirectory();
  const catalog = useQuery<
    PitchAnalysisCatalog | DisciplineCatalog,
    Error,
    ReturnType<typeof analysisCatalogPlayers>
  >({
    ...(role === "pitcher"
      ? pitcherCatalogQueryOptions(season, scope.options)
      : batterCatalogQueryOptions(season, scope.options)),
    enabled: !activeLeague.recordsOnly && identity === null && scope.error === null,
    select: analysisCatalogPlayers,
  });
  const sourceId = params.get(role) ?? catalog.data?.[0]?.id ?? null;
  const player = findDirectoryPlayer(directory.data, identity, sourceId);
  const playerKey = identity ?? player?.identity ?? sourceId;
  const record = player?.seasons.find((entry) => entry.season === season);
  const legacy = identity === null && player === undefined;
  const loading =
    identity === null &&
    (sourceId === null ? !activeLeague.recordsOnly && catalog.isPending : directory.isPending);
  const selectionError = identity === null && sourceId === null ? catalog.error : null;
  const dateFiltered = scope.options.dateFrom !== undefined || scope.options.dateTo !== undefined;
  const query = {
    player: playerKey ?? "",
    ...scope.options,
    ...(dateFiltered ? { season } : {}),
    ...(legacy ? { sourceRole: role } : {}),
  };
  const valid = Value.Check(PlayerSeasonStatisticsQuerySchema, query);
  const error =
    scope.error ?? (playerKey !== null && !valid ? "선수 조회 조건이 올바르지 않습니다." : null);
  const records = useQuery({
    ...seasonRecordOptions(query),
    enabled: error === null && !loading && valid,
  });
  const data = records.data;
  const hasRecords = data !== undefined && (data.batting.length > 0 || data.pitching.length > 0);
  const client = useQueryClient();
  const reportRole = playerRoleForRecord(record, role);
  const competition = scope.options.competition;
  const id = playerRecordId(record, reportRole);
  const tabs = playerReportTabs(activeLeague);
  const prepareSeason = !dateFiltered && sample === undefined && competition === "regular";
  // The map needs the longest read. Give it a head start while the annual table loads.
  const pitchHref =
    prepareSeason &&
    tabs.some(({ tab }) => tab === "pitches") &&
    identity &&
    id &&
    (records.isFetching || hasRecords)
      ? playerAnalysisHref(
          playerReportTabPath("pitches", reportRole),
          reportRole,
          id,
          season,
          { competition },
          undefined,
          identity,
        )
      : null;
  useEffect(() => {
    if (pitchHref) preparePlayerReport(client, pitchHref);
  }, [client, pitchHref]);
  useEffect(() => {
    if (!hasRecords || !prepareSeason || !identity || !id) return;
    const timer = setTimeout(() => {
      for (const { tab } of tabs) {
        if (tab === "basic" || tab === "pitches") continue;
        const path = playerReportTabPath(tab, reportRole);
        preparePlayerReport(
          client,
          playerAnalysisHref(path, reportRole, id, season, { competition }, undefined, identity),
        );
      }
    }, 50);
    return () => clearTimeout(timer);
  }, [client, hasRecords, prepareSeason, identity, id, competition, season, reportRole, tabs]);
  const summary = dateFiltered ? "선택 기간 성적" : "연도별 성적 · 수집 경기 합계";
  const battingId = legacy && role === "batter" ? sourceId : record?.battingPlayerId;
  const pitchingId = legacy && role === "pitcher" ? sourceId : record?.pitchingPlayerId;
  const comparisonRole =
    battingId && pitchingId
      ? params.get("comparisonRole") === "pitcher"
        ? "pitcher"
        : params.get("comparisonRole") === "batter" ||
            (identity !== null && !params.has("playerRole"))
          ? "batter"
          : role
      : battingId
        ? "batter"
        : "pitcher";
  const comparisonId = comparisonRole === "batter" ? battingId : pitchingId;
  return (
    <div className="page-stack player-basic-statistics-page">
      <PlayerReportPeriod mode="games" players={legacy && sourceId ? { [role]: sourceId } : {}} />
      {careerDates && (
        <p role="status">
          통산 기간은 다른 탭에 유지됩니다. 기본 기록은 날짜 제한 없이 시즌별로 표시합니다.
        </p>
      )}
      <header className="page-header player-season-heading">
        <h1>기본 기록</h1>
        {error === null && <p className="analysis-caption">{summary}</p>}
      </header>
      {error && <p role="alert">{error}</p>}
      {activeLeague.recordsOnly && identity === null && !sourceId && (
        <Link to="/analysis/players">선수 목록에서 선수를 선택하세요.</Link>
      )}
      {error === null && selectionError && (
        <div role="alert">
          <p>선수 목록을 읽지 못했습니다. {selectionError.message}</p>
          <button
            className="analysis-button"
            disabled={catalog.isFetching}
            onClick={() => void catalog.refetch()}
          >
            선수 목록 다시 시도
          </button>
        </div>
      )}
      {error === null && loading && <p role="status">선수 목록을 읽고 있습니다.</p>}
      {error === null && identity === null && !sourceId && catalog.isSuccess && (
        <AnalysisEmptyState season={season} options={scope.options} />
      )}
      {error === null && records.isFetching && <p role="status">기본 기록을 합산하고 있습니다.</p>}
      {error === null && records.error && (
        <div role="alert">
          <p>기본 기록을 읽지 못했습니다. {records.error.message}</p>
          <button
            className="analysis-button"
            disabled={records.isFetching}
            onClick={() => void records.refetch()}
          >
            기록 다시 시도
          </button>
        </div>
      )}
      {error === null && records.isSuccess && !hasRecords && (
        <p role="status" className="panel">
          선택한 범위에 이 선수의 기본 기록이 없습니다.{" "}
          {!activeLeague.recordsOnly && (
            <Link to={`/analysis/coverage?${analysisScopeSearch(season, scope.options)}`}>
              경기 분류와 수집 범위 확인
            </Link>
          )}
        </p>
      )}
      {error === null && hasRecords && (
        <PlayerSeasonRecords {...data} selectedSeason={sample === "career" ? "통산" : season} />
      )}
      {error === null && comparisonId && (
        <>
          {battingId && pitchingId && (
            <label className="player-basic-comparison-kind">
              비교 기록
              <select
                value={comparisonRole}
                onChange={(event) => change("comparisonRole", event.target.value)}
              >
                <option value="batter">타격</option>
                <option value="pitcher">투구</option>
              </select>
            </label>
          )}
          {playerKey && (
            <PlayerLeagueComparison
              query={{
                season,
                ...scope.options,
                role: comparisonRole,
                player: playerKey,
                ...(legacy ? { source: "source" } : {}),
              }}
            />
          )}
          <PlayerPeriodComparison
            kind="statistics"
            query={{ season, ...scope.options }}
            playerId={comparisonId}
            role={comparisonRole}
          />
        </>
      )}
    </div>
  );
}
