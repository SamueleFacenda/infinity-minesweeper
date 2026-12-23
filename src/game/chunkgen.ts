import type { Cell, ChunkCoords, Gate, Side } from "./coords.js";
import {
  CHUNK_SIDE,
  SIDES,
  gateCrossbarCells,
  gateKey,
  gateRunCells,
  keyOf,
  segmentCell,
  sideSegment,
} from "./coords.js";
import type { Difficulty } from "./difficulty.js";
import { chunkDensity } from "./distribution.js";
import { Deduction, SAFE, SAFE_UNVALUED, WindowLayout } from "./deduce.js";
import type { NeighborLayout } from "./deduce.js";
import type { Seam } from "./seam.js";
import { Seam as SeamBoard, sideGates } from "./seam.js";

// A generated neighbor: its frozen placement plus the incoming gates its
// own validation proved necessary, so a later chunk is checked against
// what this one really opens.
export interface NeighborState {
  readonly salt: number;
  readonly density: number;
  readonly necessaryIncoming: readonly Gate[];
}

export interface GenerationContext {
  readonly seed: number;
  readonly difficulty: Difficulty;
  readonly chunk: ChunkCoords;
  readonly seam: Seam;
  readonly west?: NeighborState;
  readonly east?: NeighborState;
  readonly north?: NeighborState;
  readonly south?: NeighborState;
  readonly artificialCenter?: Cell;
}

export interface ChunkOutcome {
  readonly salt: number;
  readonly density: number;
  readonly score: number;
  readonly exitSides: number;
  readonly reachableLeaving: readonly Gate[];
}

export const MIN_CANDIDATE_SALTS = 24;

export const SCAN_BATCH_SALTS = 8;

interface SideSetup {
  readonly side: Side;
  readonly entering: readonly Gate[];
  readonly leaving: readonly Gate[];
  readonly defined: NeighborState | undefined;
}

interface Edge {
  readonly exitSide: Side;
  // why: null marks the opening gate of a first chunk, which sits on no
  // side and so counts as a different side for every exit
  readonly sourceSide: Side | null;
  readonly gateKey: string;
}

function neighborOf(
  context: GenerationContext,
  side: Side,
): NeighborState | undefined {
  switch (side) {
    case "west":
      return context.west;
    case "east":
      return context.east;
    case "north":
      return context.north;
    case "south":
      return context.south;
  }
}

function sideSetups(context: GenerationContext): SideSetup[] {
  return SIDES.map((side) => {
    const gates = sideGates(context.seam, context.chunk, side);
    return {
      side,
      entering: gates.entering,
      leaving: gates.leaving,
      defined: neighborOf(context, side),
    };
  });
}

function layoutOf(
  neighbor: NeighborState | undefined,
): NeighborLayout | undefined {
  return neighbor === undefined
    ? undefined
    : { salt: neighbor.salt, density: neighbor.density };
}

function buildLayout(
  context: GenerationContext,
  salt: number,
  density: number,
): WindowLayout {
  return new WindowLayout({
    chunk: context.chunk,
    salt,
    density,
    seed: context.seed,
    seam: context.seam,
    west: layoutOf(context.west),
    east: layoutOf(context.east),
    north: layoutOf(context.north),
    south: layoutOf(context.south),
    artificialCenter: context.artificialCenter,
  });
}

function revealCells(layout: WindowLayout, cells: readonly Cell[]): Deduction {
  const closure = new Deduction(layout);
  for (const cell of cells) {
    const [lx, ly] = layout.localOf(cell.x, cell.y);
    if (layout.mineAtLocal(lx, ly)) closure.markMineLocal(lx, ly);
    else closure.revealLocal(lx, ly);
  }
  return closure;
}

// A gate opens its run through the crossbar's value, and the crossbar's
// value only exists once its own chunk is placed, so a gate entering
// from an undefined side contributes its run alone.
function gateCells(gate: Gate, defined: NeighborState | undefined): Cell[] {
  const cells = gateRunCells(gate);
  if (defined === undefined) return cells;
  return [...cells, ...gateCrossbarCells(gate)];
}

