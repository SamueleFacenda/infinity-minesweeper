# World engine design

## Purpose

An infinite minesweeper world that is deterministic, fast to expand, and
solvable by deduction alone. Chunks are generated on demand around the
player; a fixed-width seam between chunks carries directional gates; every
generated chunk is validated to be fully solvable from the gates that lead
into it.

## Interface

| Entry point                                     | Role                                                                                                                                               |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/game/world.ts` — `World`                   | Game state: `reveal`, `revealCells`, `chord`, `toggleFlag`, `hint`, `free`, `deductionState`, `terrainTable`, `warmLoss`, `revealedView`, `status` |
| `src/game/world.ts` — `Terrain`                 | Where mines are: seam mines from the game seed, chunk interiors from the chosen salt and density                                                   |
| `src/game/scheduler.ts` — `GenerationScheduler` | `ensure(chunk)` for the chunk in front of the player, `warm(center, radius)` for the screen                                                        |
| `src/game/generationPool.ts` — `GenerationPool` | Validation slots (module workers, in-process fallback) running `runGenerationJob`                                                                  |
| `src/engine.ts`                                 | Adapter between the UI protocol and `World`                                                                                                        |
| `src/generation.worker.ts`                      | Worker entry point: one `GenerationJob` in, one `GenerationResult` out                                                                             |

The UI protocol (`EngineRequest` / `EngineReply` / `EngineMessage`) and the
snapshot contract (`BoardView`, `EngineSnapshot`, `TerrainTable`) are
unchanged; the renderer reads the same view as before.

## Behavior

### Geometry

`CHUNK_SIDE = 14`, `SEAM_WIDTH = 2`, `CHUNK_STRIDE = 16` (`src/game/coords.ts`).
A chunk's own region is its 14×14 interior plus the first seam thickness on
every side. The seam is a 2-wide grid network between chunk interiors: a
vertical run of two columns west and east of each chunk column, a
horizontal run of two rows north and south of each chunk row, crossing in
2×2 intersections. Intersections are never mines and count as known-safe
cells. The second thickness of the seam belongs to the neighbouring chunk.

### Gates

A gate is directional and defined purely on the seam (`src/game/seam.ts`,
`src/game/coords.ts`):

- a run of at least `MIN_GATE_RUN = 2` consecutive **number** cells in the
  **entering** chunk's layer of the seam, and
- each run cell within ±1 position of a **number** crossbar cell in the
  **back** chunk's layer of the seam.

A gate opens toward the chunk whose layer holds the run, as soon as the
back chunk is solved, whatever the back chunk contains. The crossbar's
value counts its 8 neighbours; once the back chunk is revealed, five of
those eight are known, so the three run cells must carry
`value − known mines = 0` mines and are all forced safe. The theorem holds
for any back-chunk layout, which is what makes a chunk depend on its
neighbours only through their gates.

### Seam generation

`src/game/seam.ts`. Seam mines come from a hash of the game seed at the
difficulty density (constant — the seam has no spread). Each segment is
generated at the smallest nonce whose layout holds at least one gate in
each direction. The seam is never re-rolled afterwards; chunk generation
must live with the seam it is given.

### Chunk generation

`src/game/chunkgen.ts`, `src/game/distribution.ts`, `src/game/deduce.ts`.

A candidate layout is a salt plus a density drawn from a normal
distribution around the difficulty density, clamped to
`[DENSITY_FLOOR, DENSITY_CAP]`. Interior mines are
`cellHash(seed, salt, x, y) < density`.

Validation runs the windowed deduction engine on the 20×20 window of
interior + two seam thicknesses:

- **V1 solvability** — every cell of the interior and the first seam
  thickness is deduced from the incoming gates. A defined neighbour
  contributes its whole back layer (a solved neighbour really reveals it);
  an undefined neighbour contributes only its entering gates' run cells,
  because a crossbar value is not knowable before that chunk exists. The
  first chunk also opens on an artificial 3×3 area of zeros, kept
  mine-free together with the 5×5 block around the first click.
- **Necessary gates** — for each defined side, every gate the neighbour
  proved necessary must be reachable from this chunk's incoming gates.
- **V3 exits** — for each side whose neighbour is undefined, at least one
  leaving gate must be reachable from an incoming gate of a different
  side.

Selection scans salts in batches of `SCAN_BATCH_SALTS` and stops at the
first batch prefix holding at least `MIN_CANDIDATE_SALTS` valid
candidates; the best candidate wins by reached-gate count, then exit
sides, then lowest salt. The search never gives up and never falls back to
a special layout; the loading spinner covers the wait.

`src/game/scheduler.ts` schedules generation: one chunk at a time for the
player, Chebyshev rings for warming. Chunks of one ring are mutually
undefined neighbours, so a ring validates in parallel against one frozen
world state. The scan stops on a salt prefix rather than a wave, so the
chosen salt is the same whatever the pool size and whatever order the
workers answer in.

### Reveals

Revealing is honest: a click on a mine loses, anything else reveals and
floods through zeros. A cell at the far seam layer may belong to the
neighbour chunk, so opening a cell first generates its own chunk and, at
the far layer, the neighbour and the diagonal at a corner. Each action may
generate at most `FLOOD_CHUNK_LIMIT` new chunks, so a chain of empty
chunks cannot run away. `hint` and `free` use `src/game/solver.ts` on the
live revealed state.

## Configuration

| Constant               | Value | Where               | Meaning                                                     |
| ---------------------- | ----- | ------------------- | ----------------------------------------------------------- |
| `CHUNK_SIDE`           | 14    | coords.ts           | Interior edge of a chunk                                    |
| `SEAM_WIDTH`           | 2     | coords.ts           | Seam thickness on each side                                 |
| `MIN_GATE_RUN`         | 2     | seam.ts             | Shortest run that counts as a gate                          |
| `DENSITY_SIGMA_RATIO`  | 0.35  | distribution.ts     | σ of the chunk density normal, as a fraction of μ           |
| `DENSITY_FLOOR`        | 0.04  | distribution.ts     | Lowest chunk density after clamping                         |
| `DENSITY_CAP`          | 0.5   | distribution.ts     | Highest chunk density after clamping                        |
| `WINDOW_INSET`         | 3     | deduce.ts           | Seam thickness the validation window holds on each side     |
| `MAX_ROUNDS`           | 400   | deduce.ts           | Deduction rounds before the window is declared unresolvable |
| `ARTIFICIAL_RADIUS`    | 2     | deduce.ts, world.ts | Half-width of the first-chunk opening and its 5×5 pin       |
| `EXIT_CELLS_REQUIRED`  | 1     | chunkgen.ts         | Run cells a single entry gate must reach for a partial exit |
| `MIN_CANDIDATE_SALTS`  | 24    | chunkgen.ts         | Candidates the scan collects before choosing                |
| `SCAN_BATCH_SALTS`     | 8     | chunkgen.ts         | Salts per validation job                                    |
| `WARM_CANDIDATE_SALTS` | 1     | scheduler.ts        | Candidates warming accepts per chunk                        |
| `MAX_POOL_SIZE`        | 6     | generationPool.ts   | Validation slots                                            |
| `FLOOD_CHUNK_LIMIT`    | 6     | world.ts            | New chunks one action may generate                          |
| `LOSS_WARM_RADIUS`     | 1     | world.ts            | Ring warmed after a loss, for the loss screen               |

## Dependencies

`src/game/deduce.ts` is the windowed deduction engine (constraint
propagation, subset rule, bounded enumeration of components). It is
cross-tested against `src/game/solver.ts`: it never marks a true mine safe
and never contradicts the reference solver on the cells it resolves.
`solver.ts` remains the engine behind hints and free cells.

## Examples

Generating the chunk a click lands in, through the scheduler:

```ts
const scheduler = new GenerationScheduler(host, pool);
await scheduler.ensure({ x: 3, y: -2 });
```

Asking what the visible board proves safe (the player who never guesses):

```ts
const safe = [...solve(world.revealedView).safe];
await world.revealCells(safe);
```
