import type { Cell, ChunkCoords } from "./coords.js";
import {
  CHUNK_SIDE,
  chunkCoordsOf,
  chunkOriginX,
  chunkOriginY,
  isIntersectionCell,
  isSeamCell,
} from "./coords.js";
import type { Seam } from "./seam.js";
import { cellHash } from "./rng.js";

export const WINDOW_INSET = 3;

export const WINDOW_SPAN = CHUNK_SIDE + 2 * WINDOW_INSET;

const CELL_COUNT = WINDOW_SPAN * WINDOW_SPAN;

export const UNKNOWN = 0;

export const SAFE = 1;

export const MINE = 2;

// why: a cell whose neighborhood reaches ground the player cannot see
// resolves as safe without a usable number, so the region can close
// without a constraint the layout cannot honor
export const SAFE_UNVALUED = 3;

// why: enumeration reads the opening constraints only, so its
// components stay the size of a static frontier's
const MAX_COMPONENT_CELLS = 64;

const MAX_ENUM_NODES = 200_000;

const MAX_ROUNDS = 400;

const ARTIFICIAL_RADIUS = 2;

const NEIGHBOR_STEPS: readonly (readonly [number, number])[] = [
  [-1, -1],
  [0, -1],
  [1, -1],
  [-1, 0],
  [1, 0],
  [-1, 1],
  [0, 1],
  [1, 1],
];

export interface NeighborLayout {
  readonly salt: number;
  readonly density: number;
}

export interface WindowSpec {
  readonly chunk: ChunkCoords;
  readonly salt: number;
  readonly density: number;
  readonly seed: number;
  readonly seam: Seam;
  readonly west?: NeighborLayout;
  readonly east?: NeighborLayout;
  readonly north?: NeighborLayout;
  readonly south?: NeighborLayout;
  readonly artificialCenter?: Cell;
}

// The block of world a chunk validation may look at: the chunk itself,
// both seam layers on every side, and one interior column of each
// defined neighbor. Ground of an undefined neighbor stays phantom, so
// no deduction ever leans on a mine the player cannot account for.
export class WindowLayout {
  readonly originX: number;
  readonly originY: number;
  private readonly mines: Uint8Array;
  private readonly phantom: Uint8Array;
  private readonly valuable: Uint8Array;

  constructor(spec: WindowSpec) {
    this.originX = chunkOriginX(spec.chunk.x);
    this.originY = chunkOriginY(spec.chunk.y);
    this.mines = new Uint8Array(CELL_COUNT);
    this.phantom = new Uint8Array(CELL_COUNT);
    this.valuable = new Uint8Array(CELL_COUNT);
    for (let ly = -WINDOW_INSET; ly <= CHUNK_SIDE + WINDOW_INSET - 1; ly += 1) {
      for (
        let lx = -WINDOW_INSET;
        lx <= CHUNK_SIDE + WINDOW_INSET - 1;
        lx += 1
      ) {
        const index = this.indexOf(lx, ly);
        this.phantom[index] = this.readPhantom(spec, lx, ly) ? 1 : 0;
        this.mines[index] = this.readMine(spec, lx, ly) ? 1 : 0;
      }
    }
    for (let ly = -WINDOW_INSET; ly <= CHUNK_SIDE + WINDOW_INSET - 1; ly += 1) {
      for (
        let lx = -WINDOW_INSET;
        lx <= CHUNK_SIDE + WINDOW_INSET - 1;
        lx += 1
      ) {
        this.valuable[this.indexOf(lx, ly)] = this.readValuable(lx, ly);
      }
    }
  }

  indexOf(lx: number, ly: number): number {
    return (lx + WINDOW_INSET) * WINDOW_SPAN + ly + WINDOW_INSET;
  }

  localOf(x: number, y: number): [number, number] {
    return [x - this.originX, y - this.originY];
  }

  mineAtLocal(lx: number, ly: number): boolean {
    return this.mines[this.indexOf(lx, ly)] === 1;
  }

  isValuableLocal(lx: number, ly: number): boolean {
    return this.valuable[this.indexOf(lx, ly)] === 1;
  }

  isInsideLocal(lx: number, ly: number): boolean {
    return (
      lx >= -WINDOW_INSET &&
      lx <= CHUNK_SIDE + WINDOW_INSET - 1 &&
      ly >= -WINDOW_INSET &&
      ly <= CHUNK_SIDE + WINDOW_INSET - 1
    );
  }

