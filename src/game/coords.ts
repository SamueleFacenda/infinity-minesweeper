export const CHUNK_SIDE = 14;

export const SEAM_WIDTH = 2;

export const CHUNK_STRIDE = CHUNK_SIDE + SEAM_WIDTH;

const NEIGHBOR_OFFSETS: readonly (readonly [number, number])[] = [
  [-1, -1],
  [0, -1],
  [1, -1],
  [-1, 0],
  [1, 0],
  [-1, 1],
  [0, 1],
  [1, 1],
];

export interface Cell {
  x: number;
  y: number;
}

export interface ChunkCoords {
  readonly x: number;
  readonly y: number;
}

export type SegmentOrientation = "vertical" | "horizontal";

// One 2-wide run of seam between two chunk corners. A vertical segment
// fills the columns beside chunk column i; a horizontal segment fills
// the rows beside chunk row j.
export interface SegmentRef {
  readonly orientation: SegmentOrientation;
  readonly i: number;
  readonly j: number;
}

// The two seam layers of a segment, ordered from the chunk on the
// negative side toward the chunk on the positive side.
export type SegmentLayer = 0 | 1;

// +1 walks from layer 0 toward layer 1 along the segment axis.
export type SegmentDirection = 1 | -1;

// A T-shaped gate: a run of number cells in one layer, each within one
// position of a number crossbar in the other layer.
export interface Gate {
  readonly segment: SegmentRef;
  readonly direction: SegmentDirection;
  readonly start: number;
  readonly length: number;
  readonly crossbars: readonly number[];
}

export function keyOf(x: number, y: number): string {
  return `${String(x)},${String(y)}`;
}

export function parseKey(key: string): Cell {
  const sep = key.indexOf(",");
  return { x: Number(key.slice(0, sep)), y: Number(key.slice(sep + 1)) };
}

export function neighborCoords(x: number, y: number): [number, number][] {
  return NEIGHBOR_OFFSETS.map(
    ([dx, dy]) => [x + dx, y + dy] as [number, number],
  );
}

export function chunkIndexOf(value: number): number {
  return Math.floor(value / CHUNK_STRIDE);
}

export function offsetInChunk(value: number): number {
  return value - chunkIndexOf(value) * CHUNK_STRIDE;
}

export function isSeamOffset(offset: number): boolean {
  return offset >= CHUNK_SIDE;
}

export function chunkCoordsOf(x: number, y: number): ChunkCoords {
  return { x: chunkIndexOf(x), y: chunkIndexOf(y) };
}

export function chunkKeyOf(x: number, y: number): string {
  return keyOf(chunkIndexOf(x), chunkIndexOf(y));
}

export function isInteriorCell(x: number, y: number): boolean {
  return !isSeamOffset(offsetInChunk(x)) && !isSeamOffset(offsetInChunk(y));
}

// Cells where a vertical and a horizontal seam run cross. They carry no
// mine by construction, so a player can always open a corner.
export function isIntersectionCell(x: number, y: number): boolean {
  return isSeamOffset(offsetInChunk(x)) && isSeamOffset(offsetInChunk(y));
}

export function isSeamCell(x: number, y: number): boolean {
  return !isInteriorCell(x, y);
}

export function chunkOriginX(chunkX: number): number {
  return chunkX * CHUNK_STRIDE;
}

export function chunkOriginY(chunkY: number): number {
  return chunkY * CHUNK_STRIDE;
}

export function segmentOf(
  orientation: SegmentOrientation,
  i: number,
  j: number,
): SegmentRef {
  return { orientation, i, j };
}

export function segmentKey(segment: SegmentRef): string {
  const code = segment.orientation === "vertical" ? 0 : 1;
  return `${String(code)},${String(segment.i)},${String(segment.j)}`;
}

export function gateKey(gate: Gate): string {
  return [
    segmentKey(gate.segment),
    String(gate.direction),
    String(gate.start),
    String(gate.length),
  ].join(",");
}

// The layer holding the run of a gate: direction +1 lives in layer 1.
export function gateRunLayer(gate: Gate): SegmentLayer {
  return gate.direction === 1 ? 1 : 0;
}

export function gateCrossbarLayer(gate: Gate): SegmentLayer {
  return gate.direction === 1 ? 0 : 1;
}

// The chunk a gate opens into, and the chunk whose solved side opens it.
export function gateEnterChunk(gate: Gate): ChunkCoords {
  const { orientation, i, j } = gate.segment;
  if (orientation === "vertical") {
    return gate.direction === 1 ? { x: i + 1, y: j } : { x: i, y: j };
  }
  return gate.direction === 1 ? { x: i, y: j + 1 } : { x: i, y: j };
}

export function gateBackChunk(gate: Gate): ChunkCoords {
  const { orientation, i, j } = gate.segment;
  if (orientation === "vertical") {
    return gate.direction === 1 ? { x: i, y: j } : { x: i + 1, y: j };
  }
  return gate.direction === 1 ? { x: i, y: j } : { x: i, y: j + 1 };
}

// Absolute coordinates of a segment position inside one layer.
export function segmentCell(
  segment: SegmentRef,
  layer: SegmentLayer,
  position: number,
): Cell {
  const { orientation, i, j } = segment;
  if (orientation === "vertical") {
    return {
      x: i * CHUNK_STRIDE + CHUNK_SIDE + layer,
      y: j * CHUNK_STRIDE + position,
    };
  }
  return {
    x: i * CHUNK_STRIDE + position,
    y: j * CHUNK_STRIDE + CHUNK_SIDE + layer,
  };
}

export function gateRunCells(gate: Gate): Cell[] {
  const layer = gateRunLayer(gate);
  const cells: Cell[] = [];
  for (
    let position = gate.start;
    position < gate.start + gate.length;
    position += 1
  ) {
    cells.push(segmentCell(gate.segment, layer, position));
  }
  return cells;
}

export function gateCrossbarCells(gate: Gate): Cell[] {
  const layer = gateCrossbarLayer(gate);
  return gate.crossbars.map((position) =>
    segmentCell(gate.segment, layer, position),
  );
}

// The segment touching one side of a chunk, and the direction of the
// gates that open into that chunk from it.
export function sideSegment(chunk: ChunkCoords, side: Side): SegmentRef {
  switch (side) {
    case "west":
      return segmentOf("vertical", chunk.x - 1, chunk.y);
    case "east":
      return segmentOf("vertical", chunk.x, chunk.y);
    case "north":
      return segmentOf("horizontal", chunk.x, chunk.y - 1);
    case "south":
      return segmentOf("horizontal", chunk.x, chunk.y);
  }
}

// A gate with this direction opens into the chunk from that side.
export function sideEnterDirection(side: Side): SegmentDirection {
  switch (side) {
    case "west":
    case "north":
      return 1;
    case "east":
    case "south":
      return -1;
  }
}

export type Side = "west" | "east" | "north" | "south";

export const SIDES: readonly Side[] = ["west", "east", "north", "south"];

export function oppositeSide(side: Side): Side {
  switch (side) {
    case "west":
      return "east";
    case "east":
      return "west";
    case "north":
      return "south";
    case "south":
      return "north";
  }
}
