import type { Difficulty } from "./difficulty.js";
import { hashUniform } from "./rng.js";

// why: a normal draw around the tier density keeps the settled mine
// fraction on the difficulty while the cap stops a tail chunk from
// turning a frontier into a wall; the floor keeps sparse chunks sparse
// but never empty. The spread is wide enough that the deep tiers, whose
// nominal density leaves no fully deducible chunk, still draw ground a
// player can chew through
export const DENSITY_SIGMA_RATIO = 0.35;

export const DENSITY_FLOOR = 0.04;

export const DENSITY_CAP = 0.5;

const DENSITY_DOMAIN = 0x11;

export function sampleNormal(
  seed: number,
  x: number,
  y: number,
  z: number,
): number {
  const first = Math.max(
    hashUniform(seed, DENSITY_DOMAIN, x, y, z * 2),
    Number.EPSILON,
  );
  const second = hashUniform(seed, DENSITY_DOMAIN, x, y, z * 2 + 1);
  return Math.sqrt(-2 * Math.log(first)) * Math.cos(2 * Math.PI * second);
}

export function chunkDensity(
  seed: number,
  chunkX: number,
  chunkY: number,
  salt: number,
  difficulty: Difficulty,
): number {
  const mean = difficulty.density;
  const deviation = mean * DENSITY_SIGMA_RATIO;
  const drawn = mean + deviation * sampleNormal(seed, chunkX, chunkY, salt);
  return Math.min(DENSITY_CAP, Math.max(DENSITY_FLOOR, drawn));
}
