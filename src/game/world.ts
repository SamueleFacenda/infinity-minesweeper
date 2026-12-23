import type { Cell, ChunkCoords, Gate } from "./coords.js";
import {
  CHUNK_SIDE,
  chunkCoordsOf,
  chunkKeyOf,
  isSeamCell,
  keyOf,
  neighborCoords,
  offsetInChunk,
  parseKey,
} from "./coords.js";
import type { GenerationContext, NeighborState } from "./chunkgen.js";
import type { Difficulty } from "./difficulty.js";
import { cellHash } from "./rng.js";
import { Seam } from "./seam.js";
import type { GenerationPool } from "./generationPool.js";
import { GenerationPool as ChunkPool } from "./generationPool.js";
import { GenerationScheduler } from "./scheduler.js";
import type { ChunkTerrain, GameStatus, TerrainTable } from "./snapshot.js";
import { findSafeCell, solve } from "./solver.js";

// why: a 5x5 no-mine area around the opening click makes its inner 3x3 a
// run of zeros, the artificial entering gate of the first chunk
export const ARTIFICIAL_RADIUS = 2;

// why: a flood opens whatever its zeros reach, and a connected empty
// stretch of chunks would otherwise make one reveal generate the world;
// the cap bounds one action to a believable opening and the rest of the
// stretch opens on the next click
const FLOOD_CHUNK_LIMIT = 6;

// why: one ring of chunks around the loss is wider than the view at every
// zoom the renderer offers
const LOSS_WARM_RADIUS = 1;

export interface ChunkRecord {
  readonly salt: number;
  readonly density: number;
  readonly necessaryIncoming: readonly Gate[];
}

export interface DeductionState {
  readonly certainMove: boolean;
  readonly guessCells: readonly Cell[];
  readonly hint: Cell | null;
}

export interface FlagOutcome {
  readonly placed: boolean;
}

function chunkRecordKey(chunk: ChunkCoords): string {
  return `${String(chunk.x)},${String(chunk.y)}`;
}

function areaKeysOf(center: Cell): string[] {
  const keys: string[] = [];
  for (let dx = -ARTIFICIAL_RADIUS; dx <= ARTIFICIAL_RADIUS; dx += 1) {
    for (let dy = -ARTIFICIAL_RADIUS; dy <= ARTIFICIAL_RADIUS; dy += 1) {
      keys.push(keyOf(center.x + dx, center.y + dy));
    }
  }
  return keys;
}

// The immutable ground every chunk is placed on: the seam is a pure hash
// of the seed and each generated chunk a pure hash of (seed, salt). A
// chunk is generated once, on the first reveal that needs it, and its
// record is what later neighbors read.
export class Terrain {
  readonly seed: number;
  readonly difficulty: Difficulty;
  private readonly chunks = new Map<string, ChunkRecord>();
  private artificial: Cell | null = null;
  private seamBoard: Seam;

  constructor(seed: number, density: number) {
    this.seed = seed;
    this.difficulty = { id: "game", label: "Game", density };
    this.seamBoard = new Seam(seed, density);
  }

  get seam(): Seam {
    return this.seamBoard;
  }

  get artificialCenter(): Cell | null {
    return this.artificial;
  }

  // why: the pin covers the click's whole 5x5, seam included, and the seam
  // it rewrites is immutable afterwards, so it is applied once before the
  // first chunk is generated and every consumer reads the pinned seam
  pinOpening(click: Cell): void {
    if (this.artificial !== null || this.chunks.size > 0) return;
    this.artificial = click;
    // eslint-disable-next-line no-console
    console.log(
      "[Terrain] pinOpening",
      "at=" + String(click.x) + "," + String(click.y),
      "pinned=" + String(areaKeysOf(click).length) + " cells",
    );
    this.seamBoard = new Seam(
      this.seed,
      this.difficulty.density,
      new Set(areaKeysOf(click)),
    );
  }

  isPinned(x: number, y: number): boolean {
    const center = this.artificial;
    if (center === null) return false;
    return (
      Math.abs(x - center.x) <= ARTIFICIAL_RADIUS &&
      Math.abs(y - center.y) <= ARTIFICIAL_RADIUS
    );
  }

  pinnedKeys(): ReadonlySet<string> {
    const center = this.artificial;
    return center === null ? new Set<string>() : new Set(areaKeysOf(center));
  }

  // why: a generation job rebuilds the seam it validates against, so the
  // opening pin travels as the plain coordinates a worker can read
  pinnedCells(): readonly (readonly [number, number])[] {
    const center = this.artificial;
    if (center === null) return [];
    return areaKeysOf(center).map((key) => {
      const parsed = parseKey(key);
      return [parsed.x, parsed.y] as [number, number];
    });
  }

