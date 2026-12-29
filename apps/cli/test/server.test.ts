import { NodeHttpServer, NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import type { QuotaPolicyConfig } from "@t3-usage-venice/core";
import { QuotaCacheLive, T3QuotaResponseSchema } from "@t3-usage-venice/core";
import {
  ConfigProvider,
  DateTime,
  Effect,
  FileSystem,
  Layer,
  Redacted,
  Schema,
} from "effect";
import { Digest } from "effect/crypto";
import {
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
  HttpRouter,
} from "effect/http";
import { TestClock } from "effect/testing";

import { loadRuntimeConfig } from "../src/adapters/config.js";
import { VeniceHttpClientLive } from "../src/adapters/venice-http.js";
import { QuotaRoutesLayer } from "../src/server.js";

const decodeT3 = Schema.decodeUnknownEffect(T3QuotaResponseSchema);

const policy: QuotaPolicyConfig = {
  accountId: "venice",
  accountLabel: "Venice AI",
  bundledCreditsCap: 225,
  bundledResetAnchor: "2026-01-14T01:15:00Z",
  cacheTtlMs: 60_000,
  providerInstanceId: "opencode",
  staleMaxAgeMs: 600_000,
};

const makeStubVeniceClient = (
  handler: (url: string, authHeader: string | undefined) => Response
) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.sync(() =>
        HttpClientResponse.fromWeb(
          request,
          handler(request.url, request.headers.authorization)
        )
      )
    )
  );

const makeTestServerLayer = (
  stubClient: Layer.Layer<HttpClient.HttpClient>,
  {
    authToken,
    timeoutMs,
    quotaPolicy = policy,
  }: {
    readonly authToken?: string;
    readonly timeoutMs?: number;
    readonly quotaPolicy?: QuotaPolicyConfig;
  } = {}
) => {
  const veniceLayer = VeniceHttpClientLive({
    apiKey: Redacted.make("venice-live-secret-not-leaked"),
    baseUrl: "https://api.venice.test/api/v1",
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  }).pipe(Layer.provide(stubClient));
  const cacheLayer = QuotaCacheLive(quotaPolicy).pipe(
    Layer.provide(veniceLayer)
  );
  const serverRoutes = HttpRouter.serve(
    QuotaRoutesLayer({
      ...(authToken === undefined
        ? {}
        : { authToken: Redacted.make(authToken) }),
      quotaPath: "/usage/venice",
    })
  ).pipe(Layer.provide(Layer.mergeAll(cacheLayer, Digest.layerWebCrypto)));

  return Layer.provideMerge(serverRoutes, NodeHttpServer.layerTest);
};

