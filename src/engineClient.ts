import { handleEngineMessage } from "./engine.js";
import type {
  EngineMessage,
  EngineReply,
  EngineRequest,
  EngineSession,
  FlagPlacement,
} from "./engine.js";
import type { Cell } from "./game/coords.js";
import { GenerationPool } from "./game/generationPool.js";
import { SnapshotView } from "./game/snapshot.js";
import type { EngineSnapshot } from "./game/snapshot.js";

// One transport. The engine handler is a plain function on the calling
// thread and its only heavy work runs in a pool of validation workers, so
// the game needs no worker of its own: this client drives the handler
// in-process and the same code serves every environment.

export type EngineOutcome =
  | {
      readonly kind: "state";
      readonly snapshot: EngineSnapshot;
      readonly flag?: FlagPlacement;
      readonly freeCell?: Cell | null;
    }
  | { readonly kind: "hint"; readonly hint: Cell | null };

export interface EngineClient {
  readonly view: SnapshotView;
  request(request: EngineRequest): Promise<EngineOutcome | null>;
  newGame(seed: number, density: number): Promise<EngineOutcome | null>;
  // why: the loss screen reads the ground of every cell in view, so the
  // world places the ring around the blown cell behind the overlay
  warmAfterLoss(cell: Cell): void;
}

export function createEngineClient(): EngineClient {
  return new LocalEngineClient();
}

export class LocalEngineClient implements EngineClient {
  readonly view = new SnapshotView();
  private readonly session: EngineSession = {
    world: null,
    pool: new GenerationPool(),
  };
  private gameId = 0;

  request(request: EngineRequest): Promise<EngineOutcome | null> {
    const message: EngineMessage = {
      requestId: 1,
      gameId: this.gameId,
      request,
    };
    return handleEngineMessage(this.session, message).then((replies) => {
      let outcome: EngineOutcome | null = null;
      for (const reply of replies) {
        outcome = this.dispatch(reply);
      }
      return outcome;
    });
  }

  newGame(seed: number, density: number): Promise<EngineOutcome | null> {
    this.gameId += 1;
    this.view.reset();
    return this.request({ kind: "new", seed, density });
  }

  warmAfterLoss(cell: Cell): void {
    const world = this.session.world;
    if (world !== null) world.warmLoss(cell);
  }

  private dispatch(reply: EngineReply): EngineOutcome | null {
    if (reply.gameId !== this.gameId) return null;
    if (reply.kind === "state") this.view.update(reply.snapshot);
    return outcomeOf(reply);
  }
}

function outcomeOf(reply: EngineReply): EngineOutcome {
  return reply.kind === "hint"
    ? { kind: "hint", hint: reply.hint }
    : {
        kind: "state",
        snapshot: reply.snapshot,
        flag: reply.flag,
        freeCell: reply.freeCell,
      };
}
