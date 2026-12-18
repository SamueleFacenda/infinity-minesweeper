import { describe, expect, it } from "vitest";
import { GenerationScheduler } from "../../src/game/scheduler.js";
import type { ChunkHost } from "../../src/game/scheduler.js";
import { validateChunk } from "../../src/game/chunkgen.js";
import { GenerationPool } from "../../src/game/generationPool.js";
import { Terrain } from "../../src/game/world.js";
import type { ChunkRecord } from "../../src/game/world.js";
import type { ChunkCoords } from "../../src/game/coords.js";

// The scheduler walks the salt scan the world hands it, and warming
// places a ring of chunks around a center without disturbing the game
// that is still running.

const SEED = 7;
const DENSITY = 0.12;

function world(): { host: ChunkHost; terrain: Terrain } {
  const terrain = new Terrain(SEED, DENSITY);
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
});
