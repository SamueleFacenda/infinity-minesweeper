import { describe, expect, it } from "vitest";
import { GenerationPool } from "../../src/game/generationPool.js";
import type { GenerationWorker } from "../../src/game/generationPool.js";
import { jobOf } from "../../src/game/chunkgen.js";
import type {
  GenerationContext,
  GenerationJob,
  GenerationResult,
} from "../../src/game/chunkgen.js";
import { Seam } from "../../src/game/seam.js";

// A pool dispatches jobs to idle slots and answers in job order whatever
// order the workers finish in, and a dead worker is revived in-process
// so a crash costs the jobs in flight and never the run.

const SEED = 7;

function context(): GenerationContext {
  return {
    seed: SEED,
    difficulty: { id: "test", label: "Test", density: 0.12 },
    chunk: { x: 0, y: 0 },
    seam: new Seam(SEED, 0.12),
  };
}

function job(saltStart: number): ReturnType<typeof jobOf> {
  return jobOf(context(), { pinned: [], saltStart, saltCount: 1 });
}

// A worker that holds each job until the test lets it finish, so the
// order completions arrive in is the test's to choose.
class GatedWorker implements GenerationWorker {
  readonly started: number[] = [];
  private readonly gates: (() => void)[] = [];

  run(received: GenerationJob): Promise<GenerationResult> {
    this.started.push(received.saltStart);
    return new Promise<GenerationResult>((resolve) => {
      this.gates.push((): void => {
        resolve({ kind: "scan", batch: { scanned: 1, candidates: [] } });
      });
    });
  }

  finish(index: number): void {
    this.gates[index]?.();
  }
}

class DyingWorker implements GenerationWorker {
  attempts = 0;

  run(): Promise<never> {
    this.attempts += 1;
    return Promise.reject(new Error("worker died"));
  }
}

describe("generation pool", () => {
  it("answers every job in the order it was given", async () => {
    const worker = new GatedWorker();
    const pool = new GenerationPool({ size: 1, workerFactory: () => worker });
    const pending = pool.run([job(0), job(1), job(2)]);
    await Promise.resolve();
    expect(worker.started).toEqual([0]);
    worker.finish(0);
    await Promise.resolve();
    expect(worker.started).toEqual([0, 1]);
    worker.finish(1);
    await Promise.resolve();
    expect(worker.started).toEqual([0, 1, 2]);
    worker.finish(2);
    await pending;
    expect(worker.started).toEqual([0, 1, 2]);
  });

  it("spreads one wave over the slots it has", async () => {
    const first = new GatedWorker();
    const second = new GatedWorker();
    let spawned = 0;
    const pool = new GenerationPool({
      size: 2,
      workerFactory: () => (spawned++ === 0 ? first : second),
    });
    const pending = pool.run([job(0), job(1)]);
    await Promise.resolve();
    expect(first.started).toEqual([0]);
    expect(second.started).toEqual([1]);
    first.finish(0);
    second.finish(0);
    await pending;
  });

  it("re-runs a job whose worker died on the calling thread", async () => {
    const dying = new DyingWorker();
    const pool = new GenerationPool({
      size: 1,
      workerFactory: () => dying,
    });
    const results = await pool.run([job(0)]);
    expect(dying.attempts).toBe(1);
    expect(results).toHaveLength(1);
    expect(results[0]?.kind).toBe("scan");
  });

  it("answers an empty wave without touching a worker", async () => {
    const worker = new GatedWorker();
    const pool = new GenerationPool({ size: 1, workerFactory: () => worker });
    expect(await pool.run([])).toEqual([]);
    expect(worker.started).toEqual([]);
  });

  // why: warming asks for several chunks at once, and every one of them
  // owns a wave, so a wave that starts while every slot is busy must
  // still be served once a slot frees
  it("serves a wave that starts while every slot is busy", async () => {
    const worker = new GatedWorker();
    const pool = new GenerationPool({ size: 1, workerFactory: () => worker });
    const first = pool.run([job(0)]);
    const second = pool.run([job(1)]);
    await Promise.resolve();
    expect(worker.started).toEqual([0]);
    worker.finish(0);
    await Promise.resolve();
    expect(worker.started).toEqual([0, 1]);
    worker.finish(1);
    await Promise.all([first, second]);
  });
});