  hasChunk(chunk: ChunkCoords): boolean {
    return this.chunks.has(chunkRecordKey(chunk));
  }

  chunkOf(chunk: ChunkCoords): ChunkRecord | null {
    return this.chunks.get(chunkRecordKey(chunk)) ?? null;
  }

  install(chunk: ChunkCoords, record: ChunkRecord): void {
    this.chunks.set(chunkRecordKey(chunk), record);
  }

  chunkEntries(): readonly (readonly [ChunkCoords, ChunkRecord])[] {
    return [...this.chunks].map(
      ([key, record]) => [parseKey(key), record] as const,
    );
  }

  // why: mirrors SnapshotView.isMine cell by cell; the pinned area comes
  // first because it reaches into the seam, an ungenerated chunk has no
  // salt yet, and an intersection never carries a mine
  mineAt(x: number, y: number): boolean {
    if (this.isPinned(x, y)) return false;
    if (isSeamCell(x, y)) return this.seamBoard.mineAt(x, y);
    const record = this.chunks.get(chunkKeyOf(x, y));
    if (record === undefined) return false;
    return cellHash(this.seed, record.salt, x, y) < record.density;
  }

  valueAt(x: number, y: number): number {
    let mines = 0;
    for (const [nx, ny] of neighborCoords(x, y)) {
      if (this.mineAt(nx, ny)) mines += 1;
    }
    return mines;
  }

  contextFor(chunk: ChunkCoords): GenerationContext {
    return {
      seed: this.seed,
      difficulty: this.difficulty,
      chunk,
      seam: this.seamBoard,
      west: this.neighborState(chunk.x - 1, chunk.y),
      east: this.neighborState(chunk.x + 1, chunk.y),
      north: this.neighborState(chunk.x, chunk.y - 1),
      south: this.neighborState(chunk.x, chunk.y + 1),
      artificialCenter: this.artificialHome(chunk),
    };
  }

  // why: the salt scan keeps going until enough candidates were validated,
  // which on a deep tier is where a spinner shows; the seam never re-rolls
  // and a mine-free layout is never fabricated. The scheduler owns that
  // walk so the reveal path only awaits the chunk it needs.
  private artificialHome(chunk: ChunkCoords): Cell | undefined {
    const center = this.artificial;
    if (center === null) return undefined;
    const home = chunkCoordsOf(center.x, center.y);
    return home.x === chunk.x && home.y === chunk.y ? center : undefined;
  }

  private neighborState(x: number, y: number): NeighborState | undefined {
    const record = this.chunks.get(chunkRecordKey({ x, y }));
    return record === undefined
      ? undefined
      : {
          salt: record.salt,
          density: record.density,
          necessaryIncoming: record.necessaryIncoming,
        };
  }
}

// One infinite game: the ground plus the revealed and flagged cells the
// player has earned. Every reveal is honest — the click lands on whatever
// the layout holds — and the layout guarantees the played area never
// needed a guess to reach.
export class World {
  readonly terrain: Terrain;
  readonly scheduler: GenerationScheduler;
  status: GameStatus = "playing";
  explodedAt: Cell | null = null;
  lastRevealed: readonly (readonly [number, number])[] = [];
  lastFlagged: readonly (readonly [number, number])[] = [];
  private readonly revealedMap = new Map<string, number>();
  private readonly flagSet = new Set<string>();
  private floodCredits = FLOOD_CHUNK_LIMIT;

  constructor(seed: number, density: number, pool?: GenerationPool) {
    this.terrain = new Terrain(seed, density);
    this.scheduler = new GenerationScheduler(
      this.terrain,
      pool ?? new ChunkPool(),
    );
  }

  get revealedCount(): number {
    return this.revealedMap.size;
  }

  get flaggedCount(): number {
    return this.flagSet.size;
  }

  get revealedView(): ReadonlyMap<string, number> {
    return this.revealedMap;
  }

  get flagView(): ReadonlySet<string> {
    return this.flagSet;
  }

  isRevealed(x: number, y: number): boolean {
    return this.revealedMap.has(keyOf(x, y));
  }

  isFlagged(x: number, y: number): boolean {
    return this.flagSet.has(keyOf(x, y));
  }

  countAt(x: number, y: number): number | undefined {
    return this.revealedMap.get(keyOf(x, y));
  }

