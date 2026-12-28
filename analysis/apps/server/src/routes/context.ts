import type { Pool } from "pg";
import type { ReplayService } from "../replay-service.js";
export interface RouteContext {
  readonly pool: Pool;
  readonly replayService: ReplayService;
}
