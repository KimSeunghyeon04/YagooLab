import { activeContext, inLeague } from "../league-context.js";
import type { AnalysisPreparation } from "@bw/contracts";
import { type AnalysisPreparationWorkspace, type CommonSeasonRepository } from "@bw/persistence";
import { createHash } from "node:crypto";
import { canonicalStringify } from "@bw/contracts";
import type { AnalysisModelJobManager } from "./analysis-model-job-manager.js";

type SeasonSource = Awaited<ReturnType<CommonSeasonRepository["seasons"]>>[number];
type PrepareSeasonReads = (season: number, signal: AbortSignal) => Promise<void>;
const retryMs = 6 * 60 * 60_000;

function matchesSource(
  saved: Pick<AnalysisPreparation, "sourceHash" | "competitionHash" | "snapshotHash"> | null,
  source: SeasonSource,
) {
  return (
    saved?.sourceHash === source.sourceHash &&
    saved.snapshotHash === source.snapshotHash &&
    saved.competitionHash === source.competitionHash
  );
}

/** Reconcile from sealed DB pointers, including imports completed just before a crash.
 * The DB is the durable queue; no game ledger or sealed revision is written here.
 */
export class AnalysisPreparationManager {
  // Route registration can re-arm the timer outside the league that owns this manager.
  private readonly scope = activeContext();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private active: Promise<void> | null = null;
  private closed = false;
  private readonly controller = new AbortController();
  private readPreparation: { prepare: PrepareSeasonReads; controller: AbortController } | undefined;
  private readPreparationActive: Promise<void> | undefined;
  private readSources: Map<number, SeasonSource> | undefined;
  private readonly changedReads = new Map<number, SeasonSource>();
  public constructor(
    private readonly repository: Pick<CommonSeasonRepository, "seasons">,
    private readonly store: Pick<AnalysisPreparationWorkspace, "read" | "write">,
    private readonly models: Pick<AnalysisModelJobManager, "afterImport">,

    private readonly now = () => new Date(),
    private readonly reportError: (error: unknown) => void = () => {},
    private readonly automatic = true,
  ) {}
  public start() {
    this.wake(0);
  }