  async reveal(x: number, y: number): Promise<void> {
    const batch: [number, number][] = [];
    this.lastFlagged = [];
    this.floodCredits = FLOOD_CHUNK_LIMIT;
    await this.openCell(x, y, batch);
    this.lastRevealed = batch;
  }

  async revealCells(cells: readonly Cell[]): Promise<void> {
    const batch: [number, number][] = [];
    this.lastFlagged = [];
    this.floodCredits = FLOOD_CHUNK_LIMIT;
    for (const cell of cells) await this.openCell(cell.x, cell.y, batch);
    this.lastRevealed = batch;
  }

  // Clicking a revealed number: auto-disclose when the flags satisfy the
  // count (classic chord), auto-fill flags when the remaining unknowns are
  // all mines by simple counting.
  async chord(x: number, y: number): Promise<void> {
    if (this.status !== "playing") return;
    this.lastRevealed = [];
    this.lastFlagged = [];
    const count = this.revealedMap.get(keyOf(x, y));
    if (count === undefined) return;
    const { flagged, unknown } = this.inspectNeighbors(x, y);
    if (flagged === count && unknown.length > 0) {
      await this.revealCells(unknown);
      return;
    }
    if (count - flagged === unknown.length && unknown.length > 0) {
      const autoFlagged: [number, number][] = [];
      for (const cell of unknown) {
        this.flagSet.add(keyOf(cell.x, cell.y));
        autoFlagged.push([cell.x, cell.y]);
      }
      this.lastFlagged = autoFlagged;
    }
  }

  toggleFlag(x: number, y: number): FlagOutcome | null {
    if (this.status !== "playing" || this.isRevealed(x, y)) return null;
    this.lastRevealed = [];
    this.lastFlagged = [];
    const key = keyOf(x, y);
    if (this.flagSet.has(key)) {
      this.flagSet.delete(key);
      return { placed: false };
    }
    this.flagSet.add(key);
    return { placed: true };
  }

  hint(): Cell | null {
    const first = findSafeCell(this.revealedMap);
    return first === null ? null : parseKey(first);
  }

  deductionState(): DeductionState {
    const first = findSafeCell(this.revealedMap);
    if (first !== null) {
      return { certainMove: true, guessCells: [], hint: parseKey(first) };
    }
    const { safe, mines } = solve(this.revealedMap);
    return {
      certainMove: false,
      guessCells: this.ambiguousCells(safe, mines),
      hint: null,
    };
  }

  // Deliberate escape from a marked guess zone: the layout is fixed, so a
  // cell the world knows is not a mine is a real cell, not fabricated
  // terrain. Only a state without a certain move may open one.
  async free(): Promise<Cell | null> {
    const target = this.zoneFreeTarget();
    if (target === null) return null;
    await this.reveal(target.x, target.y);
    return this.status === "playing" ? target : null;
  }

  terrainTable(): TerrainTable {
    const chunks = new Map<string, ChunkTerrain>();
    for (const [chunk, record] of this.terrain.chunkEntries()) {
      chunks.set(chunkRecordKey(chunk), {
        salt: record.salt,
        density: record.density,
      });
    }
    return {
      seed: this.terrain.seed,
      density: this.terrain.difficulty.density,
      pinnedSafe: this.terrain.pinnedKeys(),
      chunks,
    };
  }

  private zoneFreeTarget(): Cell | null {
    if (this.status !== "playing") return null;
    const state = this.deductionState();
    if (state.certainMove) return null;
    for (const cell of state.guessCells) {
      if (this.isFlagged(cell.x, cell.y) || this.isRevealed(cell.x, cell.y)) {
        continue;
      }
      if (this.terrain.mineAt(cell.x, cell.y)) continue;
      return cell;
    }
    return null;
  }

  // why: a number counts mines two cells away only when the chunk those
  // mines live in is placed, so a reveal generates the chunks its own
  // neighbours reach: the far seam layer and the corner of an
  // intersection are the only cells that reach into another chunk
  private async ensureForCell(x: number, y: number): Promise<boolean> {
    const chunk = chunkCoordsOf(x, y);
    if (!(await this.ensureChunk(chunk))) return false;
    const farX = offsetInChunk(x) === CHUNK_SIDE + 1;
    const farY = offsetInChunk(y) === CHUNK_SIDE + 1;
    if (farX && !(await this.ensureChunk({ x: chunk.x + 1, y: chunk.y }))) {
      return false;
    }
    if (farY && !(await this.ensureChunk({ x: chunk.x, y: chunk.y + 1 }))) {
      return false;
    }
    if (farX && farY) {
      return this.ensureChunk({ x: chunk.x + 1, y: chunk.y + 1 });
    }
    return true;
  }

