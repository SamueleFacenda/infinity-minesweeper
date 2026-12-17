import { describe, expect, it } from "vitest";
import {
  CHUNK_SIDE,
  CHUNK_STRIDE,
  chunkCoordsOf,
  chunkIndexOf,
  gateBackChunk,
  gateCrossbarCells,
  gateEnterChunk,
  gateRunCells,
  isInteriorCell,
  isIntersectionCell,
  isSeamCell,
  offsetInChunk,
  oppositeSide,
  segmentCell,
  sideEnterDirection,
  sideSegment,
  SIDES,
} from "../../src/game/coords.js";
import type { Gate, SegmentRef } from "../../src/game/coords.js";

function gateOf(
  orientation: "vertical" | "horizontal",
  i: number,
  j: number,
  direction: 1 | -1,
  start: number,
  length: number,
): Gate {
  return {
    segment: { orientation, i, j },
    direction,
    start,
    length,
    crossbars: [],
  };
}

describe("chunk geometry", () => {
  it("splits the stride into a chunk side and a two-wide seam", () => {
    expect(CHUNK_SIDE).toBe(14);
    expect(CHUNK_STRIDE).toBe(16);
  });

  it("classifies interior, seam and intersection cells", () => {
    expect(isInteriorCell(0, 0)).toBe(true);
    expect(isInteriorCell(13, 13)).toBe(true);
    expect(isSeamCell(14, 0)).toBe(true);
    expect(isSeamCell(15, 7)).toBe(true);
    expect(isSeamCell(7, 15)).toBe(true);
    expect(isIntersectionCell(14, 14)).toBe(true);
    expect(isIntersectionCell(15, 15)).toBe(true);
    expect(isSeamCell(15, 0)).toBe(true);
    expect(isIntersectionCell(15, 0)).toBe(false);
    expect(isSeamCell(0, 14)).toBe(true);
  });

  it("maps coordinates to chunk indices and offsets", () => {
    expect(chunkIndexOf(0)).toBe(0);
    expect(chunkIndexOf(13)).toBe(0);
    expect(chunkIndexOf(14)).toBe(0);
    expect(chunkIndexOf(15)).toBe(0);
    expect(chunkIndexOf(16)).toBe(1);
    expect(chunkIndexOf(-1)).toBe(-1);
    expect(chunkIndexOf(-2)).toBe(-1);
    expect(offsetInChunk(15)).toBe(15);
    expect(offsetInChunk(-1)).toBe(15);
    expect(chunkCoordsOf(31, -17)).toEqual({ x: 1, y: -2 });
  });

  it("covers every side with a segment and an entering direction", () => {
    const chunk = { x: 3, y: -2 };
    expect(sideSegment(chunk, "west")).toEqual({
      orientation: "vertical",
      i: 2,
      j: -2,
    });
    expect(sideSegment(chunk, "east")).toEqual({
      orientation: "vertical",
      i: 3,
      j: -2,
    });
    expect(sideSegment(chunk, "north")).toEqual({
      orientation: "horizontal",
      i: 3,
      j: -3,
    });
    expect(sideSegment(chunk, "south")).toEqual({
      orientation: "horizontal",
      i: 3,
      j: -2,
    });
    expect(sideEnterDirection("west")).toBe(1);
    expect(sideEnterDirection("east")).toBe(-1);
    expect(sideEnterDirection("north")).toBe(1);
    expect(sideEnterDirection("south")).toBe(-1);
    expect(new Set(SIDES.map(oppositeSide))).toEqual(
      new Set(["east", "west", "south", "north"]),
    );
  });
});

describe("gate geometry", () => {
  it("puts the run in the entering side's layer", () => {
    const entering = gateOf("vertical", 2, 5, 1, 4, 3);
    const run = gateRunCells(entering);
    expect(run.map((cell) => cell.x)).toEqual([47, 47, 47]);
    expect(run.map((cell) => cell.y)).toEqual([84, 85, 86]);
    expect(gateEnterChunk(entering)).toEqual({ x: 3, y: 5 });
    expect(gateBackChunk(entering)).toEqual({ x: 2, y: 5 });
  });

  it("reads the leaving direction as entering the neighbor", () => {
    const leaving = gateOf("vertical", 2, 5, -1, 0, 5);
    expect(gateRunLayerCells(leaving)).toEqual([46, 46, 46, 46, 46]);
    expect(gateEnterChunk(leaving)).toEqual({ x: 2, y: 5 });
    expect(gateBackChunk(leaving)).toEqual({ x: 3, y: 5 });
  });

  it("transposes horizontal segments", () => {
    const horizontal = gateOf("horizontal", 1, 2, 1, 3, 3);
    const run = gateRunCells(horizontal);
    expect(run.map((cell) => cell.x)).toEqual([19, 20, 21]);
    expect(run.map((cell) => cell.y)).toEqual([47, 47, 47]);
    expect(gateEnterChunk(horizontal)).toEqual({ x: 1, y: 3 });
    expect(gateBackChunk(horizontal)).toEqual({ x: 1, y: 2 });
  });

  it("places crossbars in the opposite layer", () => {
    const segment: SegmentRef = { orientation: "vertical", i: 0, j: 0 };
    const withCrossbars: Gate = {
      ...gateOf("vertical", 0, 0, 1, 3, 3),
      crossbars: [3, 4],
    };
    const cells = gateCrossbarCells(withCrossbars);
    expect(cells).toEqual([
      { x: 14, y: 3 },
      { x: 14, y: 4 },
    ]);
    expect(segmentCell(segment, 1, 0)).toEqual({ x: 15, y: 0 });
    expect(segmentCell(segment, 0, 0)).toEqual({ x: 14, y: 0 });
  });
});

function gateRunLayerCells(gate: Gate): number[] {
  return gateRunCells(gate).map((cell) => cell.x);
}