  valueAtLocal(lx: number, ly: number): number {
    let count = 0;
    for (const [dx, dy] of NEIGHBOR_STEPS) {
      if (this.mineAtLocal(lx + dx, ly + dy)) count += 1;
    }
    return count;
  }

  private isPinned(spec: WindowSpec, x: number, y: number): boolean {
    const center = spec.artificialCenter;
    if (center === undefined) return false;
    return (
      Math.abs(x - center.x) <= ARTIFICIAL_RADIUS &&
      Math.abs(y - center.y) <= ARTIFICIAL_RADIUS
    );
  }

  private readPhantom(spec: WindowSpec, lx: number, ly: number): boolean {
    const x = this.originX + lx;
    const y = this.originY + ly;
    if (isIntersectionCell(x, y) || isSeamCell(x, y)) return false;
    const owner = chunkCoordsOf(x, y);
    if (owner.x === spec.chunk.x && owner.y === spec.chunk.y) return false;
    return neighborLayoutOf(spec, lx, ly) === undefined;
  }

  private readMine(spec: WindowSpec, lx: number, ly: number): boolean {
    const x = this.originX + lx;
    const y = this.originY + ly;
    if (this.isPinned(spec, x, y)) return false;
    if (isIntersectionCell(x, y)) return false;
    if (isSeamCell(x, y)) return spec.seam.mineAt(x, y);
    const owner = chunkCoordsOf(x, y);
    if (owner.x === spec.chunk.x && owner.y === spec.chunk.y) {
      return cellHash(spec.seed, spec.salt, x, y) < spec.density;
    }
    const neighbor = neighborLayoutOf(spec, lx, ly);
    if (neighbor === undefined) return false;
    return cellHash(spec.seed, neighbor.salt, x, y) < neighbor.density;
  }

  private readValuable(lx: number, ly: number): 0 | 1 {
    for (const [dx, dy] of NEIGHBOR_STEPS) {
      const nx = lx + dx;
      const ny = ly + dy;
      if (!this.isInsideLocal(nx, ny)) return 0;
      if (this.phantom[this.indexOf(nx, ny)] === 1) return 0;
    }
    return 1;
  }
}

function neighborLayoutOf(
  spec: WindowSpec,
  lx: number,
  ly: number,
): NeighborLayout | undefined {
  const inner = ly >= 0 && ly < CHUNK_SIDE;
  const along = lx >= 0 && lx < CHUNK_SIDE;
  if (lx === -WINDOW_INSET && inner) return spec.west;
  if (lx === CHUNK_SIDE + WINDOW_INSET - 1 && inner) return spec.east;
  if (ly === -WINDOW_INSET && along) return spec.north;
  if (ly === CHUNK_SIDE + WINDOW_INSET - 1 && along) return spec.south;
  return undefined;
}

interface Constraint {
  readonly cell: number;
  readonly unknowns: number[];
  readonly value: number;
  readonly mines: number;
  // why: cell indices of a subset never exceed the superset's, so the
  // weight rejects most pairs before the containment walk
  readonly weight: number;
}

interface CellIndex {
  readonly constraintsOf: Map<number, Constraint[]>;
  readonly position: Map<number, number>;
  readonly cells: number[];
}

// Deduction over one window. The closure only reads cells inside the
// window and only from cells the player can know: gate cells, numbers
// the closure itself reached, and a first chunk's artificial opening.
export class Deduction {
  private readonly layout: WindowLayout;
  private readonly marks = new Int8Array(CELL_COUNT);
  private readonly values = new Int16Array(CELL_COUNT).fill(-1);
  private readonly waiting: number[] = [];
  private readonly queued = new Uint8Array(CELL_COUNT);
  // why: enumeration runs on the constraints of the opening knowledge
  // alone, so its components stay as small as a static frontier's and
  // the node cap keeps its bite; a stricter constraint set only weakens
  // the conclusion, never breaks it
  private readonly opening = new Uint8Array(CELL_COUNT);
  // why: the resolution counter stamps cells as the closure settles
  // them, so one pass knows which cached counts went stale
  private readonly resolvedAt = new Int32Array(CELL_COUNT);
  private resolutionCount = 0;

