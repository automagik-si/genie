/**
 * Batch processing engine for bulk interrogation against cached corpus.
 *
 * Reads questions from a file (one per line), runs each through rlmLoop
 * with cache enabled, and outputs JSONL to stdout with per-question results
 * and a final aggregate stats line.
 */

import { readFile } from "node:fs/promises";
import {
  EMPTY_RESPONSES_BUDGET_HIT,
  rlmLoop,
  RLMRunError,
  TIMEOUT_ANSWER,
  TIMEOUT_BUDGET_HIT,
  type RLMOptions,
} from "./rlm.js";
import type { MikroConfig } from "./config.js";
import type { LoadedContext } from "./context.js";
import { PgStorage } from "./storage.js";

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
export async function runBatch(
  questionsFile: string,
  context: LoadedContext | null,
  config: MikroConfig,
  options: BatchOptions = {}
): Promise<BatchAggregate> {
  // Fail closed when --batch-api is requested rather than billing full-price interactive API calls.
  if (options.batchApi) {
    const err = new Error(
      "mikro batch: --batch-api (Gemini Batch API) is not implemented; standard execution declined to prevent full-price interactive billing."
    ) as Error & { exitCode?: number };
    err.exitCode = 2;
    throw err;
  }

  const concurrency = options.parallel ?? 1;
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw Object.assign(
      new Error(`mikro batch: --parallel must be an integer >= 1 (got ${options.parallel})`),
      { exitCode: 1 }
    );
  }

  if (
    options.maxCost !== undefined &&
    options.maxCost !== null &&
    (typeof options.maxCost !== "number" || !Number.isFinite(options.maxCost) || options.maxCost < 0)
  ) {
    throw Object.assign(
      new Error(`mikro batch: --max-cost must be a finite number >= 0 (got ${options.maxCost})`),
      { exitCode: 1 }
    );
  }

  // Read questions from file (one per line, skip empty lines and comments)
  const content = await readFile(questionsFile, "utf-8");
  const questions = content
    .split("\n")
    .map((q) => q.trim())
    .filter((q) => q.length > 0 && !q.startsWith("#"));

  if (questions.length === 0) {
    console.error("mikro batch: no questions found in file");
    process.exit(1);
  }

  const loopFn = options.loop ?? rlmLoop;
  const useCache = options.cache ?? true;
  const useStorage = options.storageMode ?? false;
  const hasMaxCost = options.maxCost !== undefined && options.maxCost !== null;

  let totalCost = 0;
  let totalCacheReadTokens = 0;
  let completed = 0;
  let failedCount = 0;
  let timedOutCount = 0;
  let nextIndex = 0;
  let budgetStopped = false;
  let flushCursor = 0;

  const slots: Array<BatchResult | null | undefined> = new Array(questions.length).fill(undefined);

  const flushReady = (): void => {
    while (flushCursor < questions.length) {
      const slot = slots[flushCursor];
      if (slot === undefined) break;
      if (slot !== null) {
        console.log(JSON.stringify(slot));
      }
      flushCursor++;
    }
  };

  // When storage mode is enabled, start and ingest a single batch-owned PgStorage
  // before spawning workers so concurrent questions share one pgserve server and
  // one ingested `records` table while each loop attaches its own pg.Client.
  const willExecute = !(hasMaxCost && totalCost >= options.maxCost!);
  let ownedStorage: PgStorage | undefined;
  let sharedStorage: PgStorage | undefined = options.sharedStorage;
  let sharedStorageRecordCount: number | undefined = options.storageRecordCount;

  try {
    if (useStorage && !sharedStorage && !options.loop && willExecute) {
      ownedStorage = new PgStorage();
      await ownedStorage.start(config.storage);
      if (context) {
        sharedStorageRecordCount = await ownedStorage.ingest(context);
        if (options.verbose) {
          process.stderr.write(
            `mikro batch: ingested ${sharedStorageRecordCount} records into shared pgserve storage\n`
          );
        }
      }
      sharedStorage = ownedStorage;
    }

    const workerCount = Math.min(concurrency, questions.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (true) {
        if (budgetStopped || (hasMaxCost && totalCost >= options.maxCost!)) {
          if (!budgetStopped && hasMaxCost && totalCost >= options.maxCost!) {
            budgetStopped = true;
            console.error(
              `mikro batch: budget exceeded ($${totalCost.toFixed(4)} >= $${options.maxCost!.toFixed(4)}), stopping after ${completed}/${questions.length} questions`
            );
          }
          break;
        }

        const idx = nextIndex++;
        if (idx >= questions.length) break;

        const question = questions[idx];
        try {
          const result = await loopFn(question, context, config, {
            maxIterations: options.maxIterations ?? 30,
            timeout: options.timeout ?? 300_000,
            verbose: options.verbose ?? false,
            output: "text",
            cache: useCache,
            storageMode: useStorage,
            ...(sharedStorage
              ? { sharedStorage, storageRecordCount: sharedStorageRecordCount }
              : {}),
          });

          const timedOut =
            result.budgetHit === TIMEOUT_BUDGET_HIT || result.answer === TIMEOUT_ANSWER;
          const failed = timedOut || result.budgetHit === EMPTY_RESPONSES_BUDGET_HIT;

          totalCost += result.usage.totalCost;
          totalCacheReadTokens += result.usage.cacheReadTokens;
          if (timedOut) timedOutCount++;
          if (failed) failedCount++;
          else completed++;

          slots[idx] = {
            question,
            answer: result.answer,
            status: timedOut ? "timed_out" : failed ? "failed" : "completed",
            ...(failed ? { failed: true } : {}),
            ...(timedOut ? { timed_out: true } : {}),
            stats: {
              iterations: result.iterations,
              inputTokens: result.usage.inputTokens,
              outputTokens: result.usage.outputTokens,
              cost: result.usage.totalCost,
            },
          };
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err);
          const runErr = err instanceof RLMRunError ? err : null;
          const timedOut = runErr?.budgetHit === TIMEOUT_BUDGET_HIT;
          const errUsage = runErr?.usage;
          if (errUsage) {
            totalCost += errUsage.totalCost;
            totalCacheReadTokens += errUsage.cacheReadTokens;
          }
          if (timedOut) timedOutCount++;
          failedCount++;

          slots[idx] = {
            question,
            answer: message,
            status: timedOut ? "timed_out" : "failed",
            failed: true,
            ...(timedOut ? { timed_out: true } : {}),
            error: message,
            stats: errUsage
              ? {
                  iterations: runErr!.iterations,
                  inputTokens: errUsage.inputTokens,
                  outputTokens: errUsage.outputTokens,
                  cost: errUsage.totalCost,
                }
              : {
                  iterations: runErr?.iterations ?? 0,
                  inputTokens: 0,
                  outputTokens: 0,
                  cost: 0,
                },
          };
        }

        flushReady();
      }
    });

    await Promise.all(workers);
  } finally {
    if (ownedStorage) {
      try {
        await ownedStorage.stop();
      } catch (stopErr: unknown) {
        const msg = stopErr instanceof Error ? stopErr.message : String(stopErr);
        process.stderr.write(`mikro batch: failed to stop shared pgserve storage: ${msg}\n`);
      }
    }
  }

  // Flush any remaining populated slots after budget stop leaves earlier/later indices skipped
  while (flushCursor < questions.length) {
    const slot = slots[flushCursor];
    if (slot) {
      console.log(JSON.stringify(slot));
    }
    flushCursor++;
  }

  // Final aggregate line: report raw cache_read_tokens honestly; per-model
  // uncached vs cache-read tariff rates are not carried in UsageStats.
  const aggregate: BatchAggregate = {
    type: "aggregate",
    total_questions: questions.length,
    completed,
    failed: failedCount,
    timed_out: timedOutCount,
    total_cost: totalCost,
    cache_read_tokens: totalCacheReadTokens,
    cache_savings: null,
  };
  console.log(JSON.stringify(aggregate));
  return aggregate;
}
