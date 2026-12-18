import { runGenerationJob } from "./game/chunkgen.js";
import type { GenerationJob, GenerationResult } from "./game/chunkgen.js";

// Dedicated validation thread: the salt scan is a pure function of the
// job, so a worker answers one job and trusts no state of its own. Plain
// tsc emits this file next to the entry and the pool loads it as a module
// worker; an environment without workers runs the same job in-process.

// why: the worker global is not typed by the DOM lib under every
// compilation setup, so the two members this file needs are declared here
const scope = globalThis as unknown as {
  onmessage:
    ((event: MessageEvent<WorkerRequest>) => void | Promise<void>) | null;
  postMessage: (message: WorkerReply) => void;
};

interface WorkerRequest {
  readonly jobId: number;
  readonly job: GenerationJob;
}

type WorkerReply =
  | { readonly jobId: number; readonly result: GenerationResult }
  | { readonly jobId: number; readonly error: string };

scope.onmessage = (event: MessageEvent<WorkerRequest>): void => {
  const { jobId } = event.data;
  try {
    scope.postMessage({ jobId, result: runGenerationJob(event.data.job) });
  } catch (error) {
    scope.postMessage({
      jobId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