  constructor(layout: WindowLayout) {
    this.layout = layout;
  }

  revealLocal(lx: number, ly: number): void {
    const index = this.layout.indexOf(lx, ly);
    if (this.marks[index] !== UNKNOWN) return;
    this.opening[index] = 1;
    this.adopt(index);
    this.wakeNeighbors(index);
  }

  // why: a solved neighbor hands the closure its known mines too, which
  // is what lets a crossbar's value account for them
  markMineLocal(lx: number, ly: number): void {
    const index = this.layout.indexOf(lx, ly);
    if (this.marks[index] !== UNKNOWN) return;
    this.opening[index] = 1;
    this.marks[index] = MINE;
    this.wakeNeighbors(index);
  }

  markAtLocal(lx: number, ly: number): number {
    return this.marks[this.layout.indexOf(lx, ly)] ?? UNKNOWN;
  }

  // why: the four corner intersections carry no mine by construction,
  // so they need no proof; every other cell of the chunk and its inner
  // seam ring must be reachable by pure deduction
  isComplete(): boolean {
    for (let ly = -1; ly <= CHUNK_SIDE; ly += 1) {
      for (let lx = -1; lx <= CHUNK_SIDE; lx += 1) {
        const corner =
          (lx === -1 || lx === CHUNK_SIDE) && (ly === -1 || ly === CHUNK_SIDE);
        if (corner) continue;
        if (this.marks[this.layout.indexOf(lx, ly)] === UNKNOWN) return false;
      }
    }
    return true;
  }

