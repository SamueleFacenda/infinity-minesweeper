import { handleEngineMessage } from "./engine.js";
import type { EngineMessage, EngineReply, EngineSession } from "./engine.js";

// Dedicated engine thread: one World owner and no frames to protect, so a
// reveal answers at full speed while the main thread stays free to
// animate. Plain tsc emits this file next to the entry, and the client
// loads it as a module worker. The chunk generation search itself runs in
// a pool of smaller workers this thread owns, so a reveal costs the wall
// time of one search no matter how many salts it takes.

const session: EngineSession = { world: null };

// why: the worker global is not typed by the DOM lib under every
// compilation setup, so the two members this file needs are declared here
const scope = globalThis as unknown as {
  onmessage:
    ((event: MessageEvent<EngineMessage>) => void | Promise<void>) | null;
  postMessage: (message: EngineReply | EngineFailure) => void;
};

interface EngineFailure {
  readonly requestId: number;
  readonly error: string;
}

scope.onmessage = async (event: MessageEvent<EngineMessage>): Promise<void> => {
  try {
    const { requestId } = event.data;
    const replies = await handleEngineMessage(session, event.data);
    for (const reply of replies) scope.postMessage({ requestId, ...reply });
  } catch (error) {
    scope.postMessage({
      requestId: event.data.requestId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