// The seam layer a solved neighbor hands over in full: its own first
// thickness, which is this chunk's second.
const BACK_LAYER: Readonly<Record<Side, 0 | 1>> = {
  west: 0,
  east: 1,
  north: 0,
  south: 1,
};

// A solved neighbor reveals its whole side seam, so the closure reads a
// full column of numbers instead of the handful a gate opens; ground
// past that belongs to the neighbor's interior and stays out of reach.
function solvedSideCells(chunk: ChunkCoords, side: Side): Cell[] {
  const segment = sideSegment(chunk, side);
  const cells: Cell[] = [];
  for (let position = 0; position < CHUNK_SIDE; position += 1) {
    cells.push(segmentCell(segment, BACK_LAYER[side], position));
  }
  return cells;
}

// What a side contributes to the opening knowledge: a solved neighbor's
// full side seam, or the runs of the gates that will open into the
// chunk once that neighbor exists.
function sideOpeningCells(setup: SideSetup, chunk: ChunkCoords): Cell[] {
  if (setup.defined !== undefined) {
    return solvedSideCells(chunk, setup.side);
  }
  return setup.entering.flatMap((gate) => gateCells(gate, undefined));
}

function artificialCells(center: Cell | undefined): Cell[] {
  if (center === undefined) return [];
  const cells: Cell[] = [];
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      cells.push({ x: center.x + dx, y: center.y + dy });
    }
  }
  return cells;
}

function openingCells(
  setups: readonly SideSetup[],
  chunk: ChunkCoords,
  artificialCenter: Cell | undefined,
): Cell[] {
  const cells: Cell[] = [];
  for (const setup of setups) {
    cells.push(...sideOpeningCells(setup, chunk));
  }
  cells.push(...artificialCells(artificialCenter));
  return cells;
}

// why: an exit gate opens in full once its back chunk is solved, so the
// generation check only asks that an entry gate starts opening it; one
// deduced run cell proves the chunk is connected through that side
const EXIT_CELLS_REQUIRED = 1;

// why: a run cell outside the window's valued ground still resolves as
// a known non-mine, which is all an open gate needs; its number arrives
// when the player clicks it
function isDeducedSafe(mark: number): boolean {
  return mark === SAFE || mark === SAFE_UNVALUED;
}

function runCellsDeduced(
  closure: Deduction,
  layout: WindowLayout,
  gate: Gate,
): number {
  let deduced = 0;
  for (const cell of gateRunCells(gate)) {
    const [lx, ly] = layout.localOf(cell.x, cell.y);
    if (isDeducedSafe(closure.markAtLocal(lx, ly))) deduced += 1;
  }
  return deduced;
}

function leavingOf(setups: readonly SideSetup[], side: Side): readonly Gate[] {
  return setups.find((entry) => entry.side === side)?.leaving ?? [];
}

// Gates whose run the closure opened completely: once the chunk is
// solved these are the exits a neighbor really receives.
function leavingOpen(
  closure: Deduction,
  layout: WindowLayout,
  setups: readonly SideSetup[],
  side: Side,
): Gate[] {
  return leavingOf(setups, side).filter(
    (gate) => runCellsDeduced(closure, layout, gate) === gate.length,
  );
}

// Gates an entry gate started opening: at least one run cell deduced.
function leavingProgressed(
  closure: Deduction,
  layout: WindowLayout,
  setups: readonly SideSetup[],
  side: Side,
): Gate[] {
  return leavingOf(setups, side).filter(
    (gate) => runCellsDeduced(closure, layout, gate) >= EXIT_CELLS_REQUIRED,
  );
}

function leavingOpenAnySide(
  closure: Deduction,
  layout: WindowLayout,
  setups: readonly SideSetup[],
): Gate[] {
  const found: Gate[] = [];
  for (const side of SIDES) {
    found.push(...leavingOpen(closure, layout, setups, side));
  }
  return found;
}

