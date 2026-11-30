/**
 * Batch processing engine for bulk interrogation against cached corpus.
 *
 * Reads questions from a file (one per line), runs each through rlmLoop
 * with cache enabled, and outputs JSONL to stdout with per-question results
 * and a final aggregate stats line.
 */
import { rlmLoop, type RLMOptions } from "./rlm.js";
import type { MikroConfig } from "./config.js";
import type { LoadedContext } from "./context.js";
export interface BatchResult {
    question: string;
    answer: string;
    status: "completed" | "failed" | "timed_out";
    timed_out?: boolean;
    failed?: boolean;
    error?: string;
    stats: {
        iterations: number;
        inputTokens: number;
        outputTokens: number;
        cost: number;
    };
}
export interface BatchAggregate {
    type: "aggregate";
    total_questions: number;
    completed: number;
    failed: number;
    timed_out: number;
    total_cost: number;
    cache_read_tokens: number;
    cache_savings: number | null;
}
export interface BatchOptions extends Partial<RLMOptions> {
    maxCost?: number;
    parallel?: number;
    /** Reserved for Gemini Batch API. Currently unimplemented (fails closed with exit code 2). */
    batchApi?: boolean;
    /** When true, use pgserve storage for large context handling. */
    storageMode?: boolean;
    /** Test seam for injecting a stub loop implementation. */
    loop?: typeof rlmLoop;
}
/**
 * Run a batch of questions from a file against the RLM loop.
 *
 * Each question is run with cache enabled so context is shared across all
 * questions via provider-level prompt caching. Results are emitted as JSONL
 * to stdout (one JSON object per line), with a final aggregate stats line.
 */
export declare function runBatch(questionsFile: string, context: LoadedContext | null, config: MikroConfig, options?: BatchOptions): Promise<BatchAggregate>;
//# sourceMappingURL=batch.d.ts.map