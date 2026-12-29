import {
  causeFromError,
  createEffectActor,
  createEffectLogic,
  send,
  setupEffect,
  waitFor,
} from "@xstate/effect";
import { Cause, Clock, Effect, Layer, Schema } from "effect";

import type { QuotaFailure } from "./errors.js";
import {
  MeteredSnapshotPolicyError,
  QuotaFailureSchema,
  VeniceRequestError,
} from "./errors.js";
import { QuotaCache, VeniceClient } from "./ports.js";
import {
  computeMeteredSnapshot,
  computeT3Quota,
  getMeteredPolicy,
  updateHighWaterMarks,
} from "./quota.js";
import type { QuotaPolicyConfig } from "./schema.js";
import {
  EMPTY_HIGH_WATER_MARKS,
  HighWaterMarksSchema,
  QuotaPolicyConfigSchema,
  T3QuotaResponseSchema,
  VeniceSnapshotSchema,
} from "./schema.js";

const FetchOutputSchema = Schema.Struct({
  fetchedAtMs: Schema.Finite,
  snapshot: VeniceSnapshotSchema,
});

const QuotaMachineContextSchema = Schema.Struct({
  cachedAtMs: Schema.NullOr(Schema.Finite),
  cachedResponse: Schema.NullOr(T3QuotaResponseSchema),
  cachedSnapshot: Schema.NullOr(VeniceSnapshotSchema),
  completedGeneration: Schema.Finite,
  highWater: HighWaterMarksSchema,
  lastError: Schema.NullOr(QuotaFailureSchema),
  nowMs: Schema.Finite,
  policy: QuotaPolicyConfigSchema,
  targetGeneration: Schema.Finite,
});

type QuotaMachineContext = Schema.Schema.Type<typeof QuotaMachineContextSchema>;

const fetchVenice = createEffectLogic({
  effect: Effect.fn("QuotaCache.fetchVenice")(function* fetchVeniceSnapshot() {
    const client = yield* VeniceClient;
    const snapshot = yield* client.fetchSnapshot;
    const fetchedAtMs = yield* Clock.currentTimeMillis;

    return { fetchedAtMs, snapshot };
  }),
  schemas: {
    output: FetchOutputSchema,
  },
});

const METERED_MAX_AGE_MS = 30_000;

const isFresh = (
  context: QuotaMachineContext,
  nowMs: number,
  maxAgeMs = context.policy.cacheTtlMs
): boolean =>
  context.cachedResponse !== null &&
  context.cachedSnapshot !== null &&
  context.cachedAtMs !== null &&
  nowMs - context.cachedAtMs < Math.min(context.policy.cacheTtlMs, maxAgeMs);

const isQuotaFailure = Schema.is(QuotaFailureSchema);

const extractQuotaFailure = (error: unknown): QuotaFailure => {
  const cause = causeFromError(error);

  if (cause !== undefined) {
    const failure = Cause.findErrorOption(cause);

    if (failure._tag === "Some" && isQuotaFailure(failure.value)) {
      return failure.value;
    }
  }

  if (isQuotaFailure(error)) {
    return error;
  }

  return new VeniceRequestError({
    message:
      error instanceof Error ? error.message : "Failed to fetch Venice quota.",
  });
};

export const quotaCacheMachine = setupEffect({
  actors: {
    fetchVenice,
  },
  schemas: {
    context: QuotaMachineContextSchema,
    events: {
      REQUEST: Schema.Struct({
        generation: Schema.Finite,
        maxAgeMs: Schema.optional(Schema.Finite),
        nowMs: Schema.Finite,
      }),
    },
    input: QuotaPolicyConfigSchema,
  },
}).createMachine({
  context: ({ input }) => ({
    cachedAtMs: null,
    cachedResponse: null,
    cachedSnapshot: null,
    completedGeneration: 0,
    highWater: EMPTY_HIGH_WATER_MARKS,
    lastError: null,
    nowMs: 0,
    policy: input,
    targetGeneration: 0,
  }),
  id: "veniceQuotaCache",
  initial: "idle",
  states: {
    error: {
      on: {
        REQUEST: ({ context, event }) => ({
          context: {
            ...context,
            nowMs: event.nowMs,
            targetGeneration: Math.max(
              context.targetGeneration,
              event.generation
            ),
          },
          target: "refreshing",
        }),
      },
    },
    idle: {
      on: {
        REQUEST: ({ context, event }) => ({
          context: {
            ...context,
            nowMs: event.nowMs,
            targetGeneration: Math.max(
              context.targetGeneration,
              event.generation
            ),
          },
          target: "refreshing",
        }),
      },
    },
    ready: {
      on: {
        REQUEST: ({ context, event }) => {
          if (isFresh(context, event.nowMs, event.maxAgeMs)) {
            return {
              context: {
                ...context,
                completedGeneration: Math.max(
                  context.completedGeneration,
                  event.generation
                ),
                targetGeneration: Math.max(
                  context.targetGeneration,
                  event.generation
                ),
              },
            };
          }

          return {
            context: {
              ...context,
              nowMs: event.nowMs,
              targetGeneration: Math.max(
                context.targetGeneration,
                event.generation
              ),
            },
            target: "refreshing",
          };
        },
      },
    },
    refreshing: {
      invoke: {
        onDone: ({ context, event }) => {
          const highWater = updateHighWaterMarks(
            context.highWater,
            event.output.snapshot
          );
          const cachedResponse = computeT3Quota(
            event.output.snapshot,
            context.policy,
            highWater,
            event.output.fetchedAtMs
          );

          return {
            context: {
              ...context,
              cachedAtMs: event.output.fetchedAtMs,
              cachedResponse,
              cachedSnapshot: event.output.snapshot,
              completedGeneration: context.targetGeneration,
              highWater,
              lastError: null,
            },
            target: "ready",
          };
        },
        onError: ({ context, event }) => ({
          context: {
            ...context,
            completedGeneration: context.targetGeneration,
            lastError: extractQuotaFailure(event.error),
          },
          target: "error",
        }),
        src: "fetchVenice",
      },
    },
  },
});

