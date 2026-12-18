import { describe, expect, it } from "vitest";
import { DIFFICULTIES, difficultyById } from "../../src/game/difficulty.js";
import type { Cell } from "../../src/game/coords.js";
import { gateKey } from "../../src/game/coords.js";
import type {
  ChunkOutcome,
  GenerationContext,
} from "../../src/game/chunkgen.js";
import {
  MIN_CANDIDATE_SALTS,
  chooseChunk,
  diagnoseChunk,
  scanSalts,
  validateChunk,
} from "../../src/game/chunkgen.js";
import { Seam, sideGates } from "../../src/game/seam.js";

const SOLVED_SIDE = { salt: 3, density: 0.2, necessaryIncoming: [] };

function contextFor(
  seed: number,
  density: number,
  withSide = false,
): GenerationContext {
  const chunk = { x: (seed % 7) - 3, y: Math.floor(seed / 7) - 3 };
  const center: Cell = { x: chunk.x * 16 + 7, y: chunk.y * 16 + 7 };
  return {
    seed,
    difficulty: { id: "probe", label: "Probe", density },
    chunk,
    seam: new Seam(seed, density),
    west: withSide ? SOLVED_SIDE : undefined,
    artificialCenter: center,
  };
}

// why: the deep tiers draw mostly dense ground, so their salt search
// walks for hundreds of salts before a deducible chunk turns up, which
// the world simulation benchmark measures instead of a unit test
const TIER_SALT_CAPS: Readonly<Record<string, number>> = {
  easy: 32,
  medium: 32,
  hard: 64,
  expert: 64,
};

const BENCHMARK_TIERS: readonly string[] = ["evil", "insane"];

function firstOutcome(
  context: GenerationContext,
  cap: number,
): ChunkOutcome | null {
  for (let start = 0; start < cap; start += 8) {
    const batch = scanSalts(context, start, Math.min(8, cap - start));
    const best = chooseChunk(batch.candidates);
    if (best !== null) return best;
  }
  return null;
}

describe("chunk generation", () => {
  it("finds a valid chunk at the shallow tiers with one solved side", () => {
    for (const difficulty of DIFFICULTIES) {
      if (BENCHMARK_TIERS.includes(difficulty.id)) continue;
      const cap = TIER_SALT_CAPS[difficulty.id] ?? 64;
      let found = 0;
      for (let seed = 0; seed < 4; seed += 1) {
        const context = contextFor(seed * 977 + 13, difficulty.density, true);
        if (firstOutcome(context, cap) !== null) found += 1;
      }
      expect(found, difficulty.id).toBe(4);
    }
  }, 120_000);

  it("still opens deep-tier ground given enough salts", () => {
    for (const difficulty of DIFFICULTIES) {
      if (!BENCHMARK_TIERS.includes(difficulty.id)) continue;
      const base = contextFor(977 + 13, difficulty.density, true);
      const found = firstOutcome(base, 200);
      expect(found, difficulty.id).not.toBeNull();
    }
  }, 120_000);

  it("opens a first chunk at the easy tier", () => {
    const difficulty = difficultyById("easy");
    for (let seed = 0; seed < 4; seed += 1) {
      const context = contextFor(seed * 31 + 5, difficulty.density);
      const batch = scanSalts(context, 0, MIN_CANDIDATE_SALTS);
      expect(
        chooseChunk(batch.candidates),
        `seed ${String(seed)}`,
      ).not.toBeNull();
    }
  }, 60_000);

  it("is deterministic for one context and salt", () => {
    const context = contextFor(11, difficultyById("medium").density, true);
    const first = validateChunk(context, 2);
    const second = validateChunk(context, 2);
    expect(first?.salt).toBe(second?.salt);
    expect(first?.score).toBe(second?.score);
    expect(first?.density).toBe(second?.density);
  });

  it("prefers more partial exits, then exit sides, then the lower salt", () => {
    const base = {
      salt: 0,
      density: 0.3,
      score: 2,
      exitSides: 2,
      reachableLeaving: [],
    };
    expect(
      chooseChunk([
        { ...base, salt: 5 },
        { ...base, salt: 1, score: 4 },
        { ...base, salt: 2, score: 4, exitSides: 3 },
      ])?.salt,
    ).toBe(2);
    expect(chooseChunk([{ ...base, salt: 7, score: 4 }])?.salt).toBe(7);
    expect(chooseChunk([])).toBeNull();
  });

  it("rejects a chunk whose solved neighbor needs a gate it cannot open", () => {
    const difficulty = difficultyById("medium");
    for (let seed = 0; seed < 8; seed += 1) {
      const base = contextFor(seed * 977 + 13, difficulty.density, true);
      const outcome = firstOutcome(base, 64);
      if (outcome === null) continue;
      const reachable = new Set(outcome.reachableLeaving.map(gateKey));
      const missed = sideGates(base.seam, base.chunk, "west").leaving.filter(
        (gate) => !reachable.has(gateKey(gate)),
      );
      if (missed.length === 0) continue;
      const demanding: GenerationContext = {
        ...base,
        west: { salt: 3, density: 0.2, necessaryIncoming: missed.slice(0, 1) },
      };
      expect(validateChunk(demanding, outcome.salt)).toBeNull();
      return;
    }
  });

  it("accepts a chunk whose solved neighbor needs a gate it opens", () => {
    const difficulty = difficultyById("medium");
    for (let seed = 0; seed < 8; seed += 1) {
      const base = contextFor(seed * 977 + 13, difficulty.density, true);
      const outcome = firstOutcome(base, 64);
      if (outcome === null || outcome.reachableLeaving.length === 0) continue;
      const demanding: GenerationContext = {
        ...base,
        west: {
          salt: 3,
          density: 0.2,
          necessaryIncoming: outcome.reachableLeaving.slice(0, 1),
        },
      };
      expect(validateChunk(demanding, outcome.salt)).not.toBeNull();
      return;
    }
  });

  it("reports why a salt fails", () => {
    const context = contextFor(3, difficultyById("easy").density);
    const diagnosis = diagnoseChunk(context, 0);
    expect(
      diagnosis.complete || diagnosis.exitsFound < diagnosis.exitsNeeded,
    ).toBe(true);
  });
});

describe("gate openings", () => {
  it("gates every side of a chunk in both directions", () => {
    const seam = new Seam(9, difficultyById("medium").density);
    const chunk = { x: (9 % 7) - 3, y: Math.floor(9 / 7) - 3 };
    for (const side of ["west", "east", "north", "south"] as const) {
      const { entering, leaving } = sideGates(seam, chunk, side);
      expect(entering.length, side).toBeGreaterThan(0);
      expect(leaving.length, side).toBeGreaterThan(0);
    }
  });
});
