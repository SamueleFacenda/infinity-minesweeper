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

// why: selection bias — chunks with lower drawn densities are more
// likely to pass validation (fewer mines = more solvable), so the
// settled mine fraction drifts below nominal. Compensation factors
// (empirically tuned) scale the mean up so the *accepted* density
// matches the nominal difficulty.
const DENSITY_COMPENSATION: ReadonlyMap<string, number> = new Map([
  ["easy", 1.15],
  ["medium", 1.19],
  ["hard", 1.2],
  ["expert", 1.2],
  ["evil", 1.21],
  ["insane", 1.12],
]);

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
  const compensation = DENSITY_COMPENSATION.get(difficulty.id) ?? 1.0;
  const mean = difficulty.density * compensation;
  const deviation = mean * DENSITY_SIGMA_RATIO;
  const drawn = mean + deviation * sampleNormal(seed, chunkX, chunkY, salt);
  return Math.min(DENSITY_CAP, Math.max(DENSITY_FLOOR, drawn));
}
