import type { Cell } from "./game/coords.js";
import type { EngineSnapshot } from "./game/snapshot.js";
import { World } from "./game/world.js";

// The engine answers requests about one infinite game. The layout is a
// pure function of the seed, so no invariant lives behind a thread
// boundary: the handler is a plain function and the same code drives the
// worker and the in-process fallback client. Reveals are honest and cost a
// flood, not a search, so the only latency a request can carry is the
// generation of the chunk the click lands in.

export type EngineRequest =
  | { readonly kind: "new"; readonly seed: number; readonly density: number }
  | { readonly kind: "reveal"; readonly x: number; readonly y: number }
  | { readonly kind: "chord"; readonly x: number; readonly y: number }
  | { readonly kind: "flag"; readonly x: number; readonly y: number }
  | { readonly kind: "free" }
  | { readonly kind: "hint" };

// the requests a player action produces; "new" is a lifecycle call and
// "hint" reads without mutating
export type EngineAction = Extract<
  EngineRequest,
  { readonly kind: "reveal" | "chord" | "flag" | "free" }
>;

export interface FlagPlacement {
  readonly x: number;
  readonly y: number;
  readonly placed: boolean;
}

export type EngineReply =
  | {
      readonly kind: "state";
      readonly gameId: number;
      readonly snapshot: EngineSnapshot;
      readonly flag?: FlagPlacement;
      readonly freeCell?: Cell | null;
    }
  | {
      readonly kind: "hint";
      readonly gameId: number;
      readonly hint: Cell | null;
    };

// why: gameId separates games across restarts, so a reply of a superseded
// game is dropped instead of applied over the fresh one
export interface EngineMessage {
  readonly requestId: number;
  readonly gameId: number;
  readonly request: EngineRequest;
}

export interface EngineSession {
  world: World | null;
}

export async function handleEngineMessage(
  session: EngineSession,
  message: EngineMessage,
): Promise<readonly EngineReply[]> {
  const { gameId, request } = message;
  switch (request.kind) {
    case "new": {
      const world = new World(request.seed, request.density);
      session.world = world;
      return [stateReply(world, gameId)];
    }
    case "reveal": {
      const world = requireWorld(session);
      await world.reveal(request.x, request.y);
      return [stateReply(world, gameId)];
    }
    case "chord": {
      const world = requireWorld(session);
      await world.chord(request.x, request.y);
      return [stateReply(world, gameId)];
    }
    case "flag": {
      const world = requireWorld(session);
      const outcome = world.toggleFlag(request.x, request.y);
      if (outcome === null) return [stateReply(world, gameId)];
      return [
        stateReply(world, gameId, {
          flag: { x: request.x, y: request.y, placed: outcome.placed },
        }),
      ];
    }
    case "free": {
      const world = requireWorld(session);
      const cell = await world.free();
      return [stateReply(world, gameId, { freeCell: cell })];
    }
    case "hint": {
      const world = requireWorld(session);
      return [{ kind: "hint", gameId, hint: world.hint() }];
    }
  }
}

function requireWorld(session: EngineSession): World {
  const world = session.world;
  if (world === null) throw new Error("engine session has no world");
  return world;
}

function stateReply(
  world: World,
  gameId: number,
  extra?: {
    readonly flag?: FlagPlacement;
    readonly freeCell?: Cell | null;
  },
): EngineReply {
  return {
    kind: "state",
    gameId,
    snapshot: snapshotOf(world),
    ...extra,
  };
}

function snapshotOf(world: World): EngineSnapshot {
  const state = world.deductionState();
  return {
    status: world.status,
    explodedAt: world.explodedAt,
    revealed: new Map(world.revealedView),
    flags: new Set(world.flagView),
    lastRevealed: world.lastRevealed,
    lastFlagged: world.lastFlagged,
    certainMove: state.certainMove,
    guessCells: state.guessCells,
    terrain: world.terrainTable(),
  };
}