  private async ensureChunk(chunk: ChunkCoords): Promise<boolean> {
    await Promise.resolve();
    if (this.terrain.hasChunk(chunk)) return true;
    if (this.floodCredits <= 0) return false;
    this.floodCredits -= 1;
    // eslint-disable-next-line no-console
    console.log(
      "[World] ensureChunk calling scheduler.ensure",
      "chunk=" + String(chunk.x) + "," + String(chunk.y),
      "credits left=" + String(this.floodCredits),
    );
    await this.scheduler.ensure(chunk);
    // eslint-disable-next-line no-console
    console.log(
      "[World] scheduler.ensure returned",
      "chunk=" + String(chunk.x) + "," + String(chunk.y),
    );
    return this.terrain.hasChunk(chunk);
  }

  // why: the loss screen reads the ground of every cell in view, so the
  // ring around the blown cell is placed behind the overlay while the
  // player reads it; the game is over, so the work changes nothing else
  warmLoss(cell: Cell): void {
    void this.scheduler.warm(chunkCoordsOf(cell.x, cell.y), LOSS_WARM_RADIUS);
  }

  private async openCell(
    x: number,
    y: number,
    batch: [number, number][],
  ): Promise<void> {
    if (this.status !== "playing") return;
    if (this.isRevealed(x, y) || this.isFlagged(x, y)) return;
    if (this.revealedMap.size === 0) {
      // eslint-disable-next-line no-console
      console.log(
        "[World] First click",
        "at=" + String(x) + "," + String(y),
        "calling pinOpening",
      );
      this.terrain.pinOpening({ x, y });
    }
    const chunk = chunkCoordsOf(x, y);
    // eslint-disable-next-line no-console
    console.log(
      "[World] ensureChunk",
      "for=" + String(x) + "," + String(y),
      "chunk=" + String(chunk.x) + "," + String(chunk.y),
    );
    if (!(await this.ensureChunk(chunk))) {
      // eslint-disable-next-line no-console
      console.log(
        "[World] ensureChunk returned false",
        "floodCredits exhausted",
      );
      return;
    }
    // eslint-disable-next-line no-console
    console.log("[World] chunk ensured, checking mineAt");
    if (this.terrain.mineAt(x, y)) {
      this.status = "lost";
      this.explodedAt = { x, y };
      return;
    }
    await this.floodFrom(x, y, batch);
  }

  // why: a zero counts no mine in its eight cells, so the classic flood
  // opens exactly the neighbours of zeroes and never reaches a mine
  private async floodFrom(
    x: number,
    y: number,
    batch: [number, number][],
  ): Promise<void> {
    const stack: Cell[] = [{ x, y }];
    while (stack.length > 0) {
      const current = stack.pop();
      if (current === undefined) continue;
      const key = keyOf(current.x, current.y);
      if (this.revealedMap.has(key) || this.flagSet.has(key)) continue;
      // why: a cell the engine has not placed yet is skipped rather than
      // ending the flood, so ground already generated still opens
      if (!(await this.ensureForCell(current.x, current.y))) continue;
      const count = this.terrain.valueAt(current.x, current.y);
      this.revealedMap.set(key, count);
      batch.push([current.x, current.y]);
      if (count === 0) {
        for (const neighbor of neighborCoords(current.x, current.y)) {
          stack.push({ x: neighbor[0], y: neighbor[1] });
        }
      }
    }
  }

  private inspectNeighbors(
    x: number,
    y: number,
  ): { readonly flagged: number; readonly unknown: Cell[] } {
    let flagged = 0;
    const unknown: Cell[] = [];
    for (const [nx, ny] of neighborCoords(x, y)) {
      const neighborKey = keyOf(nx, ny);
      if (this.flagSet.has(neighborKey)) flagged += 1;
      else if (!this.revealedMap.has(neighborKey)) {
        unknown.push({ x: nx, y: ny });
      }
    }
    return { flagged, unknown };
  }

  private ambiguousCells(
    safe: ReadonlySet<string>,
    mines: ReadonlySet<string>,
  ): Cell[] {
    const ambiguous = new Set<string>();
    for (const [key] of this.revealedMap) {
      const { x, y } = parseKey(key);
      for (const [nx, ny] of neighborCoords(x, y)) {
        const neighborKey = keyOf(nx, ny);
        if (this.revealedMap.has(neighborKey)) continue;
        if (safe.has(neighborKey) || mines.has(neighborKey)) continue;
        ambiguous.add(neighborKey);
      }
    }
    return [...ambiguous].map(parseKey);
  }
}
