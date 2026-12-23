import type { GenerationJob, GenerationResult } from "./chunkgen.js";
import { runGenerationJob } from "./chunkgen.js";

// One validation thread. A module worker holds the browser threads, and
// every other environment runs the same pure job on the calling thread,
// so a pool may mix both kinds and a test may inject its own.
export interface GenerationWorker {
  run(job: GenerationJob): Promise<GenerationResult>;
  // why: only a worker that owns a thread needs releasing, so an
  // in-process one leaves this out
  dispose?(): void;
}

export class InProcessGenerationWorker implements GenerationWorker {
  run(job: GenerationJob): Promise<GenerationResult> {
    return Promise.resolve(runGenerationJob(job));
  }
}

interface WorkerReply {
  readonly jobId: number;
  readonly result?: GenerationResult;
  readonly error?: string;
}

export class ThreadGenerationWorker implements GenerationWorker {
  private readonly worker: Worker;
  private readonly pending = new Map<
    number,
    {
      readonly resolve: (result: GenerationResult) => void;
      readonly reject: (error: Error) => void;
    }
  >();
  private nextJobId = 1;

  constructor() {
    this.worker = new Worker(
      new URL("../generation.worker.js", import.meta.url),
      { type: "module" },
    );
    this.worker.onmessage = (event: MessageEvent<WorkerReply>): void => {
      this.settle(event.data);
    };
    this.worker.onerror = (): void => {
      this.rejectAll(new Error("generation worker failed"));
    };
  }

  run(job: GenerationJob): Promise<GenerationResult> {
    const jobId = this.nextJobId;
    this.nextJobId += 1;
    return new Promise<GenerationResult>((resolve, reject) => {
      this.pending.set(jobId, { resolve, reject });
      this.worker.postMessage({ jobId, job });
    });
  }

  dispose(): void {
    this.rejectAll(new Error("generation worker disposed"));
    this.worker.terminate();
  }

  private settle(reply: WorkerReply): void {
    const entry = this.pending.get(reply.jobId);
    if (entry === undefined) return;
    this.pending.delete(reply.jobId);
    if (reply.error !== undefined) entry.reject(new Error(reply.error));
    else if (reply.result !== undefined) entry.resolve(reply.result);
    else entry.reject(new Error("generation worker answered nothing"));
  }

  private rejectAll(error: Error): void {
    for (const entry of this.pending.values()) entry.reject(error);
    this.pending.clear();
  }
}

export interface GenerationPoolOptions {
  readonly size?: number;
  readonly workerFactory?: () => GenerationWorker;
}

const MAX_POOL_SIZE = 6;

function spawnWorker(): GenerationWorker {
  if (typeof Worker === "undefined") return new InProcessGenerationWorker();
  try {
    return new ThreadGenerationWorker();
  } catch {
    return new InProcessGenerationWorker();
  }
}

// why: one slot short of the machine keeps a worker free for the main
// thread, and a machine that counts nothing still gets one slot
function defaultPoolSize(): number {
  if (typeof Worker === "undefined") return 1;
  return Math.max(
    1,
    Math.min(MAX_POOL_SIZE, navigator.hardwareConcurrency - 1),
  );
}

interface Slot {
  worker: GenerationWorker;
  busy: boolean;
}

interface WaveState {
  readonly jobs: readonly GenerationJob[];
  readonly results: GenerationResult[];
  next: number;
  settled: number;
  resolveDone: (() => void) | null;
}

// A pool of validation slots. Jobs from every waiting wave go to idle
// slots whatever order they finish in, and a slot whose worker dies is
// revived in-process: the job is pure, so re-running it on the calling
// thread changes nothing.
export class GenerationPool {
  private readonly slots: Slot[] = [];
  private readonly waves: WaveState[] = [];

  constructor(options: GenerationPoolOptions = {}) {
    const factory = options.workerFactory ?? spawnWorker;
    const size = options.size ?? defaultPoolSize();
    for (let index = 0; index < size; index += 1) {
      this.slots.push({ worker: factory(), busy: false });
    }
  }

  get size(): number {
    return this.slots.length;
  }

  // why: results come back in job order whatever order the workers finish
  // in, so a merged wave of scans is one scan, and waves overlap because
  // warming asks for several chunks at once
  async run(
    jobs: readonly GenerationJob[],
  ): Promise<readonly GenerationResult[]> {
    if (jobs.length === 0) return [];
    // eslint-disable-next-line no-console
    console.log(
      "[Pool] run called",
      "jobs=" + String(jobs.length),
      "pool.size=" + String(this.size),
      "waves=" + String(this.waves.length),
    );
    const state: WaveState = {
      jobs,
      results: [],
      next: 0,
      settled: 0,
      resolveDone: null,
    };
    const done = new Promise<void>((resolve) => {
      state.resolveDone = resolve;
    });
    this.waves.push(state);
    this.fillAll();
    await done;
    // eslint-disable-next-line no-console
    console.log("[Pool] run completed", "jobs=" + String(jobs.length));
    return state.results;
  }

  dispose(): void {
    for (const slot of this.slots) slot.worker.dispose?.();
    this.slots.length = 0;
    this.waves.length = 0;
  }

  // why: one dispatcher serves every waiting wave, so a wave never waits
  // on jobs of its own that a busy slot cannot take
  private fillAll(): void {
    for (let progress = true; progress;) {
      progress = false;
      for (const wave of [...this.waves]) {
        const slot = this.slots.find((candidate) => !candidate.busy);
        if (slot === undefined) return;
        if (wave.next >= wave.jobs.length) continue;
        const index = wave.next;
        wave.next += 1;
        // eslint-disable-next-line no-console
        console.log(
          "[Pool] assigning wave job",
          "index=" + String(index),
          "total=" + String(wave.jobs.length),
        );
        this.assign(wave, slot, index);
        progress = true;
      }
    }
  }

  private assign(state: WaveState, slot: Slot, index: number): void {
    const job = state.jobs[index];
    if (job === undefined) {
      this.finish(state, slot);
      return;
    }
    slot.busy = true;
    // eslint-disable-next-line no-console
    console.log(
      "[Pool] slot starting job",
      "index=" + String(index),
      "saltStart=" + String(job.saltStart),
      "saltCount=" + String(job.saltCount),
    );
    slot.worker.run(job).then(
      (result) => {
        // eslint-disable-next-line no-console
        console.log("[Pool] slot finished job", String(index));
        state.results[index] = result;
        this.finish(state, slot);
      },
      (): void => {
        // eslint-disable-next-line no-console
        console.log("[Pool] slot error on job", String(index), "reviving");
        this.revive(state, slot, index);
      },
    );
  }

  // why: a dead worker is replaced on the spot and its job re-run, so one
  // crash costs the jobs in flight and never the run
  private revive(state: WaveState, slot: Slot, index: number): void {
    slot.worker.dispose?.();
    slot.worker = new InProcessGenerationWorker();
    this.assign(state, slot, index);
  }

  private finish(state: WaveState, slot: Slot): void {
    slot.busy = false;
    state.settled += 1;
    if (state.settled === state.jobs.length) {
      this.waves.splice(this.waves.indexOf(state), 1);
      state.resolveDone?.();
    }
    this.fillAll();
  }
}