// One closure per opening knowledge: every entering gate on its own, and
// the first chunk's opening area, to see which exits each one reaches.
function discoverPartially(
  layout: WindowLayout,
  setups: readonly SideSetup[],
  artificialCenter: Cell | undefined,
): Edge[] {
  const edges: Edge[] = [];
  const sources: { side: Side | null; cells: Cell[] }[] = setups.map(
    (setup) => ({
      side: setup.side,
      cells: setup.entering.flatMap((gate) => gateCells(gate, setup.defined)),
    }),
  );
  sources.push({ side: null, cells: artificialCells(artificialCenter) });
  for (const source of sources) {
    if (source.cells.length === 0) continue;
    const closure = revealCells(layout, source.cells);
    closure.run();
    for (const side of SIDES) {
      for (const gate of leavingProgressed(closure, layout, setups, side)) {
        edges.push({
          exitSide: side,
          sourceSide: source.side,
          gateKey: gateKey(gate),
        });
      }
    }
  }
  return edges;
}

function requiredGatesMissing(
  setup: SideSetup,
  reachableKeys: ReadonlySet<string>,
): boolean {
  const neighbor = setup.defined;
  if (neighbor === undefined) return false;
  const sideKeys = new Set(setup.leaving.map(gateKey));
  return neighbor.necessaryIncoming.some(
    (gate) => sideKeys.has(gateKey(gate)) && !reachableKeys.has(gateKey(gate)),
  );
}

function exitFromOtherSide(edges: readonly Edge[], side: Side): boolean {
  return edges.some(
    (edge) => edge.exitSide === side && edge.sourceSide !== side,
  );
}

function scoreOf(edges: readonly Edge[]): { score: number; exitSides: number } {
  const keys = new Set<string>();
  const sides = new Set<Side>();
  for (const edge of edges) {
    keys.add(edge.gateKey);
    sides.add(edge.exitSide);
  }
  return { score: keys.size, exitSides: sides.size };
}

export interface ChunkDiagnosis {
  readonly complete: boolean;
  readonly reachableLeaving: number;
  readonly exitsFound: number;
  readonly exitsNeeded: number;
  readonly requiredMissing: boolean;
}

export function diagnoseChunk(
  context: GenerationContext,
  salt: number,
): ChunkDiagnosis {
  const setups = sideSetups(context);
  const density = chunkDensity(
    context.seed,
    context.chunk.x,
    context.chunk.y,
    salt,
    context.difficulty,
  );
  const layout = buildLayout(context, salt, density);
  const closure = revealCells(
    layout,
    openingCells(setups, context.chunk, context.artificialCenter),
  );
  closure.run();
  const complete = closure.isComplete();
  const reachableLeaving = complete
    ? leavingOpenAnySide(closure, layout, setups)
    : [];
  const reachableKeys = new Set(reachableLeaving.map(gateKey));
  let requiredMissing = false;
  for (const setup of setups) {
    if (requiredGatesMissing(setup, reachableKeys)) requiredMissing = true;
  }
  const edges = discoverPartially(layout, setups, context.artificialCenter);
  const openSides = setups.filter((setup) => setup.defined === undefined);
  const exitsFound = openSides.filter((setup) =>
    exitFromOtherSide(edges, setup.side),
  ).length;
  return {
    complete,
    reachableLeaving: reachableLeaving.length,
    exitsFound,
    exitsNeeded: openSides.length,
    requiredMissing,
  };
}

export function validateChunk(
  context: GenerationContext,
  salt: number,
): ChunkOutcome | null {
  // eslint-disable-next-line no-console
  console.log(
    "[Validate] testing salt",
    String(salt),
    "chunk=" + String(context.chunk.x) + "," + String(context.chunk.y),
  );
  const setups = sideSetups(context);
  const density = chunkDensity(
    context.seed,
    context.chunk.x,
    context.chunk.y,
    salt,
    context.difficulty,
  );
  // eslint-disable-next-line no-console
  console.log("[Validate] density=" + String(density));
  const layout = buildLayout(context, salt, density);
  const closure = revealCells(
    layout,
    openingCells(setups, context.chunk, context.artificialCenter),
  );
  closure.run();
  if (!closure.isComplete()) {
    // eslint-disable-next-line no-console
    console.log("[Validate] salt", String(salt), "FAILED: incomplete closure");
    return null;
  }
  const reachableLeaving = leavingOpenAnySide(closure, layout, setups);
  const reachableKeys = new Set(reachableLeaving.map(gateKey));
  for (const setup of setups) {
    if (requiredGatesMissing(setup, reachableKeys)) {
      // eslint-disable-next-line no-console
      console.log(
        "[Validate] salt",
        String(salt),
        "FAILED: required gates missing",
      );
      return null;
    }
  }
  const edges = discoverPartially(layout, setups, context.artificialCenter);
  for (const setup of setups) {
    if (setup.defined !== undefined) continue;
    if (!exitFromOtherSide(edges, setup.side)) {
      // eslint-disable-next-line no-console
      console.log(
        "[Validate] salt",
        String(salt),
        "FAILED: no exit from other side",
      );
      return null;
    }
  }
  const { score, exitSides } = scoreOf(edges);
  // eslint-disable-next-line no-console
  console.log(
    "[Validate] salt",
    String(salt),
    "PASSED: score=" + String(score),
    "exitSides=" + String(exitSides),
  );
  return { salt, density, score, exitSides, reachableLeaving };
}

