import { describe, expect, it } from "vitest";
import { parseKey } from "../../src/game/coords.js";
import { solve } from "../../src/game/solver.js";
import { World } from "../../src/game/world.js";

describe("solve", () => {
  it("returns nothing on an empty board", () => {
    const result = solve(new Map());
    expect(result.safe.size).toBe(0);
    expect(result.mines.size).toBe(0);
  });

  it("forces nothing from a lone number with many unknowns", () => {
    const revealed = new Map([["0,0", 1]]);
    const result = solve(revealed);
    expect(result.safe.size).toBe(0);
    expect(result.mines.size).toBe(0);
  });

  it("is sound against real generated world states", async () => {
    const world = new World(0x5eed01, 0.15);
    await world.reveal(0, 0);
    for (let step = 0; step < 40; step += 1) {
      const result = solve(world.revealedView);
      for (const key of result.safe) {
        const { x, y } = parseKey(key);
        expect(world.terrain.mineAt(x, y)).toBe(false);
      }
      for (const key of result.mines) {
        const { x, y } = parseKey(key);
        expect(world.terrain.mineAt(x, y)).toBe(true);
      }
      const hint = world.hint();
      if (hint === null) break;
      await world.reveal(hint.x, hint.y);
    }
  }, 20_000);

  it("is deterministic for identical states", async () => {
    const world = new World(0x5eed02, 0.14);
    await world.reveal(3, -2);
    const first = solve(world.revealedView);
    const second = solve(world.revealedView);
    expect([...first.safe]).toEqual([...second.safe]);
    expect([...first.mines]).toEqual([...second.mines]);
  }, 20_000);
});