  run(): void {
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      this.drain();
      if (this.applySubsetRule()) continue;
      if (this.enumerateComponents()) continue;
      return;
    }
  }

  private adopt(index: number): void {
    if (this.marks[index] !== UNKNOWN) return;
    const [lx, ly] = this.coordsOf(index);
    if (this.layout.mineAtLocal(lx, ly)) {
      throw new Error(`UNSOUND ADOPT ${String(lx)},${String(ly)}`);
    }
    this.resolutionCount += 1;
    this.resolvedAt[index] = this.resolutionCount;
    if (this.layout.isValuableLocal(lx, ly)) {
      this.marks[index] = SAFE;
      this.values[index] = this.layout.valueAtLocal(lx, ly);
      this.push(index);
    } else {
      this.marks[index] = SAFE_UNVALUED;
    }
  }

  private push(index: number): void {
    if (this.queued[index] === 1) return;
    this.queued[index] = 1;
    this.waiting.push(index);
  }

  private drain(): void {
    while (this.waiting.length > 0) {
      const index = this.waiting.pop();
      if (index === undefined) break;
      this.queued[index] = 0;
      this.applyConstraint(index);
    }
  }

  private wakeNeighbors(index: number): void {
    const [lx, ly] = this.coordsOf(index);
    for (const [dx, dy] of NEIGHBOR_STEPS) {
      const other = this.layout.indexOf(lx + dx, ly + dy);
      const value = this.values[other] ?? -1;
      if (this.marks[other] === SAFE && value >= 0) {
        this.push(other);
      }
    }
  }

  private mineIndex(cell: number): void {
    if (this.marks[cell] !== UNKNOWN) return;
    const [lx, ly] = this.coordsOf(cell);
    if (!this.layout.mineAtLocal(lx, ly)) {
      throw new Error(`UNSOUND MINE ${String(lx)},${String(ly)}`);
    }
    this.resolutionCount += 1;
    this.resolvedAt[cell] = this.resolutionCount;
    this.marks[cell] = MINE;
    this.wakeNeighbors(cell);
  }

  private coordsOf(index: number): [number, number] {
    return [
      Math.floor(index / WINDOW_SPAN) - WINDOW_INSET,
      (index % WINDOW_SPAN) - WINDOW_INSET,
    ];
  }

  private applyConstraint(index: number): void {
    const value = this.values[index] ?? -1;
    if (value < 0) return;
    const [lx, ly] = this.coordsOf(index);
    let mines = 0;
    const unknowns: number[] = [];
    for (const [dx, dy] of NEIGHBOR_STEPS) {
      const other = this.layout.indexOf(lx + dx, ly + dy);
      if (this.marks[other] === MINE) mines += 1;
      else if (this.marks[other] === UNKNOWN) unknowns.push(other);
    }
    const remaining = value - mines;
    if (remaining === 0) {
      for (const cell of unknowns) this.adopt(cell);
      return;
    }
    if (remaining === unknowns.length) {
      for (const cell of unknowns) this.mineIndex(cell);
    }
  }

  private collectConstraints(openingOnly: boolean): Constraint[] {
    const found: Constraint[] = [];
    for (let index = 0; index < CELL_COUNT; index += 1) {
      const value = this.values[index] ?? -1;
      if (this.marks[index] !== SAFE || value < 0) continue;
      if (openingOnly && this.opening[index] === 0) continue;
      const [lx, ly] = this.coordsOf(index);
      const unknowns: number[] = [];
      let mines = 0;
      for (const [dx, dy] of NEIGHBOR_STEPS) {
        const other = this.layout.indexOf(lx + dx, ly + dy);
        if (this.marks[other] === MINE) mines += 1;
        else if (this.marks[other] === UNKNOWN) unknowns.push(other);
      }
      if (unknowns.length > 0) {
        const weight = unknowns.reduce((sum, cell) => sum + cell, 0);
        found.push({ cell: index, unknowns, value, mines, weight });
      }
    }
    return found;
  }

  // why: one pass applies every subset deduction it finds; a pair whose
  // cells resolved earlier in the same pass is stamped stale and left
  // for the next pass to re-read
  private applySubsetRule(): boolean {
    const constraints = this.collectConstraints(false);
    const passStart = this.resolutionCount;
    const groups = new Map<number, Constraint[]>();
    for (const constraint of constraints) {
      for (const cell of constraint.unknowns) {
        const group = groups.get(cell);
        if (group === undefined) groups.set(cell, [constraint]);
        else group.push(constraint);
      }
    }
    const flags = new Uint8Array(CELL_COUNT);
    let changed = false;
    for (const group of groups.values()) {
      for (const inner of group) {
        if (this.stale(inner, passStart)) continue;
        for (const outer of group) {
          if (inner === outer) continue;
          if (inner.unknowns.length >= outer.unknowns.length) continue;
          if (inner.weight > outer.weight) continue;
          if (this.stale(outer, passStart)) continue;
          for (const cell of outer.unknowns) flags[cell] = 1;
          const contained = inner.unknowns.every((cell) => flags[cell] === 1);
          for (const cell of outer.unknowns) flags[cell] = 0;
          if (!contained) continue;
          const difference = outer.unknowns.length - inner.unknowns.length;
          const mines = outer.value - outer.mines - (inner.value - inner.mines);
          if (mines < 0 || mines > difference) continue;
          if (mines !== 0 && mines !== difference) continue;
          const targets = outer.unknowns.filter(
            (cell) => !inner.unknowns.includes(cell),
          );
          for (const cell of targets) {
            if (mines === 0) this.adopt(cell);
            else this.mineIndex(cell);
          }
          changed = true;
        }
      }
    }
    return changed || this.resolutionCount > passStart;
  }

  // why: a cell resolved inside this pass invalidates every cached
  // count that reads it, and cell indices only grow inside a subset,
  // so the weight is a cheap necessary condition before the flags walk
  private stale(constraint: Constraint, passStart: number): boolean {
    for (const cell of constraint.unknowns) {
      if ((this.resolvedAt[cell] ?? 0) >= passStart) return true;
    }
    return false;
  }

  // why: one component per round, because a resolved component changes
  // the constraint set the next one is read against; every component is
  // a candidate, since ground outside the required region still feeds
  // the constraints that decide it
  private enumerateComponents(): boolean {
    const constraints = this.collectConstraints(true);
    const unresolved = new Set<number>();
    for (const constraint of constraints) {
      for (const cell of constraint.unknowns) unresolved.add(cell);
    }
    const seeds = [...unresolved];
    if (seeds.length === 0) return false;
    const adjacency = new Map<number, number[]>();
    for (const constraint of constraints) {
      for (const cell of constraint.unknowns) {
        const list = adjacency.get(cell);
        if (list === undefined) adjacency.set(cell, [...constraint.unknowns]);
        else
          for (const other of constraint.unknowns) {
            if (!list.includes(other)) list.push(other);
          }
      }
    }
    const visited = new Uint8Array(CELL_COUNT);
    for (const seed of seeds) {
      if (visited[seed] === 1) continue;
      const component = collectComponent(seed, adjacency, visited);
      if (component.length > MAX_COMPONENT_CELLS) continue;
      const members = new Set(component);
      const local = constraints.filter((constraint) =>
        constraint.unknowns.some((cell) => members.has(cell)),
      );
      if (this.enumerate(component, local)) return true;
    }
    return false;
  }

  private isRequired(index: number): boolean {
    const [lx, ly] = this.coordsOf(index);
    if (lx < -1 || lx > CHUNK_SIDE || ly < -1 || ly > CHUNK_SIDE) return false;
    const corner =
      (lx === -1 || lx === CHUNK_SIDE) && (ly === -1 || ly === CHUNK_SIDE);
    return !corner;
  }

  private enumerate(cells: number[], constraints: Constraint[]): boolean {
    const index = buildIndex(cells, constraints);
    // why: certainty is an AND across every consistent layout, so a cell
    // counts as forced only when no solution disagrees with it
    const alwaysMine = new Uint8Array(cells.length).fill(1);
    const neverMine = new Uint8Array(cells.length).fill(1);
    const state = new Int8Array(cells.length);
    const search = { nodes: 0, aborted: false, leaves: 0 };

    const walk = (depth: number): void => {
      if (search.aborted) return;
      if (depth === cells.length) {
        search.leaves += 1;
        for (let at = 0; at < cells.length; at += 1) {
          if (state[at] === MINE) neverMine[at] = 0;
          else alwaysMine[at] = 0;
        }
        return;
      }
      for (const choice of [MINE, SAFE]) {
        search.nodes += 1;
        if (search.nodes > MAX_ENUM_NODES) {
          search.aborted = true;
          return;
        }
        state[depth] = choice;
        if (fits(index, state, depth)) walk(depth + 1);
        state[depth] = UNKNOWN;
      }
    };
    walk(0);
    if (search.aborted || search.leaves === 0) return false;
    let changed = false;
    const ordered = index.cells;
    for (let at = 0; at < ordered.length; at += 1) {
      const cell = ordered[at] ?? -1;
      const forcedMine = alwaysMine[at] === 1 && neverMine[at] === 0;
      const forcedSafe = neverMine[at] === 1 && alwaysMine[at] === 0;
      if (forcedMine) {
        this.mineIndex(cell);
        changed = true;
      } else if (forcedSafe) {
        this.adopt(cell);
        changed = true;
      }
    }
    return changed;
  }
}

