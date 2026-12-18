import { describe, expect, it } from "vitest";
import { handleEngineMessage } from "../../src/engine.js";
import type {
  EngineMessage,
  EngineReply,
  EngineSession,
} from "../../src/engine.js";
import { neighborCoords, parseKey } from "../../src/game/coords.js";
import { GenerationPool } from "../../src/game/generationPool.js";
import { solve } from "../../src/game/solver.js";

// The handler answers requests against one world. Two sessions of the same
// seed answer identically, and every request that reaches the world is
// answered with the state it leaves behind.

function session(): EngineSession {
  return { world: null, pool: new GenerationPool() };
}

async function send(
  target: EngineSession,
  gameId: number,
  request: EngineMessage["request"],
): Promise<readonly EngineReply[]> {
  return handleEngineMessage(target, { requestId: 1, gameId, request });
}

function stateOf(replies: readonly EngineReply[]): EngineReply {
  const reply = replies[0];
  if (reply?.kind !== "state") throw new Error("expected a state reply");
  return reply;
}

describe("engine handler", () => {
  it("starts a new world empty and playing", async () => {
    const target = session();
    const reply = stateOf(
      await send(target, 1, { kind: "new", seed: 42, density: 0.12 }),
    );
    if (reply.kind !== "state") return;
    expect(reply.snapshot.status).toBe("playing");
    expect(reply.snapshot.revealed.size).toBe(0);
    expect(reply.snapshot.terrain.seed).toBe(42);
    expect(reply.snapshot.terrain.density).toBe(0.12);
  });

  it("reveals through the flood and reports the changed cells", async () => {
    const target = session();
    await send(target, 1, { kind: "new", seed: 42, density: 0.12 });
    const reply = stateOf(
      await send(target, 1, { kind: "reveal", x: 0, y: 0 }),
    );
    if (reply.kind !== "state") return;
    const snapshot = reply.snapshot;
    expect(snapshot.status).toBe("playing");
    expect(snapshot.revealed.size).toBeGreaterThan(0);
    expect(snapshot.lastRevealed.length).toBe(snapshot.revealed.size);
    expect(snapshot.revealed.get("0,0")).toBe(0);
  }, 20_000);

  it("flags and reports the placement once", async () => {
    const target = session();
    await send(target, 1, { kind: "new", seed: 42, density: 0.12 });
    await send(target, 1, { kind: "reveal", x: 0, y: 0 });
    const placed = stateOf(
      await send(target, 1, { kind: "flag", x: 30, y: 30 }),
    );
    if (placed.kind !== "state") return;
    expect(placed.flag).toEqual({ x: 30, y: 30, placed: true });
    expect(placed.snapshot.flags.has("30,30")).toBe(true);

    const removed = stateOf(
      await send(target, 1, { kind: "flag", x: 30, y: 30 }),
    );
    if (removed.kind !== "state") return;
    expect(removed.flag).toEqual({ x: 30, y: 30, placed: false });
    expect(removed.snapshot.flags.size).toBe(0);

    const ignored = stateOf(
      await send(target, 1, { kind: "flag", x: 0, y: 0 }),
    );
    if (ignored.kind !== "state") return;
    expect(ignored.flag).toBeUndefined();
  }, 20_000);

  it("hints a cell the world knows is safe", async () => {
    const target = session();
    await send(target, 1, { kind: "new", seed: 42, density: 0.12 });
    await send(target, 1, { kind: "reveal", x: 0, y: 0 });
    const replies = await send(target, 1, { kind: "hint" });
    const reply = replies[0];
    if (reply?.kind !== "hint") throw new Error("expected a hint reply");
    expect(reply.hint).not.toBeNull();
    const world = target.world;
    if (world === null || reply.hint === null) throw new Error("no world");
    expect(world.isRevealed(reply.hint.x, reply.hint.y)).toBe(false);
    expect(world.terrain.mineAt(reply.hint.x, reply.hint.y)).toBe(false);
  }, 20_000);

  it("chords a satisfied number into its unknowns", async () => {
    const target = session();
    await send(target, 1, { kind: "new", seed: 42, density: 0.12 });
    await send(target, 1, { kind: "reveal", x: 0, y: 0 });
    const world = target.world;
    if (world === null) throw new Error("no world");
    const { mines } = solve(world.revealedView);
    const entry = [...world.revealedView].find(([key, count]) => {
      if (count === 0) return false;
      const cell = parseKey(key);
      let unknownMines = 0;
      let unknowns = 0;
      for (const [nx, ny] of neighborCoords(cell.x, cell.y)) {
        if (world.isRevealed(nx, ny) || world.isFlagged(nx, ny)) continue;
        unknowns += 1;
        if (mines.has(`${String(nx)},${String(ny)}`)) unknownMines += 1;
      }
      return unknownMines === count && unknowns > count;
    });
    expect(entry).toBeDefined();
    if (entry === undefined) return;
    const cell = parseKey(entry[0]);
    for (const mineKey of mines) {
      const mine = parseKey(mineKey);
      if (Math.abs(mine.x - cell.x) <= 1 && Math.abs(mine.y - cell.y) <= 1) {
        await send(target, 1, { kind: "flag", x: mine.x, y: mine.y });
      }
    }
    const before = world.revealedCount;
    const reply = stateOf(
      await send(target, 1, { kind: "chord", x: cell.x, y: cell.y }),
    );
    if (reply.kind !== "state") return;
    expect(reply.snapshot.status).toBe("playing");
    expect(reply.snapshot.revealed.size).toBeGreaterThan(before);
  }, 20_000);

  it("answers a free request with the cell it opened", async () => {
    const target = session();
    await send(target, 1, { kind: "new", seed: 42, density: 0.12 });
    const empty = stateOf(await send(target, 1, { kind: "free" }));
    if (empty.kind !== "state") return;
    expect(empty.freeCell).toBeNull();

    await send(target, 1, { kind: "reveal", x: 0, y: 0 });
    const opened = stateOf(await send(target, 1, { kind: "free" }));
    if (opened.kind !== "state") return;
    const cell = opened.freeCell;
    if (cell === null || cell === undefined) return;
    expect(
      opened.snapshot.revealed.has(`${String(cell.x)},${String(cell.y)}`),
    ).toBe(true);
  }, 20_000);

  it("keeps two sessions of one seed identical", async () => {
    const first = session();
    const second = session();
    await send(first, 1, { kind: "new", seed: 99, density: 0.12 });
    await send(second, 1, { kind: "new", seed: 99, density: 0.12 });
    const one = stateOf(await send(first, 1, { kind: "reveal", x: 4, y: -3 }));
    const two = stateOf(await send(second, 1, { kind: "reveal", x: 4, y: -3 }));
    if (one.kind !== "state" || two.kind !== "state") return;
    expect([...one.snapshot.revealed]).toEqual([...two.snapshot.revealed]);
    expect(one.snapshot.terrain).toEqual(two.snapshot.terrain);
  }, 20_000);

  it("ignores requests once the world is lost", async () => {
    const target = session();
    await send(target, 1, { kind: "new", seed: 7, density: 0.15 });
    const world = target.world;
    if (world === null) throw new Error("no world");
    await send(target, 1, { kind: "reveal", x: 0, y: 0 });
    let mine: { x: number; y: number } | null = null;
    for (let x = 0; x <= 15 && mine === null; x += 1) {
      for (let y = 0; y <= 15; y += 1) {
        if (!world.isRevealed(x, y) && world.terrain.mineAt(x, y)) {
          mine = { x, y };
          break;
        }
      }
    }
    expect(mine).not.toBeNull();
    if (mine === null) return;
    const reply = stateOf(
      await send(target, 1, { kind: "reveal", x: mine.x, y: mine.y }),
    );
    if (reply.kind !== "state") return;
    expect(reply.snapshot.status).toBe("lost");
    expect(reply.snapshot.explodedAt).toEqual(mine);

    const after = stateOf(
      await send(target, 1, { kind: "reveal", x: 1, y: 1 }),
    );
    if (after.kind !== "state") return;
    expect(after.snapshot.revealed.size).toBe(reply.snapshot.revealed.size);
  }, 20_000);
});