describe("HTTP quota server", () => {
  it.effect(
    "protects both snapshot paths and preserves the observed reading",
    () =>
      Effect.gen(function* testMeteredRoutes() {
        const client = yield* HttpClient.HttpClient;
        const observedAt = "2026-12-29T03:14:27.123Z";
        yield* TestClock.setTime(
          DateTime.toEpochMillis(DateTime.makeUnsafe(observedAt))
        );

        for (const path of ["/snapshot", "/usage/venice/snapshot"]) {
          const missing = yield* client.get(path);
          const wrong = yield* client.execute(
            HttpClientRequest.get(path).pipe(
              HttpClientRequest.bearerToken("wrong")
            )
          );
          for (const denied of [missing, wrong]) {
            expect(denied.status).toBe(401);
            expect(denied.headers["www-authenticate"]).toBe("Bearer");
            expect(denied.headers["cache-control"]).toBe("no-store");
          }

          const response = yield* client.execute(
            HttpClientRequest.get(path).pipe(
              HttpClientRequest.bearerToken("client")
            )
          );
          expect(response.status).toBe(200);
          expect(response.headers["cache-control"]).toBe("no-store");
          expect(yield* response.json).toEqual({
            schema: "jstack.metered-snapshot/1",
            source: "venice",
            observed_at: observedAt,
            access_permitted: true,
            cycle_start: "2026-12-14T01:15:00.000Z",
            cycle_reset: "2027-01-14T01:15:00.000Z",
            cycle_allocation_usd: "225.00",
            remaining_usd: "114.02",
            pending_debits_usd: "0.00",
          });
          yield* TestClock.adjust(1000);
        }
      }).pipe(
        Effect.provide(
          makeTestServerLayer(
            makeStubVeniceClient(() =>
              Response.json({
                data: {
                  accessPermitted: true,
                  balances: { BUNDLED_CREDITS: 114.016 },
                },
              })
            ),
            { authToken: "client" }
          )
        )
      )
  );

  it.effect(
    "allows stale display quota but rejects stale metered snapshots",
    () =>
      Effect.gen(function* testMeteredOutage() {
        let offline = false;
        const stub = makeStubVeniceClient(() =>
          offline
            ? new Response(null, { status: 500 })
            : Response.json({
                data: {
                  accessPermitted: true,
                  balances: { BUNDLED_CREDITS: 180 },
                },
              })
        );

        return yield* Effect.gen(function* runOutageChecks() {
          const client = yield* HttpClient.HttpClient;
          const initial = yield* client.get("/usage/venice");
          expect(initial.status).toBe(200);
          offline = true;
          yield* TestClock.adjust(60_000);

          const stale = yield* client.get("/usage/venice");
          expect(stale.status).toBe(200);
          expect(yield* stale.json).toEqual(yield* initial.json);
          const snapshot = yield* client.get("/snapshot");
          expect(snapshot.status).toBe(502);
          expect(snapshot.headers["cache-control"]).toBe("no-store");
          expect(yield* snapshot.json).toEqual({
            error: "Upstream Venice quota unavailable",
          });
        }).pipe(Effect.provide(makeTestServerLayer(stub)));
      })
  );

  it.effect.each([
    { bundledCreditsCap: undefined },
    { bundledCreditsCap: 0 },
    { bundledResetAnchor: undefined },
    { bundledResetAnchor: "invalid" },
    { bundledResetAnchor: "2026-02-31T01:15:00Z" },
  ])("rejects incomplete metered policy before fetching %#", (overrides) =>
    Effect.gen(function* testIncompletePolicy() {
      const client = yield* HttpClient.HttpClient;
      const response = yield* client.get("/snapshot");
      expect(response.status).toBe(503);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(yield* response.json).toEqual({
        error: "Metered snapshot policy incomplete",
      });
    }).pipe(
      Effect.provide(
        makeTestServerLayer(
          makeStubVeniceClient(() => new Response(null, { status: 500 })),
          { quotaPolicy: { ...policy, ...overrides } }
        )
      )
    )
  );

  it.effect("enforces bearer auth and serves valid T3 HTTP quota JSON", () =>
    Effect.gen(function* testAuthAndQuota() {
      const seenAuth: string[] = [];
      const stub = makeStubVeniceClient((url, auth) => {
        if (auth !== undefined) {
          seenAuth.push(auth);
        }

        if (url.endsWith("/api_keys/rate_limits")) {
          return Response.json(
            {
              data: {
                accessPermitted: true,
                apiTier: { id: "paid", isCharged: true },
                balances: {
                  BUNDLED_CREDITS: 180,
                  DIEM: 0,
                  USD: 0.1,
                },
                nextEpochBegins: "2026-12-16T00:00:00.000Z",
              },
            },
            { status: 200 }
          );
        }

        return new Response("not found", { status: 404 });
      });

      const serverLayer = makeTestServerLayer(stub, {
        authToken: "client-bearer-token",
      });

      return yield* Effect.gen(function* runHttpChecks() {
        const client = yield* HttpClient.HttpClient;

        const health = yield* client.get("/healthz");

        expect(health.status).toBe(200);

        const unauth = yield* client.get("/usage/venice");

        expect(unauth.status).toBe(401);
        expect(unauth.headers["www-authenticate"]).toBe("Bearer");

        const authedReq = HttpClientRequest.get("/usage/venice").pipe(
          HttpClientRequest.acceptJson,
          HttpClientRequest.bearerToken("client-bearer-token")
        );
        const ok = yield* client.execute(authedReq);

        expect(ok.status).toBe(200);
        expect(ok.headers["cache-control"]).toBe("no-store");

        const body = yield* decodeT3(yield* ok.json);

        expect(body.version).toBe(1);
        expect(body.accounts[0]?.providerInstanceId).toBe("opencode");
        expect(body.accounts[0]?.windows[0]?.usedPercent).toBe(20);
        expect(seenAuth).toEqual(["Bearer venice-live-secret-not-leaked"]);
      }).pipe(Effect.provide(serverLayer));
    })
  );

  it.effect("returns 502 without leaking API key when Venice returns 500", () =>
    Effect.gen(function* testUpstreamFailure() {
      const stub = makeStubVeniceClient(() =>
        Response.json({ error: "boom" }, { status: 500 })
      );
      const serverLayer = makeTestServerLayer(stub);

      return yield* Effect.gen(function* runUpstreamFailureCheck() {
        const client = yield* HttpClient.HttpClient;
        const response = yield* client.get("/usage/venice");

        expect(response.status).toBe(502);
        const text = yield* response.text;

        expect(text).not.toContain("venice-live-secret-not-leaked");
      }).pipe(Effect.provide(serverLayer));
    })
  );

  it.live(
    "times out stalled response bodies and recovers on the next healthy poll",
    () =>
      Effect.gen(function* testStalledBodyRecovery() {
        let stall = true;
        const stub = makeStubVeniceClient(() => {
          if (stall) {
            const neverEnding = new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(new TextEncoder().encode('{"data":'));
              },
            });

            return new Response(neverEnding, {
              headers: { "content-type": "application/json" },
              status: 200,
            });
          }

          return Response.json(
            {
              data: {
                accessPermitted: true,
                balances: { BUNDLED_CREDITS: 180, DIEM: 0, USD: 0 },
              },
            },
            { status: 200 }
          );
        });
        const serverLayer = makeTestServerLayer(stub, { timeoutMs: 80 });

        return yield* Effect.gen(function* runStalledBodyChecks() {
          const client = yield* HttpClient.HttpClient;
          const first = yield* client.get("/usage/venice");

          expect(first.status).toBe(502);

          stall = false;
          const recovered = yield* client.get("/usage/venice");

          expect(recovered.status).toBe(200);
          const body = yield* decodeT3(yield* recovered.json);

          expect(body.accounts[0]?.windows[0]?.usedPercent).toBe(20);
        }).pipe(Effect.provide(serverLayer));
      })
  );
});

