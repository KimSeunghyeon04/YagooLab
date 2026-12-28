import "./league-context.js";
import { parentPort } from "node:worker_threads";
import type { Computation, ComputationReply, ComputationRequest } from "./computation-protocol.js";
const { compute }: typeof import("./computation-executor.js") = await import(
  new URL(
    import.meta.url.endsWith(".ts") ? "./computation-executor.ts" : "./computation-executor.js",
    import.meta.url,
  ).href
);

const port = parentPort;
if (port === null) throw new Error("Computation requires a parent port");
let pending: { id: number; input: Computation } | undefined;
port.on("message", async ({ id, input, append, complete }: ComputationRequest) => {
  let reply: ComputationReply;
  try {
    if (append) {
      const previous = pending;
      if (
        previous?.id !== id ||
        previous.input.kind !== input.kind ||
        !("rows" in previous.input) ||
        !("rows" in input)
      )
        throw new Error("Invalid computation chunk");
      // These arrays belong to this worker. Append once per row instead of copying the prefix.
      const rows = previous.input.rows;
      if (!Array.isArray(rows)) throw new Error("Invalid computation rows");
      for (const row of input.rows) rows.push(row);
      input = { ...input, rows };
    }
    if (!complete) {
      pending = { id, input };
      return;
    }
    pending = undefined;
    reply = { id, ok: true, result: await compute(input) };
  } catch (error: unknown) {
    reply = {
      id,
      ok: false,
      error: error instanceof Error ? error.message : "Computation failed",
    };
  }
  port.postMessage(reply);
});
