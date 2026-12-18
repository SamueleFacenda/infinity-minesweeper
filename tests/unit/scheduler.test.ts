import { describe, expect, it } from "vitest";
import { GenerationScheduler } from "../../src/game/scheduler.js";
import type { ChunkHost } from "../../src/game/scheduler.js";
import {
  MIN_CANDIDATE_SALTS,
  SCAN_BATCH_SALTS,
  runGenerationJob,
  validateChunk,
} from "../../src/game/chunkgen.js";
import type {
  GenerationJob,
  GenerationResult,
} from "../../src/game/chunkgen.js";
import { GenerationPool } from "../../src/game/generationPool.js";
import type { GenerationWorker } from "../../src/game/generationPool.js";
import { Terrain } from "../../src/game/world.js";
import type { ChunkRecord } from "../../src/game/world.js";
import type { ChunkCoords } from "../../src/game/coords.js";

// The scheduler walks the salt scan the world hands it, and warming
// places a ring of chunks around a center without disturbing the game
// that is still running.

const SEED = 7;
const DENSITY = 0.12;

function world(): { host: ChunkHost; terrain: Terrain } {
  return worldWithSeed(SEED);
}

function worldWithSeed(seed: number): { host: ChunkHost; terrain: Terrain } {
  const terrain = new Terrain(seed, DENSITY);
  return {
    terrain,
    host: {
      contextFor: (chunk) => terrain.contextFor(chunk),
      hasChunk: (chunk) => terrain.hasChunk(chunk),
      install: (chunk, record) => {
        terrain.install(chunk, record);
      },
      pinnedCells: () => terrain.pinnedCells(),
    },
  };
}

function recordOf(terrain: Terrain, chunk: ChunkCoords): ChunkRecord {
  const record = terrain.chunkOf(chunk);
  if (record === null) throw new Error("chunk was not generated");
  return record;
}

interface Held {
  readonly job: GenerationJob;
  readonly resolve: (result: GenerationResult) => void;
}

// A pool whose slots accept jobs and answer only when the caller releases
// them one at a time, so jobs land out of the order they were dispatched
// in and a scheduler that trusts arrival order picks a different salt.
function gatedPool(
  size: number,
  answer: (job: GenerationJob) => GenerationResult,
): { pool: GenerationPool; release: () => Promise<void> } {
  const held: Held[] = [];
  const worker: GenerationWorker = {
    run: (job) =>
      new Promise<GenerationResult>((resolve) => {
        held.push({ job, resolve });
      }),
  };
  const pool = new GenerationPool({ size, workerFactory: () => worker });
  const release = async (): Promise<void> => {
    while (held.length > 0) {
      // why: one job per turn answers, and the pool's own order
      // independence is covered where the pool is tested
      const entry = held.shift();
      if (entry === undefined) return;
      entry.resolve(answer(entry.job));
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };
  return { pool, release };
}

describe("generation scheduler", () => {
  it("places a chunk the validation accepts", async () => {
    const { host, terrain } = world();
    const scheduler = new GenerationScheduler(host, new GenerationPool());
    await scheduler.ensure({ x: 0, y: 0 });
    const record = recordOf(terrain, { x: 0, y: 0 });
    const outcome = validateChunk(
      terrain.contextFor({ x: 0, y: 0 }),
      record.salt,
    );
    expect(outcome).not.toBeNull();
    expect(outcome?.salt).toBe(record.salt);
    expect(record.density).toBeGreaterThan(0);
  }, 30000);

  it("skips a chunk that is already placed", async () => {
    const { host, terrain } = world();
    const scheduler = new GenerationScheduler(host, new GenerationPool());
    await scheduler.ensure({ x: 0, y: 0 });
    const before = recordOf(terrain, { x: 0, y: 0 });
    await scheduler.ensure({ x: 0, y: 0 });
    expect(recordOf(terrain, { x: 0, y: 0 })).toBe(before);
  }, 30000);

  it("warms the ring around a center", async () => {
    const { host, terrain } = world();
    const scheduler = new GenerationScheduler(host, new GenerationPool());
    await scheduler.warm({ x: 0, y: 0 }, 1);
    for (let y = -1; y <= 1; y += 1) {
      for (let x = -1; x <= 1; x += 1) {
        expect(terrain.hasChunk({ x, y })).toBe(true);
      }
    }
  }, 120000);

  it("places the same salt whatever the pool size and finish order", async () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const alone = worldWithSeed(seed);
      const single = new GenerationScheduler(
        alone.host,
        new GenerationPool({ size: 1 }),
      );
      await single.ensure({ x: 0, y: 0 });
      const reference = recordOf(alone.terrain, { x: 0, y: 0 });

      const shared = worldWithSeed(seed);
      const { pool, release } = gatedPool(3, runGenerationJob);
      const scattered = new GenerationScheduler(shared.host, pool);
      const placed = scattered.ensure({ x: 0, y: 0 });
      await release();
      await placed;
      const raced = recordOf(shared.terrain, { x: 0, y: 0 });
      expect(raced.salt, `seed ${String(seed)}`).toBe(reference.salt);
      expect(raced.density).toBe(reference.density);
      expect(raced.necessaryIncoming).toEqual(reference.necessaryIncoming);
    }
  }, 180000);

  it("stops the scan on a salt prefix, so the pool width cannot pick a later salt", async () => {
    // every batch answers one candidate whose score is its first salt, so
    // the winner is whatever sits in the last batch the scan was allowed
    // to see: a wave rule stops a multiple of the pool width later and
    // takes a salt a single slot never reaches
    const answer = (job: GenerationJob): GenerationResult =>
      job.finalizeSalt === null
        ? {
            kind: "scan",
            batch: {
              scanned: 1,
              candidates: [
                {
                  salt: job.saltStart,
                  density: job.density,
                  score: job.saltStart,
                  exitSides: 1,
                  reachableLeaving: [],
                },
              ],
            },
          }
        : { kind: "finalize", necessary: [] };
    const expectedSalt = (MIN_CANDIDATE_SALTS - 1) * SCAN_BATCH_SALTS;

    const alone = world();
    const single = new GenerationScheduler(
      alone.host,
      new GenerationPool({
        size: 1,
        workerFactory: () => ({ run: (job) => Promise.resolve(answer(job)) }),
      }),
    );
    await single.ensure({ x: 0, y: 0 });
    expect(recordOf(alone.terrain, { x: 0, y: 0 }).salt).toBe(expectedSalt);

    const shared = world();
    const { pool, release } = gatedPool(5, answer);
    const scattered = new GenerationScheduler(shared.host, pool);
    const placed = scattered.ensure({ x: 0, y: 0 });
    await release();
    await placed;
    expect(recordOf(shared.terrain, { x: 0, y: 0 }).salt).toBe(expectedSalt);
  }, 60000);
});