export const QuotaCacheLive = (policy: QuotaPolicyConfig) =>
  Layer.effect(
    QuotaCache,
    Effect.gen(function* buildQuotaCache() {
      const actor = yield* createEffectActor(quotaCacheMachine, {
        input: policy,
      });

      const readCache = Effect.fnUntraced(function* readCache(
        maxAgeMs?: number
      ) {
        const nowMs = yield* Clock.currentTimeMillis;
        const current = actor.getSnapshot();

        if (
          current.matches("ready") &&
          isFresh(current.context, nowMs, maxAgeMs)
        ) {
          return { context: current.context, nowMs };
        }

        const expectedGeneration = current.matches("refreshing")
          ? current.context.targetGeneration
          : current.context.completedGeneration + 1;

        if (!current.matches("refreshing")) {
          yield* send(actor, {
            generation: expectedGeneration,
            maxAgeMs,
            nowMs,
            type: "REQUEST",
          }).pipe(
            Effect.tapError((cause) => Effect.logError(cause)),
            Effect.mapError(
              () =>
                new VeniceRequestError({
                  message: "Quota cache actor rejected refresh request.",
                })
            )
          );
        }

        const settled = yield* waitFor(
          actor,
          (snapshot) =>
            (snapshot.matches("ready") || snapshot.matches("error")) &&
            snapshot.context.completedGeneration >= expectedGeneration
        ).pipe(
          Effect.tapError((cause) => Effect.logError(cause)),
          Effect.mapError(
            () =>
              new VeniceRequestError({
                message: "Quota cache actor stopped before settling.",
              })
          )
        );

        return { context: settled.context, nowMs };
      });

      const getQuota = Effect.fn("QuotaCache.getQuota")(function* fetchQuota() {
        const { context, nowMs } = yield* readCache();
        const { cachedAtMs, cachedResponse, lastError } = context;

        const canServeStale =
          lastError?._tag !== "VeniceAuthError" &&
          cachedAtMs !== null &&
          nowMs - cachedAtMs <= policy.staleMaxAgeMs;

        if (cachedResponse !== null && (lastError === null || canServeStale)) {
          return cachedResponse;
        }

        return yield* (
          lastError ??
          new VeniceRequestError({
            message: "Unable to read Venice usage limits.",
          })
        );
      });

      const meteredPolicy = getMeteredPolicy(policy);
      const getMeteredSnapshot = Effect.fn("QuotaCache.getMeteredSnapshot")(
        function* fetchMeteredSnapshot() {
          if (meteredPolicy === undefined) {
            return yield* new MeteredSnapshotPolicyError();
          }

          const { context } = yield* readCache(METERED_MAX_AGE_MS);
          const { cachedAtMs, cachedSnapshot, lastError } = context;

          if (lastError !== null) {
            return yield* lastError;
          }
          if (cachedSnapshot === null || cachedAtMs === null) {
            return yield* new VeniceRequestError({
              message: "Unable to read Venice snapshot.",
            });
          }

          const response = computeMeteredSnapshot(
            cachedSnapshot,
            cachedAtMs,
            meteredPolicy
          );
          if (response === undefined) {
            return yield* new MeteredSnapshotPolicyError();
          }

          return response;
        }
      );

      return QuotaCache.of({
        getMeteredSnapshot: getMeteredSnapshot(),
        getQuota: getQuota(),
      });
    })
  );
