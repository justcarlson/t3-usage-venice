import { describe, expect, it } from "@effect/vitest";
import { DateTime, Duration, Effect, Layer } from "effect";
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
  it.effect.each([
    { cacheTtlMs: 60_000, refreshAtMs: 30_000 },
    { cacheTtlMs: 10_000, refreshAtMs: 10_000 },
  ])(
    "keeps the fetch time and cycle until the metered reading expires at $refreshAtMs ms",
    ({ cacheTtlMs, refreshAtMs }) => {
      let reads = 0;
      const cacheLayer = QuotaCacheLive({
        ...policy,
        bundledResetAnchor: "2026-01-14T01:15:00Z",
        cacheTtlMs,
      }).pipe(
        Layer.provide(
          Layer.succeed(VeniceClient, {
            fetchSnapshot: Effect.sync(() => {
              reads += 1;
              return reads === 1
                ? { ...snapshotWith(0), accessPermitted: false }
                : snapshotWith(200);
            }),
          })
        )
      );

      return Effect.gen(function* testMeteredCache() {
        const cache = yield* QuotaCache;
        const observedAt = "2026-12-14T01:14:59.123Z";
        const fetchedAt = DateTime.makeUnsafe(observedAt);
        yield* TestClock.setTime(DateTime.toEpochMillis(fetchedAt));
        yield* cache.getQuota;
        yield* TestClock.adjust(refreshAtMs - 1);

        const cached = yield* cache.getMeteredSnapshot;
        expect(cached.observed_at).toBe(observedAt);
        expect(cached.cycle_start).toBe("2026-11-14T01:15:00.000Z");
        expect(cached.cycle_reset).toBe("2026-12-14T01:15:00.000Z");
        expect(cached.access_permitted).toBe(false);
        expect(cached.remaining_usd).toBe("0.00");

        yield* TestClock.adjust(1);
        const [refreshed, concurrent] = yield* Effect.all(
          [cache.getMeteredSnapshot, cache.getMeteredSnapshot],
          { concurrency: "unbounded" }
        );
        expect(concurrent).toEqual(refreshed);
        expect(reads).toBe(2);
        expect(refreshed.access_permitted).toBe(true);
        expect(refreshed.remaining_usd).toBe("200.00");
        expect(refreshed.observed_at).toBe(
          DateTime.formatIso(
            DateTime.add(fetchedAt, { milliseconds: refreshAtMs })
          )
        );
        expect(refreshed.cycle_start).toBe(cached.cycle_reset);
        expect(refreshed.cycle_reset).toBe("2027-01-14T01:15:00.000Z");
      }).pipe(Effect.provide(cacheLayer));
    }
  );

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
