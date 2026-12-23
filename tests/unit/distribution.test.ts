import { describe, expect, it } from "vitest";
import { difficultyById } from "../../src/game/difficulty.js";
import {
  DENSITY_CAP,
  DENSITY_FLOOR,
  chunkDensity,
  sampleNormal,
} from "../../src/game/distribution.js";

describe("sampleNormal", () => {
  it("is deterministic for one draw", () => {
    expect(sampleNormal(7, 1, -2, 3)).toBe(sampleNormal(7, 1, -2, 3));
  });

  it("separates streams by coordinate", () => {
    expect(sampleNormal(7, 1, -2, 3)).not.toBe(sampleNormal(7, 2, -2, 3));
    expect(sampleNormal(7, 1, -2, 3)).not.toBe(sampleNormal(7, 1, -2, 4));
  });

  it("stays finite and roughly centred", () => {
    const draws: number[] = [];
    for (let index = 0; index < 4000; index += 1) {
      draws.push(sampleNormal(99, index % 37, Math.floor(index / 37), 0));
    }
    const mean = draws.reduce((a, b) => a + b, 0) / draws.length;
    expect(Math.abs(mean)).toBeLessThan(0.1);
    expect(draws.every((value) => Number.isFinite(value))).toBe(true);
  });
});

describe("chunkDensity", () => {
  it("keeps the compensated mean and the clamp bounds", () => {
    const insane = difficultyById("insane");
    const draws: number[] = [];
    for (let salt = 0; salt < 2000; salt += 1) {
      draws.push(chunkDensity(42, 1, -1, salt, insane));
    }
    const mean = draws.reduce((a, b) => a + b, 0) / draws.length;
    const compensatedMean = insane.density * 1.12; // DENSITY_COMPENSATION for insane
    expect(mean).toBeGreaterThan(compensatedMean - 0.03);
    expect(mean).toBeLessThan(compensatedMean + 0.03);
    expect(Math.min(...draws)).toBeGreaterThanOrEqual(DENSITY_FLOOR);
    expect(Math.max(...draws)).toBeLessThanOrEqual(DENSITY_CAP);
  });

  it("spreads densities across salts", () => {
    const medium = difficultyById("medium");
    const first = chunkDensity(5, 0, 0, 0, medium);
    const spread = new Set<number>();
    for (let salt = 0; salt < 50; salt += 1) {
      spread.add(chunkDensity(5, 0, 0, salt, medium));
    }
    expect(spread.size).toBeGreaterThan(20);
    expect(first).toBeGreaterThanOrEqual(DENSITY_FLOOR);
    expect(first).toBeLessThanOrEqual(DENSITY_CAP);
  });

  it("holds a sparse chunk above the floor", () => {
    const easy = difficultyById("easy");
    for (let salt = 0; salt < 500; salt += 1) {
      expect(chunkDensity(3, 2, 2, salt, easy)).toBeGreaterThanOrEqual(
        DENSITY_FLOOR,
      );
    }
  });
});