export function chooseChunk(
  candidates: readonly ChunkOutcome[],
): ChunkOutcome | null {
  let best: ChunkOutcome | null = null;
  for (const candidate of candidates) {
    if (best === null || better(candidate, best)) best = candidate;
  }
  return best;
}

// why: the score counts the exits a player can reach, so a chunk with more
// exits wins; density deliberately takes no part, because preferring the
// sparsest candidate chains empty chunks together and floods the whole map
// on the first click
function better(candidate: ChunkOutcome, best: ChunkOutcome): boolean {
  if (candidate.score !== best.score) return candidate.score > best.score;
  if (candidate.exitSides !== best.exitSides) {
    return candidate.exitSides > best.exitSides;
  }
  return candidate.salt < best.salt;
}

export interface GenerationBatch {
  readonly scanned: number;
  readonly candidates: readonly ChunkOutcome[];
}

export function scanSalts(
  context: GenerationContext,
  saltStart: number,
  saltCount: number,
): GenerationBatch {
  const candidates: ChunkOutcome[] = [];
  for (let salt = saltStart; salt < saltStart + saltCount; salt += 1) {
    const outcome = validateChunk(context, salt);
    if (outcome !== null) candidates.push(outcome);
  }
  return { scanned: saltCount, candidates };
}

// The gates the chunk cannot open without: the closure re-run with one
// entering gate withheld, exactly how a neighbor validated this chunk.
export function necessaryIncomingGates(
  context: GenerationContext,
  outcome: ChunkOutcome,
): readonly Gate[] {
  const setups = sideSetups(context);
  const layout = buildLayout(context, outcome.salt, outcome.density);
  const opening = openingCells(setups, context.chunk, context.artificialCenter);
  const necessary: Gate[] = [];
  for (const setup of setups) {
    for (const gate of setup.entering) {
      const withheld = new Set(
        gateCells(gate, setup.defined).map(
          (cell) => `${String(cell.x)},${String(cell.y)}`,
        ),
      );
      const closure = revealCells(
        layout,
        opening.filter(
          (cell) => !withheld.has(`${String(cell.x)},${String(cell.y)}`),
        ),
      );
      closure.run();
      if (!closure.isComplete()) necessary.push(gate);
    }
  }
  return necessary;
}

export interface SerialNeighbor {
  readonly salt: number;
  readonly density: number;
  readonly necessary: readonly Gate[];
}

export interface GenerationJob {
  readonly seed: number;
  readonly density: number;
  readonly chunkX: number;
  readonly chunkY: number;
  readonly west: SerialNeighbor | null;
  readonly east: SerialNeighbor | null;
  readonly north: SerialNeighbor | null;
  readonly south: SerialNeighbor | null;
  readonly artificialCenter: Cell | null;
  // why: the opening pin covers the whole game, so every worker rebuilds
  // the seam the main thread reads instead of the bare one
  readonly pinned: readonly (readonly [number, number])[];
  readonly saltStart: number;
  readonly saltCount: number;
  // why: a finalize job asks which incoming gates the chosen layout cannot
  // open without, the answer a neighbor chunk later validates against
  readonly finalizeSalt: number | null;
}

