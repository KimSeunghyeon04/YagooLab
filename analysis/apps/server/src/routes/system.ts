import type { Pool } from "pg";
import type { loadAnalysisConfig } from "../config.js";
import { HealthStatusSchema, SystemStatusSchema } from "@bw/contracts";
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { buildAnalysisStatus, createSystemStatusReader } from "../status.js";

export const analysisSystemRoutes: FastifyPluginAsyncTypebox<{
  config: ReturnType<typeof loadAnalysisConfig>;
  source: { pool: Pool; datasetId: string };
}> = async (app, { config, source }) => {
  const read = createSystemStatusReader(() => buildAnalysisStatus(config, source));
  app.get("/health/live", { schema: { response: { 200: HealthStatusSchema } } }, async () => ({
    status: "ok" as const,
  }));
  app.get(
    "/health/ready",
    { schema: { response: { 200: HealthStatusSchema, 503: HealthStatusSchema } } },
    async (_request, reply) => {
      if ((await read()).status !== "ready") return reply.code(503).send({ status: "unavailable" });
      return { status: "ok" as const };
    },
  );
  app.get("/api/v2/system/status", { schema: { response: { 200: SystemStatusSchema } } }, read);
};
