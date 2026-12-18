import type { Cell } from "./coords.js";
import { chunkKeyOf, isSeamCell, keyOf } from "./coords.js";
import { cellHash } from "./rng.js";
import { Seam } from "./seam.js";

// The read-only engine state the UI consumes: the renderer paints it, the
// HUD counts it, and a worker boundary transfers it. Seam mines are a pure
// hash over the seed, chunk mines a pure hash over (seed, salt), and the
// frozen salt and density of every generated chunk are all the
// presentation needs to answer isMine for hidden cells anywhere on the
// infinite board (the loss screen reveals every mine in view, including
// far from the played ground).

export type GameStatus = "playing" | "lost";

export interface BoardView {
  isRevealed(x: number, y: number): boolean;
  countAt(x: number, y: number): number | undefined;
  isFlagged(x: number, y: number): boolean;
  isMine(x: number, y: number): boolean;
  readonly status: GameStatus;
  readonly explodedAt: Cell | null;
  readonly revealedCount: number;
  readonly flaggedCount: number;
}

export interface ChunkTerrain {
  readonly salt: number;
  readonly density: number;
}

export interface TerrainTable {
  readonly seed: number;
  readonly density: number;
  readonly pinnedSafe: ReadonlySet<string>;
  readonly chunks: ReadonlyMap<string, ChunkTerrain>;
}

export interface EngineSnapshot {
  readonly status: GameStatus;
  readonly explodedAt: Cell | null;
  readonly revealed: ReadonlyMap<string, number>;
  readonly flags: ReadonlySet<string>;
  readonly lastRevealed: readonly (readonly [number, number])[];
  readonly lastFlagged: readonly (readonly [number, number])[];
  readonly certainMove: boolean;
  readonly guessCells: readonly Cell[];
  readonly terrain: TerrainTable;
}

export class SnapshotView implements BoardView {
  private revealed: ReadonlyMap<string, number> = new Map();
  private flags: ReadonlySet<string> = new Set();
  private terrain: TerrainTable | null = null;
  private seam: Seam | null = null;

  status: GameStatus = "playing";
  explodedAt: Cell | null = null;

  get revealedCount(): number {
    return this.revealed.size;
  }

  get flaggedCount(): number {
    return this.flags.size;
  }

  update(snapshot: EngineSnapshot): void {
    this.revealed = snapshot.revealed;
    this.flags = snapshot.flags;
    this.terrain = snapshot.terrain;
    this.seam = new Seam(
      snapshot.terrain.seed,
      snapshot.terrain.density,
      snapshot.terrain.pinnedSafe,
    );
    this.status = snapshot.status;
    this.explodedAt = snapshot.explodedAt;
  }

  reset(): void {
    this.revealed = new Map();
    this.flags = new Set();
    this.terrain = null;
    this.seam = null;
    this.status = "playing";
    this.explodedAt = null;
  }

  isRevealed(x: number, y: number): boolean {
    return this.revealed.has(keyOf(x, y));
  }

  countAt(x: number, y: number): number | undefined {
    return this.revealed.get(keyOf(x, y));
  }

  isFlagged(x: number, y: number): boolean {
    return this.flags.has(keyOf(x, y));
  }

  // why: mirrors Terrain.mineAt exactly, so the loss screen reveals the
  // same mines the engine would; any drift shows as a wrong flag after a
  // loss. An ungenerated chunk has no salt, so its hidden cells answer
  // false until the engine generates it
  isMine(x: number, y: number): boolean {
    const terrain = this.terrain;
    const seam = this.seam;
    if (terrain === null || seam === null) return false;
    if (terrain.pinnedSafe.has(keyOf(x, y))) return false;
    if (isSeamCell(x, y)) return seam.mineAt(x, y);
    const chunk = terrain.chunks.get(chunkKeyOf(x, y));
    if (chunk === undefined) return false;
    return cellHash(terrain.seed, chunk.salt, x, y) < chunk.density;
  }
}
