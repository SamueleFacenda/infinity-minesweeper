import type {
  ChunkCoords,
  Gate,
  SegmentDirection,
  SegmentLayer,
  SegmentRef,
  Side,
} from "./coords.js";
import {
  CHUNK_SIDE,
  chunkIndexOf,
  isIntersectionCell,
  isSeamCell,
  keyOf,
  offsetInChunk,
  segmentCell,
  segmentKey,
  sideEnterDirection,
  sideSegment,
} from "./coords.js";
import { hashUniform } from "./rng.js";

const EMPTY_PINNED: ReadonlySet<string> = new Set();

const SEAM_DOMAIN = 0x22;

// why: a crossbar forces the three cells beside it, so a run needs at
// least two of its cells covered; the shapes the design draws start at
// three, but a two-cell run is the same mechanism with one less cell
export const MIN_GATE_RUN = 2;

export const SEGMENT_LENGTH = CHUNK_SIDE;

export interface SeamCandidate {
  readonly seed: number;
  readonly density: number;
  // why: the opening pin forces cells non-mine for the whole game, so the
  // seam every consumer reads — engine, view, validation, gate detection —
  // agrees on the same mines
  readonly pinned: ReadonlySet<string>;
}

interface LocatedCell {
  readonly segment: SegmentRef;
  readonly position: number;
  readonly layer: SegmentLayer;
}

function locate(x: number, y: number): LocatedCell {
  const offsetX = offsetInChunk(x);
  const offsetY = offsetInChunk(y);
  if (offsetX >= CHUNK_SIDE) {
    return {
      segment: {
        orientation: "vertical",
        i: chunkIndexOf(x),
        j: chunkIndexOf(y),
      },
      position: offsetY,
      layer: (offsetX - CHUNK_SIDE) as SegmentLayer,
    };
  }
  return {
    segment: {
      orientation: "horizontal",
      i: chunkIndexOf(x),
      j: chunkIndexOf(y),
    },
    position: offsetX,
    layer: (offsetY - CHUNK_SIDE) as SegmentLayer,
  };
}

function segmentCode(segment: SegmentRef): number {
  return segment.orientation === "vertical" ? 0 : 1;
}

function candidateMine(
  candidate: SeamCandidate,
  segment: SegmentRef,
  nonce: number,
  position: number,
  layer: SegmentLayer,
): boolean {
  const cell = segmentCell(segment, layer, position);
  if (candidate.pinned.has(keyOf(cell.x, cell.y))) return false;
  const code = segmentCode(segment) === 0 ? segment.i * 2 : segment.i * 2 + 1;
  const draw = hashUniform(
    candidate.seed,
    SEAM_DOMAIN,
    code,
    segment.j,
    nonce * 32 + position * 2 + layer,
  );
  return draw < candidate.density;
}

function coveredRuns(
  open: readonly boolean[],
  cross: readonly boolean[],
): { start: number; end: number; crossbars: number[] }[] {
  const covered: boolean[] = open.map((isOpen, position) => {
    if (!isOpen) return false;
    return (
      cross[position] === true ||
      (position > 0 && cross[position - 1] === true) ||
      (position + 1 < cross.length && cross[position + 1] === true)
    );
  });
  const runs: { start: number; end: number; crossbars: number[] }[] = [];
  let start = -1;
  for (let position = 0; position <= covered.length; position += 1) {
    if (covered[position] === true) {
      if (start < 0) start = position;
      continue;
    }
    if (start >= 0) {
      runs.push(buildRun(start, position - 1, cross));
      start = -1;
    }
  }
  return runs.filter((run) => run.end - run.start + 1 >= MIN_GATE_RUN);
}

function buildRun(
  start: number,
  end: number,
  cross: readonly boolean[],
): { start: number; end: number; crossbars: number[] } {
  const crossbars: number[] = [];
  for (let position = start - 1; position <= end + 1; position += 1) {
    if (position < 0 || position >= cross.length) continue;
    if (cross[position] === true) crossbars.push(position);
  }
  return { start, end, crossbars };
}

