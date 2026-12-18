# Minesweeper∞

**Infinite-board minesweeper that never asks you to guess.**

An endless minesweeper board generated lazily and deterministically from a
seed: the world is a lattice of chunks separated by a fixed-width seam, and
every generated chunk is validated to be solvable by deduction alone from
the gates that lead into it, so a logical next move always exists. Modern
flat design, one-click chording, six difficulty tiers up to a brutal 40%
mine density, synthesized sound, theming, and a local leaderboard.

![Gameplay screenshot](docs/screenshot.png)

## Features

- **Infinite board** - the grid extends without limit in every direction;
  the seam comes straight from the seed and each chunk from a searched
  placement, so nothing is stored until you explore it
- **No guessing** - a chunk is generated only when a validation pass proves
  the whole chunk deducible from the gates in front of it, and every seam
  segment carries a gate in each direction, so play crosses chunk borders
  by deduction alone: no re-rolls, no guess zones, no search on a reveal
- **Deterministic solving aids** - a Hint button (or `H`) highlights a
  cell that is provably safe right now, and a Free cell button (or `F`)
  opens one guaranteed-safe cell when the frontier offers no certain move,
  so a run never has to end in a guess
- **Fast controls** - click a satisfied number to chord (auto-disclose
  neighbors), click a number whose remaining unknowns are all mines to
  auto-fill flags; drag to pan, wheel to zoom
- **Six difficulties** - from Easy to Insane (see table below)
- **Local leaderboard** - biggest run (tiles cleared) and fastest time to
  200 tiles, per difficulty, stored in your browser
- **First click is always safe** - every game opens with a safe area
- **Theming** - two palettes (Nord and warm charcoal) plus six accent
  colors, switchable in-game and persisted per browser; the board, HUD and
  buttons all follow the accent
- **Sound** - WebAudio-synthesized feedback with no audio files: flags
  click, reveals crunch (deeper as the flood grows), a loss rings out
- **Flag-first mode** - a HUD toggle swaps short-click/right-click (and
  tap/long-press) between flag and open; numbers always chord
- **Mobile-ready** - one-finger drag pans, two-finger pinch zooms, a short
  tap acts, a long press flags; all animation yields to
  `prefers-reduced-motion`
- **Loss review** - a taunting end screen, then an Inspect board button
  that leaves the final board pannable and zoomable with wrong flags
  crossed out

## Controls

| Action            | Control                              |
| ----------------- | ------------------------------------ |
| Reveal a cell     | Left click                           |
| Flag / unflag     | Right click                          |
| Chord / auto-fill | Left click on a revealed number      |
| Swap flag/open    | Flag first toggle (top bar)          |
| Hint              | `H` or the Hint button               |
| Free cell         | `F` or the Free cell button          |
| Pan               | Drag, or arrow keys                  |
| Zoom              | Mouse wheel, or pinch                |
| New game          | `N` or the New game button           |
| Difficulty        | Dropdown in the top bar              |
| Leaderboard       | Leaderboard button                   |
| Theme / accent    | Nord/Charcoal button and accent dots |
| Inspect board     | Button on the end screen             |

## Difficulties

| Tier   | Mine density | Notes                                          |
| ------ | ------------ | ---------------------------------------------- |
| Easy   | 12%          | matches the classic Beginner board (12.3%)     |
| Medium | 20%          | past classic Intermediate (15.6%)              |
| Hard   | 25%          | past classic Expert (20.6%)                    |
| Expert | 30%          | every frontier needs subset logic              |
| Evil   | 35%          | deep deduction; the salt search works hardest  |
| Insane | 40%          | dense mine walls; generation takes the longest |

Density is the settled mine fraction of generated terrain, not a nominal
parameter: each chunk draws its density from a normal distribution around
the tier value, clamped to a floor and a cap, so the board you play lands
near the percentage in the table while stretches alternate sparse and
tense. The classic reference ladder (Beginner 9×9/10 = 12.3%,
Intermediate 16×16/40 = 15.6%, Expert 30×16/99 = 20.6%) is the community
standard; the tiers past Expert are our own calibration - past that point
no universal standard exists, only custom boards and "evil" no-guess modes
like minesweeper.online's (see References).

## How the no-guess engine works

1. The world is chunks of 14×14 cells separated by a 2-wide seam grid. A
   chunk's own region is its interior plus the first seam thickness; the
   second thickness belongs to the neighbouring chunk. The seam's mines are
   a hash of the game seed at the difficulty density, and the 2×2
   intersections where seams cross are never mines.
