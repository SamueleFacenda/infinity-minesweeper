import { describe, expect, it } from "vitest";
import { difficultyById } from "../../src/game/difficulty.js";
import type { Gate, SegmentRef } from "../../src/game/coords.js";
import {
  CHUNK_SIDE,
  gateBackChunk,
  gateCrossbarCells,
  gateEnterChunk,
  gateRunCells,
  isInteriorCell,
  isIntersectionCell,
  segmentKey,
} from "../../src/game/coords.js";
import {
  MIN_GATE_RUN,
  Seam,
  SEGMENT_LENGTH,
  sideGates,
} from "../../src/game/seam.js";

const INSANE = difficultyById("insane");
const EASY = difficultyById("easy");

function segments(seedLimit: number): SegmentRef[] {
  const found: SegmentRef[] = [];
  for (let i = -2; i < 3; i += 1) {
    for (let j = -2; j < 3; j += 1) {
      found.push({ orientation: "vertical", i, j });
      found.push({ orientation: "horizontal", i, j });
    }
  }
  return found.slice(0, seedLimit);
}

function isWellFormed(gate: Gate, seam: Seam): boolean {
  const run = gateRunCells(gate);
  if (run.length !== gate.length || gate.length < MIN_GATE_RUN) return false;
  if (gate.length > SEGMENT_LENGTH) return false;
  if (run.some((cell) => seam.mineAt(cell.x, cell.y))) return false;
  if (run.some((cell) => isIntersectionCell(cell.x, cell.y))) return false;
  const crossbars = gateCrossbarCells(gate);
  if (crossbars.length === 0) return false;
  if (crossbars.some((cell) => seam.mineAt(cell.x, cell.y))) return false;
  const positions = new Set(crossbars.map(positionOf(gate)));
  return run.every((cell) => {
    const position = positionOf(gate)(cell);
    return (
      positions.has(position) ||
      positions.has(position - 1) ||
      positions.has(position + 1)
    );
  });
}

function positionOf(gate: Gate) {
  return (cell: { x: number; y: number }): number =>
    gate.segment.orientation === "vertical" ? cell.y : cell.x;
}

describe("Seam", () => {
  it("places mines deterministically from the seed", () => {
    const first = new Seam(11, INSANE.density);
    const second = new Seam(11, INSANE.density);
    for (let index = 0; index < 200; index += 1) {
      const x = index * 3 - 30;
      const y = (index % 7) * 5 - 12;
      expect(first.mineAt(x, y)).toBe(second.mineAt(x, y));
    }
  });

  it("never mines an intersection and never mines outside the seam", () => {
    const seam = new Seam(4, INSANE.density);
    for (let x = -20; x < 40; x += 1) {
      for (let y = -20; y < 40; y += 1) {
        if (isIntersectionCell(x, y)) expect(seam.mineAt(x, y)).toBe(false);
        if (isInteriorCell(x, y)) expect(seam.mineAt(x, y)).toBe(false);
      }
    }
  });

  it("holds at least one gate per direction on every segment", () => {
    for (const difficulty of [EASY, INSANE]) {
      for (let seed = 0; seed < 12; seed += 1) {
        const seam = new Seam(seed * 977 + 13, difficulty.density);
        for (const segment of segments(20)) {
          const east = seam.gatesOfSegment(segment, 1);
          const west = seam.gatesOfSegment(segment, -1);
          expect(
            east.length,
            `${segmentKey(segment)} seed ${String(seed)}`,
          ).toBeGreaterThan(0);
          expect(west.length).toBeGreaterThan(0);
          for (const gate of [...east, ...west]) {
            expect(isWellFormed(gate, seam)).toBe(true);
            expect(gateEnterChunk(gate)).not.toEqual(gateBackChunk(gate));
          }
        }
      }
    }
  });

  it("gates a chunk side in both directions", () => {
    const seam = new Seam(5, INSANE.density);
    const chunk = { x: 1, y: -1 };
    for (const side of ["west", "east", "north", "south"] as const) {
      const { entering, leaving } = sideGates(seam, chunk, side);
      expect(entering.length).toBeGreaterThan(0);
      expect(leaving.length).toBeGreaterThan(0);
      for (const gate of entering) {
        expect(gateEnterChunk(gate)).toEqual(chunk);
      }
      for (const gate of leaving) {
        expect(gateEnterChunk(gate)).not.toEqual(chunk);
        expect(gateBackChunk(gate)).toEqual(chunk);
      }
    }
  });

  it("keeps gate runs inside segment rows", () => {
    const seam = new Seam(77, INSANE.density);
    for (const segment of segments(20)) {
      for (const direction of [1, -1] as const) {
        for (const gate of seam.gatesOfSegment(segment, direction)) {
          expect(gate.start).toBeGreaterThanOrEqual(0);
          expect(gate.start + gate.length).toBeLessThanOrEqual(CHUNK_SIDE);
        }
      }
    }
  });
});
