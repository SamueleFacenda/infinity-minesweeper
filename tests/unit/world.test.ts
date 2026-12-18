import { describe, expect, it } from "vitest";
import {
  isIntersectionCell,
  isSeamCell,
  keyOf,
  neighborCoords,
  parseKey,
} from "../../src/game/coords.js";
import { SnapshotView } from "../../src/game/snapshot.js";
import { solve } from "../../src/game/solver.js";
import { World } from "../../src/game/world.js";

function borderMine(world: World): { x: number; y: number } | null {
  for (let x = -32; x <= 32; x += 1) {
    for (let y = -32; y <= 32; y += 1) {
      if (isIntersectionCell(x, y) || !isSeamCell(x, y)) continue;
      if (world.terrain.mineAt(x, y)) return { x, y };
    }
  }
  return null;
}

function innerMine(world: World): { x: number; y: number } | null {
  for (let x = -2; x <= 15; x += 1) {
    for (let y = -2; y <= 15; y += 1) {
      if (world.isRevealed(x, y) || world.isFlagged(x, y)) continue;
      if (world.terrain.mineAt(x, y)) return { x, y };
    }
  }
  return null;
}

const ZERO_AREA: readonly (readonly [number, number])[] = [
  [-1, -1],
  [0, -1],
  [1, -1],
  [-1, 0],
  [1, 0],
  [-1, 1],
  [0, 1],
  [1, 1],
];

