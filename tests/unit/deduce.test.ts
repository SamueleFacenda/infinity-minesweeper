import { describe, expect, it } from "vitest";
import {
  CHUNK_SIDE,
  keyOf,
  neighborCoords,
  parseKey,
} from "../../src/game/coords.js";
import type { Cell, ChunkCoords, Gate } from "../../src/game/coords.js";
import { gateCrossbarCells, gateRunCells } from "../../src/game/coords.js";
import {
  MINE,
  SAFE,
  SAFE_UNVALUED,
  UNKNOWN,
  Deduction,
  WindowLayout,
} from "../../src/game/deduce.js";
import type { WindowSpec } from "../../src/game/deduce.js";
import { Seam, sideGates } from "../../src/game/seam.js";
import { solve } from "../../src/game/solver.js";

const DENSITY = 0.2;

const NEIGHBORS = {
  west: { salt: 11, density: 0.2 },
  east: { salt: 12, density: 0.2 },
  north: { salt: 13, density: 0.2 },
  south: { salt: 14, density: 0.2 },
};

function specFor(
  seed: number,
  chunk: ChunkCoords = { x: 0, y: 0 },
  salt = 0,
): WindowSpec {
  return {
    chunk,
    salt,
    density: DENSITY,
    seed,
    seam: new Seam(seed, DENSITY),
    west: NEIGHBORS.west,
    east: NEIGHBORS.east,
    north: NEIGHBORS.north,
    south: NEIGHBORS.south,
  };
}

function gateCellsOf(gate: Gate): Cell[] {
  return [...gateRunCells(gate), ...gateCrossbarCells(gate)];
}

function knownSetFor(spec: WindowSpec): Cell[] {
  const cells: Cell[] = [];
  for (const side of ["west", "east", "north", "south"] as const) {
    for (const gate of sideGates(spec.seam, spec.chunk, side).entering) {
      cells.push(...gateCellsOf(gate));
    }
  }
  return cells;
}

function marksOver(
  layout: WindowLayout,
  deduction: Deduction,
): Map<string, number> {
  const found = new Map<string, number>();
  for (let ly = -2; ly <= 15; ly += 1) {
    for (let lx = -2; lx <= 15; lx += 1) {
      const mark = deduction.markAtLocal(lx, ly);
      if (mark === UNKNOWN) continue;
      found.set(keyOf(layout.originX + lx, layout.originY + ly), mark);
    }
  }
  return found;
}

function revealedMapOf(
  layout: WindowLayout,
  cells: readonly Cell[],
): Map<string, number> {
  const revealed = new Map<string, number>();
  for (const cell of cells) {
    const [lx, ly] = layout.localOf(cell.x, cell.y);
    revealed.set(keyOf(cell.x, cell.y), layout.valueAtLocal(lx, ly));
  }
  return revealed;
}

function deduceFrom(layout: WindowLayout, cells: readonly Cell[]): Deduction {
  const deduction = new Deduction(layout);
  for (const cell of cells) {
    const [lx, ly] = layout.localOf(cell.x, cell.y);
    deduction.revealLocal(lx, ly);
  }
  deduction.run();
  return deduction;
}

function isRequiredLocal(lx: number, ly: number): boolean {
  if (lx < -1 || lx > CHUNK_SIDE || ly < -1 || ly > CHUNK_SIDE) return false;
  const corner =
    (lx === -1 || lx === CHUNK_SIDE) && (ly === -1 || ly === CHUNK_SIDE);
  return !corner;
}

