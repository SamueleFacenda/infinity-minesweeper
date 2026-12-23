import type { ChunkCoords, Gate } from "./coords.js";
import {
  MIN_CANDIDATE_SALTS,
  SCAN_BATCH_SALTS,
  chooseChunk,
  jobOf,
} from "./chunkgen.js";
import type { ChunkOutcome, GenerationContext } from "./chunkgen.js";
import type { ChunkRecord } from "./world.js";
import type { GenerationPool } from "./generationPool.js";

// why: the loss screen only needs the ground placed, so warming accepts
// the first valid layout of a wave instead of the full candidate scan
const WARM_CANDIDATE_SALTS = 1;

// What a scheduler may read and write on a terrain: the generated chunks
// are its state, and the opening pin is what every job rebuilds the seam
// with.
export interface ChunkHost {
  contextFor(chunk: ChunkCoords): GenerationContext;
  hasChunk(chunk: ChunkCoords): boolean;
  install(chunk: ChunkCoords, record: ChunkRecord): void;
  pinnedCells(): readonly (readonly [number, number])[];
}

// The candidates of the batches 0..settled-1: the scan only ever decides
// on a prefix of the salt order, so its answer depends on the salt space
// and not on how many workers walked it.
function prefixCandidates(
  batches: Map<number, readonly ChunkOutcome[]>,
  settled: number,
): ChunkOutcome[] {
  const candidates: ChunkOutcome[] = [];
  for (let batch = 0; batch < settled; batch += 1) {
    candidates.push(...(batches.get(batch) ?? []));
  }
  return candidates;
}

// The schedule of chunk generation. One chunk at a time answers the
// player in front of the spinner, and warming answers the view behind
// it: waves are the Chebyshev rings around a center, and two chunks of
// one ring never neighbor each other once the inner rings are placed, so
// a whole wave generates at once against one frozen world state.
export class GenerationScheduler {
  constructor(
    private readonly host: ChunkHost,
    private readonly pool: GenerationPool,
  ) {}

  async ensure(chunk: ChunkCoords): Promise<void> {
    if (this.host.hasChunk(chunk)) return;
    // eslint-disable-next-line no-console
    console.log(
      "[Scheduler] ensure",
      "chunk=" + String(chunk.x) + "," + String(chunk.y),
      "calling produce",
    );
    const record = await this.produce(
      this.host.contextFor(chunk),
      MIN_CANDIDATE_SALTS,
    );
    // eslint-disable-next-line no-console
    console.log(
      "[Scheduler] produce returned",
      "salt=" + String(record.salt),
      "density=" + String(record.density),
      "chunk=" + String(chunk.x) + "," + String(chunk.y),
    );
    this.host.install(chunk, record);
  }

  // why: warming answers the screen and no one waits for it, so the
  // promise is there for tests to hold and for callers to drop
  async warm(center: ChunkCoords, radius: number): Promise<void> {
    await this.warmRings(center, radius);
  }

  private async warmRings(center: ChunkCoords, radius: number): Promise<void> {
    for (let ring = 0; ring <= radius; ring += 1) {
      await this.warmRing(center, ring);
    }
  }

  private async warmRing(center: ChunkCoords, ring: number): Promise<void> {
    const pending = this.ringChunks(center, ring).filter(
      (chunk) => !this.host.hasChunk(chunk),
    );
    const records = await Promise.all(
      pending.map((chunk) =>
        this.produce(this.host.contextFor(chunk), WARM_CANDIDATE_SALTS),
      ),
    );
    pending.forEach((chunk, index) => {
      const record = records[index];
      if (record !== undefined) this.host.install(chunk, record);
    });
  }

  private async produce(
    context: GenerationContext,
    minimumCandidates: number,
  ): Promise<ChunkRecord> {
    const pinned = this.host.pinnedCells();
    const candidates = await this.scan(context, pinned, minimumCandidates);
    const best = chooseChunk(candidates);
    if (best === null) {
      throw new Error(
        `no valid layout for chunk ${String(context.chunk.x)},${String(context.chunk.y)}`,
      );
    }
    const necessary = await this.finalize(context, pinned, best);
    return {
      salt: best.salt,
      density: best.density,
      necessaryIncoming: necessary,
    };
  }

  // why: the stop is a salt prefix, not a wave — the scan halts at the
  // first batch boundary that already holds enough candidates, whatever
  // the pool size, so the same world places the same salt everywhere
  private async scan(
    context: GenerationContext,
    pinned: readonly (readonly [number, number])[],
    minimumCandidates: number,
  ): Promise<readonly ChunkOutcome[]> {
    const batches = new Map<number, readonly ChunkOutcome[]>();
    const running = new Map<number, Promise<number>>();
    const answer = (batch: number): Promise<number> =>
      this.collectBatch(context, pinned, batch).then((candidates) => {
        batches.set(batch, candidates);
        return batch;
      });
    let submitted = 0;
    let settled = 0;
    for (;;) {
      while (running.size < this.pool.size) {
        const batch = submitted;
        submitted += 1;
        running.set(batch, answer(batch));
        // eslint-disable-next-line no-console
        console.log(
          "[Scheduler.scan] submitted batch",
          "batch=" + String(batch),
          "salts=" +
            String(batch * SCAN_BATCH_SALTS) +
            "-" +
            String((batch + 1) * SCAN_BATCH_SALTS - 1),
        );
      }
      const finished = await Promise.race(running.values());
      running.delete(finished);
      while (batches.has(settled)) settled += 1;
      const candidates = prefixCandidates(batches, settled);
      // eslint-disable-next-line no-console
      console.log(
        "[Scheduler.scan] settled=" + String(settled),
        "submitted=" + String(submitted),
        "candidates=" +
          String(candidates.length) +
          "/" +
          String(minimumCandidates),
      );
      if (candidates.length >= minimumCandidates) {
        // eslint-disable-next-line no-console
        console.log(
          "[Scheduler.scan] DONE with",
          String(candidates.length),
          "candidates",
        );
        return candidates;
      }
    }
  }

  private async collectBatch(
    context: GenerationContext,
    pinned: readonly (readonly [number, number])[],
    batch: number,
  ): Promise<readonly ChunkOutcome[]> {
    const job = jobOf(context, {
      pinned,
      saltStart: batch * SCAN_BATCH_SALTS,
      saltCount: SCAN_BATCH_SALTS,
    });
    // eslint-disable-next-line no-console
    console.log("[Scheduler] pool.run for batch", String(batch));
    const results = await this.pool.run([job]);
    // eslint-disable-next-line no-console
    console.log("[Scheduler] pool.run returned for batch", String(batch));
    const result = results[0];
    return result?.kind === "scan" ? result.batch.candidates : [];
  }

  private async finalize(
    context: GenerationContext,
    pinned: readonly (readonly [number, number])[],
    best: ChunkOutcome,
  ): Promise<readonly Gate[]> {
    const results = await this.pool.run([
      jobOf(context, {
        pinned,
        saltStart: 0,
        saltCount: 0,
        finalizeSalt: best.salt,
      }),
    ]);
    const result = results[0];
    return result?.kind === "finalize" ? result.necessary : [];
  }

  private ringChunks(center: ChunkCoords, ring: number): ChunkCoords[] {
    const chunks: ChunkCoords[] = [];
    for (let y = center.y - ring; y <= center.y + ring; y += 1) {
      for (let x = center.x - ring; x <= center.x + ring; x += 1) {
        const onRing =
          Math.max(Math.abs(x - center.x), Math.abs(y - center.y)) === ring;
        if (onRing) chunks.push({ x, y });
      }
    }
    return chunks;
  }
}