describe("world", () => {
  it("opens the first click on a zero area", async () => {
    const world = new World(7, 0.12);
    await world.reveal(0, 0);
    expect(world.status).toBe("playing");
    expect(world.countAt(0, 0)).toBe(0);
    for (const [dx, dy] of ZERO_AREA) {
      expect(world.countAt(dx, dy)).toBe(0);
    }
    expect(world.revealedCount).toBeGreaterThanOrEqual(9);
  }, 20_000);

  it("never loses the first click, even on a seam cell", async () => {
    const world = new World(11, 0.15);
    const mine = borderMine(world);
    expect(mine).not.toBeNull();
    if (mine === null) return;
    await world.reveal(mine.x, mine.y);
    expect(world.status).toBe("playing");
    expect(world.revealedCount).toBeGreaterThan(0);
  }, 20_000);

  it("generates the neighbour a far seam cell reaches", async () => {
    const world = new World(3, 0.12);
    await world.reveal(15, 0);
    expect(world.status).toBe("playing");
    expect(world.terrain.hasChunk({ x: 0, y: 0 })).toBe(true);
    expect(world.terrain.hasChunk({ x: 1, y: 0 })).toBe(true);
  }, 20_000);

  it("ends the game honestly on a mine", async () => {
    const world = new World(5, 0.15);
    await world.reveal(0, 0);
    const mine = innerMine(world);
    expect(mine).not.toBeNull();
    if (mine === null) return;
    await world.reveal(mine.x, mine.y);
    expect(world.status).toBe("lost");
    expect(world.explodedAt).toEqual(mine);
    expect(world.isRevealed(mine.x, mine.y)).toBe(false);
  }, 20_000);

  it("replays identically for the same seed", async () => {
    const first = new World(0x5eed, 0.12);
    const second = new World(0x5eed, 0.12);
    await first.reveal(0, 0);
    await second.reveal(0, 0);
    await first.reveal(-9, 6);
    await second.reveal(-9, 6);
    expect([...first.revealedView]).toEqual([...second.revealedView]);
    expect(first.terrainTable()).toEqual(second.terrainTable());
  }, 20_000);

  it("answers isMine the same way the view does", async () => {
    const world = new World(13, 0.15);
    await world.reveal(2, 3);
    const view = new SnapshotView();
    view.update({
      status: world.status,
      explodedAt: world.explodedAt,
      revealed: world.revealedView,
      flags: world.flagView,
      lastRevealed: [],
      lastFlagged: [],
      certainMove: false,
      guessCells: [],
      terrain: world.terrainTable(),
    });
    for (let x = -40; x <= 40; x += 1) {
      for (let y = -40; y <= 40; y += 1) {
        expect(view.isMine(x, y)).toBe(world.terrain.mineAt(x, y));
      }
    }
  }, 20_000);

  it("chords the unknowns of a satisfied number", async () => {
    const world = new World(17, 0.12);
    await world.reveal(0, 0);
    const { mines } = solve(world.revealedView);
    const target = numberWhoseMinesAreAll(world, mines, false);
    expect(target).not.toBeNull();
    if (target === null) return;
    for (const mine of target.mines) world.toggleFlag(mine.x, mine.y);
    const before = world.revealedCount;
    await world.chord(target.cell.x, target.cell.y);
    expect(world.status).toBe("playing");
    expect(world.revealedCount).toBeGreaterThan(before);
  }, 20_000);

  it("auto-fills flags when the count leaves only mines", async () => {
    const world = new World(19, 0.12);
    await world.reveal(0, 0);
    const { mines } = solve(world.revealedView);
    const target = numberWhoseMinesAreAll(world, mines, true);
    expect(target).not.toBeNull();
    if (target === null) return;
    for (const mine of target.mines.slice(1)) {
      world.toggleFlag(mine.x, mine.y);
    }
    await world.chord(target.cell.x, target.cell.y);
    const first = target.mines[0];
    if (first === undefined) return;
    expect(world.isFlagged(first.x, first.y)).toBe(true);
  }, 20_000);

  it("holds a hint that is never a mine", async () => {
    const world = new World(23, 0.12);
    await world.reveal(0, 0);
    const hint = world.hint();
    expect(hint).not.toBeNull();
    if (hint === null) return;
    expect(world.isRevealed(hint.x, hint.y)).toBe(false);
    expect(world.terrain.mineAt(hint.x, hint.y)).toBe(false);
  }, 20_000);

  it("offers no free cell on an empty board", async () => {
    const world = new World(29, 0.12);
    expect(await world.free()).toBeNull();
  });

  it("keeps its terrain table to the generated chunks", async () => {
    const world = new World(31, 0.12);
    await world.reveal(0, 0);
    const table = world.terrainTable();
    for (const [chunkKey] of table.chunks) {
      const { x, y } = parseKey(chunkKey);
      expect(world.terrain.hasChunk({ x, y })).toBe(true);
    }
    expect(table.seed).toBe(31);
    expect(table.density).toBe(0.12);
    expect(table.pinnedSafe.size).toBe(25);
  }, 20_000);

  it("plays its certain moves without a guess", async () => {
    const world = new World(37, 0.12);
    await world.reveal(0, 0);
    for (let step = 0; step < 60; step += 1) {
      const hint = world.hint();
      if (hint === null) break;
      expect(world.terrain.mineAt(hint.x, hint.y)).toBe(false);
      await world.reveal(hint.x, hint.y);
    }
    expect(world.status).toBe("playing");
    expect(world.revealedCount).toBeGreaterThan(25);
  }, 20_000);
});

function numberWhoseMinesAreAll(
  world: World,
  mines: ReadonlySet<string>,
  complete: boolean,
): {
  cell: { x: number; y: number };
  mines: { x: number; y: number }[];
} | null {
  for (const [key, count] of world.revealedView) {
    if (count === 0) continue;
    const cell = parseKey(key);
    const around: { x: number; y: number }[] = [];
    for (const [nx, ny] of neighborCoords(cell.x, cell.y)) {
      if (world.isRevealed(nx, ny) || world.isFlagged(nx, ny)) continue;
      around.push({ x: nx, y: ny });
    }
    const found = around.filter((mine) => mines.has(keyOf(mine.x, mine.y)));
    if (found.length !== count || found.length === 0) continue;
    if (complete && found.length === around.length) {
      return { cell, mines: found };
    }
    if (!complete && found.length < around.length) {
      return { cell, mines: found };
    }
  }
  return null;
}