describe("loadRuntimeConfig", () => {
  it.effect("loads API key and bearer token from secret files", () =>
    Effect.gen(function* testSecretFiles() {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      const keyFile = `${dir}/venice.key`;
      const tokenFile = `${dir}/auth.token`;

      yield* fs.writeFileString(keyFile, "venice-key-from-file\n");
      yield* fs.writeFileString(tokenFile, "bearer-from-file\n");

      const provider = ConfigProvider.fromEnv({
        env: {
          QUOTA_AUTH_TOKEN_FILE: tokenFile,
          QUOTA_PATH: "/usage/venice/",
          T3_PROVIDER_INSTANCE_ID: "opencode",
          VENICE_API_KEY_FILE: keyFile,
          VENICE_BUNDLED_CREDITS_CAP: "225",
          VENICE_BUNDLED_RESET_ANCHOR: "2026-01-15T00:00:00Z",
        },
      });

      const runtime = yield* loadRuntimeConfig().pipe(
        Effect.provideService(ConfigProvider.ConfigProvider, provider)
      );

      expect(Redacted.value(runtime.veniceApiKey)).toBe("venice-key-from-file");
      expect(
        runtime.quotaAuthToken === undefined
          ? undefined
          : Redacted.value(runtime.quotaAuthToken)
      ).toBe("bearer-from-file");
      expect(runtime.quotaPath).toBe("/usage/venice");
      expect(runtime.policy.bundledCreditsCap).toBe(225);
      expect(runtime.policy.bundledResetAnchor).toBe(
        "2026-01-15T00:00:00.000Z"
      );
      expect(runtime.policy.providerInstanceId).toBe("opencode");
    }).pipe(Effect.provide(NodeServices.layer))
  );

  it.effect("fails closed when VENICE_API_KEY is missing", () =>
    Effect.gen(function* testMissingKey() {
      const provider = ConfigProvider.fromEnv({ env: {} });
      const result = yield* Effect.result(
        loadRuntimeConfig().pipe(
          Effect.provideService(ConfigProvider.ConfigProvider, provider)
        )
      );

      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") {
        expect(result.failure._tag).toBe("ConfigError");
      }
    }).pipe(Effect.provide(NodeServices.layer))
  );
});