describe("Deduction closure", () => {
  it("opens the neighbors of a revealed zero", () => {
    const layout = new WindowLayout(specFor(3));
    if (layout.valueAtLocal(0, 0) !== 0) return;
    const deduction = deduceFrom(layout, [
      { x: layout.originX, y: layout.originY },
    ]);
    const steps: readonly (readonly [number, number])[] = [
      [-1, -1],
      [0, -1],
      [1, -1],
      [-1, 0],
      [1, 0],
      [-1, 1],
      [0, 1],
      [1, 1],
    ];
    for (const [dx, dy] of steps) {
      expect(deduction.markAtLocal(dx, dy)).toBe(SAFE);
    }
  });

  it("marks the last unknown of a saturated number as a mine", () => {
    const layout = new WindowLayout(specFor(9));
    const anchor = { x: layout.originX + 2, y: layout.originY + 2 };
    const [ax, ay] = layout.localOf(anchor.x, anchor.y);
    const value = layout.valueAtLocal(ax, ay);
    if (value < 1 || value > 7) return;
    const known: Cell[] = [anchor];
    for (const [nx, ny] of neighborCoords(ax, ay)) {
      if (layout.mineAtLocal(nx, ny)) continue;
      known.push({ x: layout.originX + nx, y: layout.originY + ny });
    }
    const deduction = deduceFrom(layout, known);
    let mines = 0;
    for (const [nx, ny] of neighborCoords(ax, ay)) {
      if (deduction.markAtLocal(nx, ny) === MINE) mines += 1;
    }
    expect(mines).toBe(value);
  });

  it("is deterministic for one known set", () => {
    const spec = specFor(21);
    const known = knownSetFor(spec);
    const first = marksOver(
      new WindowLayout(spec),
      deduceFrom(new WindowLayout(spec), known),
    );
    const second = marksOver(
      new WindowLayout(spec),
      deduceFrom(new WindowLayout(spec), known),
    );
    expect(first).toEqual(second);
  });

  it("treats a corner intersection as resolved by construction", () => {
    const layout = new WindowLayout(specFor(4));
    const deduction = deduceFrom(layout, knownSetFor(specFor(4)));
    if (!deduction.isComplete()) return;
    expect(deduction.markAtLocal(-1, -1)).toBe(UNKNOWN);
  });
});

describe("gate theorem", () => {
  it("forces every gate run once the back chunk side is solved", () => {
    for (let seed = 1; seed <= 6; seed += 1) {
      const spec = specFor(seed * 31 + 5);
      const layout = new WindowLayout(spec);
      const { entering } = sideGates(spec.seam, spec.chunk, "west");
      expect(entering.length).toBeGreaterThan(0);
      const deduction = new Deduction(layout);
      for (let position = 0; position < 14; position += 1) {
        for (const lx of [-3, -2]) {
          if (layout.mineAtLocal(lx, position))
            deduction.markMineLocal(lx, position);
          else deduction.revealLocal(lx, position);
        }
      }
      deduction.run();
      for (const gate of entering) {
        for (const cell of gateRunCells(gate)) {
          const [lx, ly] = layout.localOf(cell.x, cell.y);
          expect(
            deduction.markAtLocal(lx, ly),
            `seed ${String(seed)} cell ${String(cell.x)},${String(cell.y)}`,
          ).toBe(SAFE);
        }
      }
    }
  });
});

describe("soundness against the reference solver", () => {
  it("never contradicts solve() on a cell the reference resolved", () => {
    for (let seed = 0; seed < 8; seed += 1) {
      const spec = specFor(seed * 17 + 3);
      const layout = new WindowLayout(spec);
      const known = knownSetFor(spec);
      const deduction = deduceFrom(layout, known);
      const reference = solve(revealedMapOf(layout, known));
      for (const [key, mark] of marksOver(layout, deduction)) {
        if (mark === MINE && reference.safe.has(key)) {
          throw new Error(
            `disagreement at ${key}: engine mine, reference safe`,
          );
        }
        if (
          (mark === SAFE || mark === SAFE_UNVALUED) &&
          reference.mines.has(key)
        ) {
          throw new Error(
            `disagreement at ${key}: engine safe, reference mine`,
          );
        }
      }
    }
  });

  it("resolves everything solve() resolves inside the region", () => {
    for (let seed = 0; seed < 8; seed += 1) {
      const spec = specFor(seed * 17 + 3);
      const layout = new WindowLayout(spec);
      const known = knownSetFor(spec);
      const deduction = deduceFrom(layout, known);
      const reference = solve(revealedMapOf(layout, known));
      for (const key of [...reference.safe, ...reference.mines]) {
        const cell = parseKey(key);
        const [lx, ly] = layout.localOf(cell.x, cell.y);
        if (!isRequiredLocal(lx, ly)) continue;
        expect(deduction.markAtLocal(lx, ly), key).not.toBe(UNKNOWN);
      }
    }
  });

  it("never marks a true mine as safe", () => {
    const spec = specFor(101);
    const layout = new WindowLayout(spec);
    const deduction = deduceFrom(layout, knownSetFor(spec));
    for (let ly = -1; ly <= 14; ly += 1) {
      for (let lx = -1; lx <= 14; lx += 1) {
        const mark = deduction.markAtLocal(lx, ly);
        if (mark === MINE) expect(layout.mineAtLocal(lx, ly)).toBe(true);
        if (mark === SAFE || mark === SAFE_UNVALUED) {
          expect(
            layout.mineAtLocal(lx, ly),
            `cell ${String(lx)},${String(ly)} mark ${String(mark)}`,
          ).toBe(false);
        }
      }
    }
  });
});