  public attachReadPreparation(prepare: PrepareSeasonReads): () => void {
    const controller = new AbortController();
    this.readPreparation = { prepare, controller };
    this.wake();
    return () => {
      controller.abort();
      if (this.readPreparation?.controller === controller) this.readPreparation = undefined;
    };
  }
  public wake(delay = 10_000) {
    if (this.closed || !this.automatic) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      void this.check()
        .catch(this.reportError)
        .finally(() => this.wake(60_000));
    }, delay);
    this.timer.unref();
  }
  public async status() {
    const sources = await this.repository.seasons();
    const preparation: AnalysisPreparation[] = [];
    const stored: {
      saved: AnalysisPreparation | null;
      checkpoint: null;
    }[] = [];
    for (const source of sources) {
      const saved = await this.store.read(source.season);
      stored.push({ saved, checkpoint: null });
      const matchingStatus = saved !== null && matchesSource(saved, source) ? saved : null;
      if (matchingStatus) preparation.push(matchingStatus);
      else {
        preparation.push({
          version: 1,
          ...source,
          state: this.automatic ? "pending" : "manual",
          updatedAt: saved?.updatedAt ?? this.now().toISOString(),
          error: null,
        });
      }
    }
    const sourceHash = createHash("sha256")
      .update(canonicalStringify({ sources, preparation: stored }))
      .digest("hex");
    return {
      sourceHash,
      seasons: sources.map((source) => source.season).sort((a, b) => b - a),
      preparation,
    };
  }
  public async check() {
    if (this.closed || !this.automatic) return;
    if (this.active !== null) return this.active;
    const task = this.scope ? inLeague(this.scope, () => this.run()) : this.run();
    this.active = task
      .catch((error: unknown) => {
        if (!this.closed) throw error;
        if (error !== this.controller.signal.reason) this.reportError(error);
      })
      .finally(() => {
        this.active = null;
      });
    return this.active;
  }
  private async save(
    source: SeasonSource,
    state: AnalysisPreparation["state"],
    error: string | null = null,
  ) {
    await this.store.write({
      version: 1,
      ...source,
      state,
      updatedAt: this.now().toISOString(),
      error,
    });
  }
  private async run() {
    const sources = await this.repository.seasons();
    const pending: SeasonSource[] = [];
    const changedReads = new Set<number>();
    for (const source of sources) {
      const saved = await this.store.read(source.season);
      if (saved !== null && !matchesSource(saved, source)) changedReads.add(source.season);
      const now = this.now().getTime();
      const modelsDue =
        saved === null ||
        !matchesSource(saved, source) ||
        (saved.state === "failed"
          ? now - Date.parse(saved.updatedAt) >= retryMs
          : saved.state !== "ready");
      if (modelsDue) pending.push(source);
    }
    if (pending.length === 0) {
      this.prepareReads(sources, changedReads);
      return;
    }
    const firstSeason = Math.min(...pending.map((source) => source.season));
    // Older source changes also invalidate models applied in later stored seasons.
    const affected = sources.filter((source) => source.season >= firstSeason);
    this.prepareReads(sources, changedReads);
    const modelTargets = affected;
    // Persist every dependent season before the triggering season can become ready.
    for (const source of modelTargets) {
      this.controller.signal.throwIfAborted();
      await this.save(source, "models");
    }
    for (const source of modelTargets) {
      this.controller.signal.throwIfAborted();
      try {
        if (sources.filter((s) => s.season < source.season).length >= 3)
          await this.models.afterImport(source.season);
        this.controller.signal.throwIfAborted();
        await this.save(source, "ready");
      } catch (error) {
        if (this.closed) throw error;
        this.reportError(error);
        await this.save(
          source,
          "failed",
          error instanceof Error ? error.message : "분석 모델을 갱신하지 못했습니다.",
        );
      }
    }
  }

  private prepareReads(sources: readonly SeasonSource[], changed: ReadonlySet<number>): void {
    const lane = this.readPreparation;
    if (lane === undefined || lane.controller.signal.aborted) return;
    const previous = this.readSources;
    for (const season of this.changedReads.keys())
      if (!sources.some((s) => s.season === season)) this.changedReads.delete(season);
    this.readSources = new Map(sources.map((source) => [source.season, source]));
    for (const source of sources) {
      const before = previous?.get(source.season);
      if (
        changed.has(source.season) ||
        (previous !== undefined && !matchesSource(before ?? null, source))
      )
        this.changedReads.set(source.season, source);
    }
    if (this.readPreparationActive !== undefined) return;
    const recent = [...sources].sort((a, b) => b.season - a.season).slice(0, 2);
    const older = [...this.changedReads.values()].find(
      (source) => !recent.some((current) => current.season === source.season),
    );
    const candidates = older === undefined ? recent : [...recent, older];
    const signal = lane.controller.signal;
    this.readPreparationActive = (async () => {
      for (const source of candidates) {
        if (signal.aborted) return;
        try {
          await lane.prepare(source.season, signal);
          if (matchesSource(this.changedReads.get(source.season) ?? null, source))
            this.changedReads.delete(source.season);
        } catch (error: unknown) {
          if (signal.aborted) return;
          this.reportError(error);
          if (matchesSource(this.changedReads.get(source.season) ?? null, source)) {
            this.changedReads.delete(source.season);
            this.changedReads.set(source.season, source);
          }
        }
      }
    })().finally(() => {
      this.readPreparationActive = undefined;
    });
  }

  public async close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.controller.abort();
    this.readPreparation?.controller.abort();
    await Promise.all([this.active, this.readPreparationActive]);
  }
}