2. **Gates** are T-shaped openings in the seam: a run of number cells in
   one chunk's seam layer, each within one position of a number crossbar in
   the neighbouring chunk's layer. A gate opens toward the chunk that holds
   the run as soon as the neighbouring chunk is solved - whatever that
   neighbour contains. The crossbar's count covers its eight neighbours;
   five are known once the neighbour is revealed, so the three run cells
   carry zero mines and are forced safe. Gates are what lets play cross a
   chunk border by deduction, and they are the only thing a chunk depends
   on its neighbours for.
3. A chunk's interior mines are `cellHash(seed, salt, x, y) < density`. The
   salt is searched; the density is drawn from a normal distribution around
   the difficulty density and clamped to a floor and a cap, so some
   stretches run sparse and others tense while the settled fraction stays
   near the tier.
4. A candidate placement is validated by the same deduction the solver
   runs: every cell of the interior and the first seam thickness must be
   deducible from the incoming gates (a solved neighbour really reveals its
   whole back layer; an unsolved one contributes only its gates' run
   cells), every gate a defined neighbour proved necessary must be
   reachable, and each side whose neighbour is not generated yet must
   expose at least one exit gate reachable from an entry gate of another
   side. The first chunk opens on an artificial 3×3 of zeros.
5. The search walks candidate salts in batches and keeps the best of at
   least 24 valid candidates - by the number of gates reached, then exit
   sides, then the lowest salt. It never re-rolls the seam, never falls
   back to a special layout, and never gives up; a "Generating board..."
   spinner covers the wait, longest on the deep tiers where valid
   placements are rare.
6. Validation runs in a pool of worker threads over the candidate salts:
   one chunk at a time for the player, Chebyshev rings around the view for
   the screen. The scan stops at a batch prefix, so the chunk a world
   places depends on the salt space alone - not on the pool size or the
   order the workers answer in - and the same seed and the same clicks
   rebuild the same world on every machine.
7. Reveals are honest: a click on a mine loses, anything else opens and
   floods through zeros, and opening a cell at the far seam layer first
   generates the chunk it belongs to. The first click still opens a safe
   3×3.
8. Hint and the Free cell run the solver on the live board: the solver
   propagates per-cell mine bounds (lower and upper) across the whole
   frontier until they stop tightening, then enumerates small unresolved
   components exactly - so beyond the basic rules it also proves cells safe
   that single-point and subset reasoning alone cannot reach.

The engine lives on the calling thread - a reveal costs a flood, not a
search - and answers the UI with snapshots: a read-only copy of what the
renderer and the HUD need (revealed counts, flags, plus the terrain table
that answers `isMine` for the loss screen). The terrain table comes from
the chunk records the world has generated, so an unvisited chunk shows no
mines until play reaches it and the loss screen warms the ring around the
explosion. Every soundness invariant stays inside the engine; only the
view crosses. The design in full reads in `docs/engine-design.md`.

## Build and run

Everything runs through nix; the site itself has zero runtime
dependencies (plain TypeScript compiled by `tsc`, native ES modules).

```sh
nix develop                           # dev shell
nix build .#site                      # static site in ./result
just serve                            # build + serve on http://localhost:8080
nix develop -c bash -c 'npm ci && npm test'   # unit tests (vitest)
nix flake check                       # full gate: build + pre-commit hooks
```

Pushing to `main` deploys to GitHub Pages via CI (enable "GitHub Pages via
GitHub Actions" once in the repository settings).

## References

- Simon Tatham's no-guess Mines - the classic perturbation-based
  generator/solver: https://www.chiark.greenend.org.uk/~sgtatham/puzzles/js/mines.html
- Minesweeper Online - no-guess mode and the Evil tier:
  https://minesweeper.online/help/gameplay
- Difficulty ladder reference: https://minesweeperblast.com/minesweeper-difficulty-levels/
- Approaches to creating solvable Minesweeper instances (CSP-based
  solver and generator study):
  https://doc.neuro.tu-berlin.de/bachelor/2024-BA-BenediktKunz.pdf
- Algorithms for Minesweeper Game Grid Generation:
  https://minesweepergame.com/math/algorithms-for-minesweeper-game-grid-generation-2017.pdf

## Who built this

This project was designed and implemented by **opencode**, an AI coding
agent, working under human direction and review - including the game
engine, solver, generator, UI, tests, nix packaging, and this README.

Two models did that work, both served through the NVIDIA NIM free API:

- **GLM**, trained by z.ai - the original implementation
- **StepFun AI Step 5 Preview**, trained by StepFun - later repair,
  review, and release

**Disclaimer:** this is AI-generated code. It ships with a test suite and
CI, and the game engine is deterministic, but like any AI-written software
it may contain bugs or design choices a human author might have made
differently. Review before depending on it for anything serious. It is a
game; the stakes are your spare time.

## License

EUPL-1.2
