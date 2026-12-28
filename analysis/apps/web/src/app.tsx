import { Observations } from "./pages/observations";
import { activeLeague } from "./league";
import { PublishedLines } from "./pages/published-lines";
import { lazy, Suspense } from "react";
import { Navigate, Outlet, Route, Routes } from "react-router-dom";
import { AppShell } from "./components/app-shell";
import { PlayerAnalysisFrame } from "./analysis/player-analysis-frame";
import { playerGamesPath, playerSplitsPath } from "./analysis/player-analysis-navigation";
import { AnalysisRefreshBoundary } from "./analysis/analysis-seasons";
import { LeaguePitchOrderBoundary } from "./analysis/league-pitch-order-boundary";
import { AnalysisPlayersPage } from "./pages/analysis-players-page";
const AnalysisModelsPage = lazy(() =>
  import("./pages/analysis-models-page").then((m) => ({ default: m.AnalysisModelsPage })),
);
const ParkEnvironmentPage = lazy(() =>
  import("./pages/park-environment-page").then((m) => ({ default: m.ParkEnvironmentPage })),
);
const PitchSequencesPage = lazy(() =>
  import("./pages/pitch-sequences-page").then((m) => ({ default: m.PitchSequencesPage })),
);
const BaserunningPage = lazy(() =>
  import("./pages/baserunning-page").then((m) => ({ default: m.BaserunningPage })),
);
const PitcherWorkloadPage = lazy(() =>
  import("./pages/pitcher-workload-page").then((m) => ({ default: m.PitcherWorkloadPage })),
);
const MatchupPage = lazy(() =>
  import("./pages/matchup-page").then((m) => ({ default: m.MatchupPage })),
);
const PitcherChangesPage = lazy(() =>
  import("./pages/pitcher-changes-page").then((m) => ({ default: m.PitcherChangesPage })),
);
const PitchOutcomesPage = lazy(() =>
  import("./pages/pitch-outcomes-page").then((m) => ({ default: m.PitchOutcomesPage })),
);
const PlayerStatisticsPage = lazy(() =>
  import("./pages/player-statistics-page").then((module) => ({
    default: module.PlayerStatisticsPage,
  })),
);
const PlayerBasicStatisticsPage = lazy(() =>
  import("./pages/player-basic-statistics-page").then((module) => ({
    default: module.PlayerBasicStatisticsPage,
  })),
);
const PlayerGamesPage = lazy(() =>
  import("./pages/player-games-page").then((module) => ({ default: module.PlayerGamesPage })),
);
const PlayerSplitsPage = lazy(() =>
  import("./pages/player-splits-page").then((module) => ({ default: module.PlayerSplitsPage })),
);
const ReplayPage = lazy(() =>
  import("./pages/replay-page").then((module) => ({ default: module.ReplayPage })),
);
const PitchAnalysisPage = lazy(() =>
  import("./pages/pitch-analysis-page").then((module) => ({ default: module.PitchAnalysisPage })),
);
const BatterDisciplinePage = lazy(() =>
  import("./pages/batter-discipline-page").then((module) => ({
    default: module.BatterDisciplinePage,
  })),
);
const AnalysisCoveragePage = lazy(() =>
  import("./pages/analysis-coverage-page").then((module) => ({
    default: module.AnalysisCoveragePage,
  })),
);

export function App(): React.JSX.Element {
  return (
    <AppShell>
      <Suspense fallback={<div className="panel loading-panel">화면을 불러오는 중입니다.</div>}>
        <Routes>
          <Route path="/" element={<Navigate to="/analysis/players" replace />} />

          <Route
            element={
              <AnalysisRefreshBoundary>
                <PlayerAnalysisFrame>
                  <Outlet />
                </PlayerAnalysisFrame>
              </AnalysisRefreshBoundary>
            }
          >
            <Route path="/analysis" element={<AnalysisPlayersPage />} />
            <Route path="/analysis/players" element={<AnalysisPlayersPage />} />
            {activeLeague.observations && (
              <Route path="/analysis/observations" element={<Observations />} />
            )}
            {activeLeague.partial.length > 0 && (
              <Route path="/analysis/published" element={<PublishedLines />} />
            )}
            {!activeLeague.recordsOnly && (
              <>
                <Route path="/replay" element={<ReplayPage />} />
                <Route path={playerSplitsPath} element={<PlayerSplitsPage />} />
                <Route element={<LeaguePitchOrderBoundary />}>
                  <Route path="/analysis/pitch-shape" element={<PitchAnalysisPage />} />
                  <Route path="/analysis/batter-discipline" element={<BatterDisciplinePage />} />
                  <Route path="/analysis/pitcher-changes" element={<PitcherChangesPage />} />
                  <Route path="/analysis/pitch-sequences" element={<PitchSequencesPage />} />
                  <Route path="/analysis/pitcher-workload" element={<PitcherWorkloadPage />} />
                  <Route path="/analysis/matchups" element={<MatchupPage />} />
                  <Route
                    path="/analysis/pitch-location"
                    element={<PitchOutcomesPage role="pitcher" />}
                  />
                  <Route
                    path="/analysis/batter-profile"
                    element={<PitchOutcomesPage role="batter" />}
                  />
                </Route>
                <Route path="/analysis/coverage" element={<AnalysisCoveragePage />} />
                <Route path="/analysis/models" element={<AnalysisModelsPage />} />
                <Route path="/analysis/park-environment" element={<ParkEnvironmentPage />} />
                <Route path="/analysis/baserunning" element={<BaserunningPage />} />
              </>
            )}
            <Route path="/analysis/statistics" element={<PlayerStatisticsPage />} />
            <Route path="/analysis/player-statistics" element={<PlayerBasicStatisticsPage />} />
            <Route path={playerGamesPath} element={<PlayerGamesPage />} />
          </Route>
          <Route path="*" element={<Navigate to="/analysis/players" replace />} />
        </Routes>
      </Suspense>
    </AppShell>
  );
}
