import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  Worker as NodeWorker,
  type WorkerOptions,
  getEnvironmentData,
  setEnvironmentData,
} from "node:worker_threads";
import { setLeagueResolver, type LeagueRules } from "@bw/game-core";
const year = Type.Integer({ minimum: 1000, maximum: 2200 });
const leagueSchema = Type.Object({
  key: Type.String(),
  snapshot: Type.String(),
  recordsOnly: Type.Boolean(),
  rules: Type.Object({
    first: year,
    latest: year,
    partial: Type.Array(year),
    seasons: Type.Array(year),
    baseline: Type.Union([Type.String(), Type.Null()]),
    limits: Type.Record(Type.Integer(), Type.Integer({ minimum: 9, maximum: 99 })),
    zones: Type.Record(
      Type.Integer(),
      Type.Object({
        ruleYear: year,
        top: Type.Number(),
        bottom: Type.Number(),
        width: Type.Number(),
      }),
    ),
    parks: Type.Record(
      Type.Integer(),
      Type.Object({ anchor: Type.String(), venues: Type.Array(Type.String()) }),
    ),
  }),
});
export function validateLeague(context: LeagueContext) {
  return Value.Decode(leagueSchema, context);
}
export type LeagueContext = {
  key: string;
  rules: LeagueRules;
  snapshot: string;
  recordsOnly: boolean;
};
const storage = new AsyncLocalStorage<LeagueContext>();
const name = "bw.analysis.scope";
const saved = getEnvironmentData(name);
const inherited: LeagueContext | undefined =
  saved === undefined ? undefined : Value.Decode(leagueSchema, saved);
export function activeContext() {
  return storage.getStore() ?? inherited;
}
export function leagueContext() {
  const current = activeContext();
  if (!current) throw Error("Missing league scope");
  return current;
}
setLeagueResolver(() => leagueContext().rules);
export function inLeague<T>(league: LeagueContext, run: () => T) {
  return storage.run(league, run);
}
// Node clones environment data synchronously at construction, including for nested workers.
export class Worker extends NodeWorker {
  constructor(url: URL, options?: WorkerOptions) {
    const previous = getEnvironmentData(name);
    setEnvironmentData(name, leagueContext());
    try {
      super(url, options);
    } finally {
      setEnvironmentData(name, previous);
    }
  }
}
