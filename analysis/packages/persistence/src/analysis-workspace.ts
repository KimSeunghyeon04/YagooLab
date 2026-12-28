import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { mkdir, unlink } from "node:fs/promises";
import path from "node:path";
import { acquireWriterLock, readWriterLock } from "./workspace-files.js";
import { AnalysisCoverageWorkspace } from "./analysis-coverage-workspace.js";
import { AnalysisModelJobWorkspace } from "./analysis-model-job-workspace.js";
import { AnalysisPreparationWorkspace } from "./analysis-preparation-workspace.js";
import { MatchupModelWorkspace } from "./matchup-model-workspace.js";
import { ParkEnvironmentWorkspace } from "./park-environment-workspace.js";
import { PitchCalibrationWorkspace } from "./pitch-calibration-workspace.js";
import { PitchQualityWorkspace } from "./pitch-quality-workspace.js";
import { PitchReferenceWorkspace } from "./pitch-reference-workspace.js";
import { DisciplinePreparedWorkspace } from "./discipline-prepared-workspace.js";
import { RunExpectancyWorkspace } from "./run-expectancy-workspace.js";

/** Model and cache storage only. Never open staging, replay journals or scan collection files. */
export class AnalysisWorkspace {
  readonly analysisPreparation: AnalysisPreparationWorkspace;
  readonly analysisModelJobs: AnalysisModelJobWorkspace;
  readonly pitchReferences: PitchReferenceWorkspace;
  readonly disciplinePrepared: DisciplinePreparedWorkspace;
  readonly analysisCoverage: AnalysisCoverageWorkspace;
  readonly pitchCalibrations: PitchCalibrationWorkspace;
  readonly runExpectancy: RunExpectancyWorkspace;
  readonly pitchQuality: PitchQualityWorkspace;
  readonly matchupModels: MatchupModelWorkspace;
  readonly parkEnvironment: ParkEnvironmentWorkspace;
  private closed = false;
  private constructor(
    root: string,
    private readonly lock: string,
    private readonly token: string,
  ) {
    const verify = async () => {
      if (this.closed || (await readWriterLock(lock))?.token !== token)
        throw Error("분석 작업 폴더의 쓰기 잠금이 변경되었습니다.");
    };
    this.analysisPreparation = new AnalysisPreparationWorkspace(root, verify);
    this.analysisModelJobs = new AnalysisModelJobWorkspace(root, verify);
    this.pitchReferences = new PitchReferenceWorkspace(root, verify);
    this.disciplinePrepared = new DisciplinePreparedWorkspace(root, verify);
    this.analysisCoverage = new AnalysisCoverageWorkspace(root, verify);
    this.pitchCalibrations = new PitchCalibrationWorkspace(root, verify);
    this.runExpectancy = new RunExpectancyWorkspace(root, verify);
    this.pitchQuality = new PitchQualityWorkspace(root, verify);
    this.matchupModels = new MatchupModelWorkspace(root, verify);
    this.parkEnvironment = new ParkEnvironmentWorkspace(root, verify);
  }
  static async open(directory: string) {
    const root = path.resolve(directory),
      lock = path.join(root, ".writer.lock"),
      token = randomUUID();
    await mkdir(root, { recursive: true });
    await acquireWriterLock(lock, {
      token,
      pid: process.pid,
      hostname: hostname(),
      acquiredAt: new Date().toISOString(),
    });
    return new AnalysisWorkspace(root, lock, token);
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    if ((await readWriterLock(this.lock))?.token === this.token) await unlink(this.lock);
  }
}