function detectGates(
  candidate: SeamCandidate,
  segment: SegmentRef,
  nonce: number,
  direction: SegmentDirection,
): Gate[] {
  const runLayer: SegmentLayer = direction === 1 ? 1 : 0;
  const crossLayer: SegmentLayer = direction === 1 ? 0 : 1;
  const open: boolean[] = [];
  const cross: boolean[] = [];
  for (let position = 0; position < SEGMENT_LENGTH; position += 1) {
    open.push(!candidateMine(candidate, segment, nonce, position, runLayer));
    cross.push(!candidateMine(candidate, segment, nonce, position, crossLayer));
  }
  return coveredRuns(open, cross).map((run) => ({
    segment,
    direction,
    start: run.start,
    length: run.end - run.start + 1,
    crossbars: run.crossbars,
  }));
}

// The seam of a game: mines are a pure function of the seed, and every
// segment keeps re-rolling its own nonce until both directions hold at
// least one gate, so a chunk border always opens both ways.
export class Seam {
  private readonly candidate: SeamCandidate;
  private readonly nonces = new Map<string, number>();
  private readonly gates = new Map<string, readonly Gate[]>();

  constructor(seed: number, density: number, pinned?: ReadonlySet<string>) {
    // eslint-disable-next-line no-console
    console.log(
      "[Seam] constructor",
      "seed=" + String(seed),
      "density=" + String(density),
      "pinned=" + String(pinned?.size ?? 0),
    );
    this.candidate = { seed, density, pinned: pinned ?? EMPTY_PINNED };
  }

  mineAt(x: number, y: number): boolean {
    if (!isSeamCell(x, y) || isIntersectionCell(x, y)) return false;
    const located = locate(x, y);
    const nonce = this.nonceOf(located.segment);
    return candidateMine(
      this.candidate,
      located.segment,
      nonce,
      located.position,
      located.layer,
    );
  }

  nonceOf(segment: SegmentRef): number {
    const cached = this.nonces.get(segmentKey(segment));
    if (cached !== undefined) return cached;
    let nonce = 0;
    let attempts = 0;
    while (
      this.gatesAt(segment, nonce, 1).length === 0 ||
      this.gatesAt(segment, nonce, -1).length === 0
    ) {
      nonce += 1;
      attempts += 1;
      if (attempts % 10000 === 0) {
        // eslint-disable-next-line no-console
        console.log(
          "[Seam] nonceOf",
          "segment=" + segmentKey(segment),
          "attempt=" + String(attempts),
          "nonce=" + String(nonce),
        );
      }
    }
    // eslint-disable-next-line no-console
    console.log(
      "[Seam] nonceOf",
      "segment=" + segmentKey(segment),
      "found nonce=" + String(nonce),
      "after=" + String(attempts) + " attempts",
    );
    this.nonces.set(segmentKey(segment), nonce);
    return nonce;
  }

  gatesOfSegment(
    segment: SegmentRef,
    direction: SegmentDirection,
  ): readonly Gate[] {
    const cacheKey = `${segmentKey(segment)},${String(direction)}`;
    const cached = this.gates.get(cacheKey);
    if (cached !== undefined) return cached;
    const found = this.gatesAt(segment, this.nonceOf(segment), direction);
    this.gates.set(cacheKey, found);
    return found;
  }

  private gatesAt(
    segment: SegmentRef,
    nonce: number,
    direction: SegmentDirection,
  ): Gate[] {
    return detectGates(this.candidate, segment, nonce, direction);
  }
}

export interface SideGates {
  readonly entering: readonly Gate[];
  readonly leaving: readonly Gate[];
}

// The gates that open into a chunk from one side, and the gates that
// open into the neighbor on that side.
export function sideGates(
  seam: Seam,
  chunk: ChunkCoords,
  side: Side,
): SideGates {
  const segment = sideSegment(chunk, side);
  const enter = sideEnterDirection(side);
  return {
    entering: seam.gatesOfSegment(segment, enter),
    leaving: seam.gatesOfSegment(segment, -enter as SegmentDirection),
  };
}
