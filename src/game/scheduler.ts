import type { ChunkCoords, Gate } from "./coords.js";
import {
  MIN_CANDIDATE_SALTS,
  SCAN_BATCH_SALTS,
  chooseChunk,
  jobOf,
} from "./chunkgen.js";
import type {
  ChunkOutcome,
  GenerationContext,
  GenerationJob,
} from "./chunkgen.js";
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
    const record = await this.produce(
      this.host.contextFor(chunk),
      MIN_CANDIDATE_SALTS,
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

  // why: the scan walks whole waves of batches and stops at a wave edge,
  // so the candidate set never depends on which worker finished first
  private async scan(
    context: GenerationContext,
    pinned: readonly (readonly [number, number])[],
    minimumCandidates: number,
  ): Promise<readonly ChunkOutcome[]> {
    const candidates: ChunkOutcome[] = [];
    let firstBatch = 0;
    while (candidates.length < minimumCandidates) {
      const results = await this.pool.run(
        this.batchJobs(context, pinned, firstBatch, this.pool.size),
      );
      for (const result of results) {
        if (result.kind === "scan") candidates.push(...result.batch.candidates);
      }
      firstBatch += this.pool.size;
    }
    return candidates;
  }

  private batchJobs(
    context: GenerationContext,
    pinned: readonly (readonly [number, number])[],
    firstBatch: number,
    batchCount: number,
  ): readonly GenerationJob[] {
    const jobs: GenerationJob[] = [];
    for (let batch = 0; batch < batchCount; batch += 1) {
      jobs.push(
        jobOf(context, {
          pinned,
          saltStart: (firstBatch + batch) * SCAN_BATCH_SALTS,
          saltCount: SCAN_BATCH_SALTS,
        }),
      );
    }
    return jobs;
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
