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
import { QuotaFailureSchema, VeniceRequestError } from "./errors.js";
import { QuotaCache, VeniceClient } from "./ports.js";
import { computeT3Quota, updateHighWaterMarks } from "./quota.js";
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

const isFresh = (context: QuotaMachineContext, nowMs: number): boolean =>
  context.cachedResponse !== null &&
  context.cachedAtMs !== null &&
  nowMs - context.cachedAtMs < context.policy.cacheTtlMs;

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
        nowMs: Schema.Finite,
      }),
    },
    input: QuotaPolicyConfigSchema,
  },
}).createMachine({
  context: ({ input }) => ({
    cachedAtMs: null,
    cachedResponse: null,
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
          if (isFresh(context, event.nowMs)) {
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

      const getQuota = Effect.fn("QuotaCache.getQuota")(function* fetchQuota() {
        const nowMs = yield* Clock.currentTimeMillis;
        const current = actor.getSnapshot();

        if (
          current.matches("ready") &&
          isFresh(current.context, nowMs) &&
          current.context.cachedResponse !== null
        ) {
          return current.context.cachedResponse;
        }

        const expectedGeneration = current.matches("refreshing")
          ? current.context.targetGeneration
          : current.context.completedGeneration + 1;

        if (!current.matches("refreshing")) {
          yield* send(actor, {
            generation: expectedGeneration,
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

        if (
          settled.matches("ready") &&
          settled.context.cachedResponse !== null
        ) {
          return settled.context.cachedResponse;
        }

        const failure =
          settled.context.lastError ??
          new VeniceRequestError({
            message: "Unable to read Venice usage limits.",
          });

        const isAuthFailure = failure._tag === "VeniceAuthError";
        const canServeStale =
          !isAuthFailure &&
          settled.context.cachedResponse !== null &&
          settled.context.cachedAtMs !== null &&
          nowMs - settled.context.cachedAtMs <= policy.staleMaxAgeMs;

        if (canServeStale && settled.context.cachedResponse !== null) {
          return settled.context.cachedResponse;
        }

        return yield* failure;
      });

      return QuotaCache.of({ getQuota: getQuota() });
    })
  );