export type GenerationResult =
  | { readonly kind: "scan"; readonly batch: GenerationBatch }
  | { readonly kind: "finalize"; readonly necessary: readonly Gate[] };

export interface JobSpec {
  readonly pinned: readonly (readonly [number, number])[];
  readonly saltStart: number;
  readonly saltCount: number;
  readonly finalizeSalt?: number;
}

function neighborStateOf(
  neighbor: SerialNeighbor | null,
): NeighborState | undefined {
  return neighbor === null
    ? undefined
    : {
        salt: neighbor.salt,
        density: neighbor.density,
        necessaryIncoming: neighbor.necessary,
      };
}

function pinnedSetOf(
  pinned: readonly (readonly [number, number])[],
): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const [x, y] of pinned) keys.add(keyOf(x, y));
  return keys;
}

export function jobContext(job: GenerationJob): GenerationContext {
  return {
    seed: job.seed,
    difficulty: { id: "job", label: "Job", density: job.density },
    chunk: { x: job.chunkX, y: job.chunkY },
    seam: new SeamBoard(job.seed, job.density, pinnedSetOf(job.pinned)),
    west: neighborStateOf(job.west),
    east: neighborStateOf(job.east),
    north: neighborStateOf(job.north),
    south: neighborStateOf(job.south),
    artificialCenter: job.artificialCenter ?? undefined,
  };
}

export function jobOf(
  context: GenerationContext,
  spec: JobSpec,
): GenerationJob {
  return {
    seed: context.seed,
    density: context.difficulty.density,
    chunkX: context.chunk.x,
    chunkY: context.chunk.y,
    west: serialNeighborOf(context.west),
    east: serialNeighborOf(context.east),
    north: serialNeighborOf(context.north),
    south: serialNeighborOf(context.south),
    artificialCenter: context.artificialCenter ?? null,
    pinned: spec.pinned,
    saltStart: spec.saltStart,
    saltCount: spec.saltCount,
    finalizeSalt: spec.finalizeSalt ?? null,
  };
}

function serialNeighborOf(
  neighbor: NeighborState | undefined,
): SerialNeighbor | null {
  return neighbor === undefined
    ? null
    : {
        salt: neighbor.salt,
        density: neighbor.density,
        necessary: neighbor.necessaryIncoming,
      };
}

function outcomeOfSalt(job: GenerationJob, salt: number): ChunkOutcome {
  const context = jobContext(job);
  const density = chunkDensity(
    context.seed,
    context.chunk.x,
    context.chunk.y,
    salt,
    context.difficulty,
  );
  return { salt, density, score: 0, exitSides: 0, reachableLeaving: [] };
}

function necessaryGatesOf(job: GenerationJob): readonly Gate[] {
  const salt = job.finalizeSalt;
  if (salt === null) return [];
  return necessaryIncomingGates(jobContext(job), outcomeOfSalt(job, salt));
}

export function runGenerationJob(job: GenerationJob): GenerationResult {
  // eslint-disable-next-line no-console
  console.log(
    "[Job] runGenerationJob",
    "saltStart=" + String(job.saltStart),
    "saltCount=" + String(job.saltCount),
    "finalizeSalt=" + String(job.finalizeSalt),
    "pinned=" + String(job.pinned.length),
  );
  if (job.finalizeSalt !== null) {
    // eslint-disable-next-line no-console
    console.log(
      "[Job] finalizeSalt",
      String(job.finalizeSalt),
      "computing necessary gates",
    );
    return { kind: "finalize", necessary: necessaryGatesOf(job) };
  }
  // eslint-disable-next-line no-console
  console.log(
    "[Job] scanning salts",
    String(job.saltStart) + " to " + String(job.saltStart + job.saltCount - 1),
  );
  return {
    kind: "scan",
    batch: scanSalts(jobContext(job), job.saltStart, job.saltCount),
  };
}

export function jobNeighborOf(
  job: GenerationJob,
  side: Side,
): SerialNeighbor | null {
  switch (side) {
    case "west":
      return job.west;
    case "east":
      return job.east;
    case "north":
      return job.north;
    case "south":
      return job.south;
  }
}