function buildIndex(cells: number[], constraints: Constraint[]): CellIndex {
  const constraintsOf = new Map<number, Constraint[]>();
  const position = new Map<number, number>();
  const ordered = [...cells].sort(
    (a, b) => degreeOf(b, constraints) - degreeOf(a, constraints),
  );
  ordered.forEach((cell, at) => position.set(cell, at));
  for (const constraint of constraints) {
    for (const cell of constraint.unknowns) {
      const list = constraintsOf.get(cell);
      if (list === undefined) constraintsOf.set(cell, [constraint]);
      else list.push(constraint);
    }
  }
  return { constraintsOf, position, cells: ordered };
}

function fits(index: CellIndex, state: Int8Array, depth: number): boolean {
  const cell = index.cells[depth];
  if (cell === undefined) return true;
  for (const constraint of index.constraintsOf.get(cell) ?? []) {
    let mines = constraint.mines;
    let open = 0;
    for (const other of constraint.unknowns) {
      const at = index.position.get(other);
      if (at === undefined || at > depth) {
        open += 1;
        continue;
      }
      if (state[at] === MINE) mines += 1;
    }
    if (mines > constraint.value) return false;
    if (constraint.value - mines > open) return false;
  }
  return true;
}

function degreeOf(cell: number, constraints: Constraint[]): number {
  return constraints.filter((constraint) => constraint.unknowns.includes(cell))
    .length;
}

function collectComponent(
  seed: number,
  adjacency: Map<number, number[]>,
  visited: Uint8Array,
): number[] {
  const component: number[] = [];
  const stack = [seed];
  visited[seed] = 1;
  while (stack.length > 0) {
    const cell = stack.pop();
    if (cell === undefined) break;
    component.push(cell);
    for (const other of adjacency.get(cell) ?? []) {
      if (visited[other] === 1) continue;
      visited[other] = 1;
      stack.push(other);
    }
  }
  return component;
}
