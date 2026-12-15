import { describe, expect, it } from "@effect/vitest";
import { Duration, Effect, Layer } from "effect";
import { TestClock } from "effect/testing";

import {
  QuotaCache,
  QuotaCacheLive,
  VeniceAuthError,
  VeniceClient,
  VeniceRequestError,
} from "../src/index.js";
import type { QuotaPolicyConfig, VeniceSnapshot } from "../src/index.js";

const policy: QuotaPolicyConfig = {
  accountId: "venice",
  accountLabel: "Venice AI",
  bundledCreditsCap: 200,
  cacheTtlMs: 60_000,
  staleMaxAgeMs: 300_000,
};

const snapshotWith = (bundledCredits: number): VeniceSnapshot => ({
  accessPermitted: true,
  bundledCredits,
  diem: 0,
  earnedCredits: 0,
  usd: 0,
});

describe("QuotaCacheLive (XState 6 lifecycle)", () => {
  it.effect("caches responses within TTL and refreshes after TTL expires", () =>
    Effect.gen(function* testTtlCache() {
      let calls = 0;
      const clientLayer = Layer.succeed(VeniceClient, {
        fetchSnapshot: Effect.sync(() => {
          calls += 1;

          return snapshotWith(calls === 1 ? 180 : 160);
        }),
      });
      const cacheLayer = QuotaCacheLive(policy).pipe(
        Layer.provide(clientLayer)
      );

      return yield* Effect.gen(function* runTtlChecks() {
        const cache = yield* QuotaCache;

        const first = yield* cache.getQuota;
        const second = yield* cache.getQuota;

        expect(calls).toBe(1);
        expect(first.accounts[0]?.windows[0]?.usedPercent).toBe(10);
        expect(second.accounts[0]?.windows[0]?.usedPercent).toBe(10);

        yield* TestClock.adjust(Duration.seconds(61));
        const third = yield* cache.getQuota;

        expect(calls).toBe(2);
        expect(third.accounts[0]?.windows[0]?.usedPercent).toBe(20);
      }).pipe(Effect.provide(cacheLayer));
    })
  );

  it.effect(
    "serves stale cached response on transient failure until stale window expires",
    () =>
      Effect.gen(function* testStaleFallback() {
        let shouldFail = false;
        const clientLayer = Layer.succeed(VeniceClient, {
          fetchSnapshot: Effect.suspend(() =>
            shouldFail
              ? Effect.fail(
                  new VeniceRequestError({
                    message: "upstream 503",
                    status: 503,
                  })
                )
              : Effect.succeed(snapshotWith(150))
          ),
        });
        const cacheLayer = QuotaCacheLive(policy).pipe(
          Layer.provide(clientLayer)
        );

        return yield* Effect.gen(function* runStaleChecks() {
          const cache = yield* QuotaCache;

          const initial = yield* cache.getQuota;

          expect(initial.accounts[0]?.windows[0]?.usedPercent).toBe(25);

          shouldFail = true;
          yield* TestClock.adjust(Duration.seconds(65));
          const stale = yield* cache.getQuota;

          expect(stale.accounts[0]?.windows[0]?.usedPercent).toBe(25);

          yield* TestClock.adjust(Duration.seconds(301));
          const expired = yield* Effect.result(cache.getQuota);

          expect(expired._tag).toBe("Failure");
        }).pipe(Effect.provide(cacheLayer));
      })
  );

  it.effect("never serves stale cache on VeniceAuthError", () =>
    Effect.gen(function* testAuthFailure() {
      let rejectAuth = false;
      const clientLayer = Layer.succeed(VeniceClient, {
        fetchSnapshot: Effect.suspend(() =>
          rejectAuth
            ? Effect.fail(
                new VeniceAuthError({ message: "invalid key", status: 401 })
              )
            : Effect.succeed(snapshotWith(150))
        ),
      });
      const cacheLayer = QuotaCacheLive(policy).pipe(
        Layer.provide(clientLayer)
      );

      return yield* Effect.gen(function* runAuthChecks() {
        const cache = yield* QuotaCache;

        yield* cache.getQuota;
        rejectAuth = true;
        yield* TestClock.adjust(Duration.seconds(65));

        const result = yield* Effect.result(cache.getQuota);

        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure") {
          expect(result.failure._tag).toBe("VeniceAuthError");
        }
      }).pipe(Effect.provide(cacheLayer));
    })
  );
});
