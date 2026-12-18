import type { Cell } from "../../src/game/coords.js";
import { parseKey } from "../../src/game/coords.js";
import { solve } from "../../src/game/solver.js";
import type { World } from "../../src/game/world.js";

export interface BotOutcome {
  readonly revealed: number;
  readonly chunks: number;
  readonly rounds: number;
  readonly stalled: boolean;
  readonly stalledNear: readonly Cell[];
}

// why: a player who never guesses. Each round reveals every cell the
// visible board proves safe and lets the flood do the rest. A run that
// stalls found a world that demanded a guess, which the generation
// rules exist to prevent; the cells reported are where it stalled.
export async function playByDeduction(
  world: World,
  rounds: number,
): Promise<BotOutcome> {
  let played = 0;
  let stalled = false;
  let stalledNear: readonly Cell[] = [];
  for (
    let round = 0;
    world.status === "playing" && round < rounds;
    round += 1
  ) {
    const safe = [...solve(world.revealedView).safe].map((key) =>
      parseKey(key),
    );
    if (safe.length === 0) {
      stalled = true;
      stalledNear = world.deductionState().guessCells.slice(0, 5);
      break;
    }
    await world.revealCells(safe);
    played = round + 1;
  }
  return {
    revealed: world.revealedCount,
    chunks: world.terrainTable().chunks.size,
    rounds: played,
    stalled,
    stalledNear,
  };
}
