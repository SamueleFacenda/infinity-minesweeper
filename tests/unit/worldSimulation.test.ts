import { describe, expect, it } from "vitest";

import { difficultyById } from "../../src/game/difficulty.js";
import type { Difficulty } from "../../src/game/difficulty.js";
import { World } from "../../src/game/world.js";
import { playByDeduction } from "../helpers/deductionBot.js";

// why: the soak switches come from the runner's environment, which the
// test tsconfig has no node types to name, so they are read off the
// global. SOAK_TIER narrows a soak to one difficulty, so a dense tier
// can be walked alone without paying for the others
const RUNNER_ENV = (
  globalThis as { process?: { env?: Record<string, string | undefined> } }
).process?.env;
const SOAK = RUNNER_ENV?.SOAK === "1";
const SOAK_TIER = RUNNER_ENV?.SOAK_TIER;
const SEEDS: readonly number[] = SOAK ? [11] : [11, 2027];
const ROUNDS = SOAK ? 6 : 12;
const TARGET_CELLS = SOAK ? 150 : 260;
const TARGET_CHUNKS = SOAK ? 4 : 6;

function difficultyByName(ids: readonly string[]): readonly Difficulty[] {
  return ids.map((id) => difficultyById(id));
}

// why: each round floods a round's worth of chunks, so the default suite
// covers the quick tiers and the soak spends its budget on the dense
// ones, where acceptance — and with it the stall risk — concentrates.
// A dense chunk costs tens of seconds to validate in process, so the
// soak keeps one seed and a short expansion and still walks several
// chunks through their gates.
function simulated(difficulties: readonly Difficulty[]): readonly Difficulty[] {
  if (!SOAK) return difficulties.filter((d) => d.density <= 0.2);
  if (SOAK_TIER !== undefined) {
    return difficulties.filter((d) => d.id === SOAK_TIER);
  }
  return difficulties.filter((d) => d.density > 0.2);
}

function stallReport(outcome: {
  readonly stalled: boolean;
  readonly stalledNear: readonly { x: number; y: number }[];
  readonly revealed: number;
}): string {
  const cells = outcome.stalledNear
    .map((c) => `(${String(c.x)},${String(c.y)})`)
    .join(" ");
  return `stalled at ${String(outcome.revealed)} revealed cells near ${cells}`;
}

async function runSimulation(difficulty: Difficulty, seed: number) {
  const world = new World(seed, difficulty.density);
  await world.reveal(0, 0);
  const outcome = await playByDeduction(world, ROUNDS);
  expect(world.status, "a deduced reveal hit a mine").toBe("playing");
  expect(outcome.stalled, stallReport(outcome)).toBe(false);
  expect(outcome.revealed).toBeGreaterThanOrEqual(TARGET_CELLS);
  expect(outcome.chunks).toBeGreaterThanOrEqual(TARGET_CHUNKS);
}

// why: dense tiers spend seconds per chunk on the salt search, so the
// soak budget is minutes per test rather than the default's ten.
const TIMEOUT = SOAK ? 1_800_000 : 600_000;

describe("world simulation", () => {
  for (const difficulty of simulated(
    difficultyByName(["easy", "medium", "hard", "expert", "evil", "insane"]),
  )) {
    for (const seed of SEEDS) {
      it(
        `stays solvable by deduction alone on ${difficulty.id} (seed ${String(seed)})`,
        async () => {
          await runSimulation(difficulty, seed);
        },
        TIMEOUT,
      );
    }
  }
});
