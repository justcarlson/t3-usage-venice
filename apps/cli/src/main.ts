import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { toCommand } from "@t3-usage-venice/capability";
import {
  ConfigError,
  fetchQuotaCapability,
  QuotaCacheLive,
} from "@t3-usage-venice/core";
import { Duration, Effect, Layer } from "effect";
import { Command } from "effect/cli";
import { Digest } from "effect/crypto";
import { FetchHttpClient, HttpClient } from "effect/http";

import { loadPortConfig, loadRuntimeConfig } from "./adapters/config.js";
import { VeniceHttpClientLive } from "./adapters/venice-http.js";
import { QuotaHttpServerLive } from "./server.js";

const buildQuotaLayer = Effect.fn("cli.buildQuotaLayer")(
  function* createQuotaLayer() {
    const runtime = yield* loadRuntimeConfig();
    const veniceLayer = VeniceHttpClientLive({
      apiKey: runtime.veniceApiKey,
      ...(runtime.veniceAdminApiKey === undefined
        ? {}
        : { adminApiKey: runtime.veniceAdminApiKey }),
      baseUrl: runtime.veniceBaseUrl,
    });
    const cacheLayer = QuotaCacheLive(runtime.policy).pipe(
      Layer.provide(veniceLayer)
    );

    return { cacheLayer, runtime };
  }
);

const liveCheckCacheLayer = Layer.unwrap(
  Effect.gen(function* buildCheckCache() {
    const { cacheLayer } = yield* buildQuotaLayer();

    return cacheLayer;
  })
);

const checkCommand = toCommand(fetchQuotaCapability, {
  name: "check",
}).pipe(Command.provide(liveCheckCacheLayer));

const serveCommand = Command.make(
  "serve",
  {},
  Effect.fn("cli.serve")(function* runServe() {
    const { cacheLayer, runtime } = yield* buildQuotaLayer();
    const serverLayer = QuotaHttpServerLive({
      ...(runtime.quotaAuthToken === undefined
        ? {}
        : { authToken: runtime.quotaAuthToken }),
      host: runtime.host,
      port: runtime.port,
      quotaPath: runtime.quotaPath,
    }).pipe(Layer.provide(Layer.mergeAll(cacheLayer, Digest.layerWebCrypto)));

    yield* Effect.logInfo("Starting t3-usage-venice HTTP server", {
      authRequired: runtime.quotaAuthToken !== undefined,
      host: runtime.host,
      port: runtime.port,
      quotaPath: runtime.quotaPath,
    });

    return yield* Layer.launch(serverLayer).pipe(
      Effect.provide(FetchHttpClient.layer)
    );
  })
).pipe(
  Command.withDescription(
    "Serve T3 Code quotas and metered Venice credit snapshots over HTTP."
  )
);

const healthcheckCommand = Command.make(
  "healthcheck",
  {},
  Effect.fn("cli.healthcheck")(function* runHealthcheck() {
    const port = yield* loadPortConfig();
    const client = yield* HttpClient.HttpClient;
    const response = yield* client
      .get(`http://127.0.0.1:${String(port)}/healthz`)
      .pipe(
        Effect.timeout(Duration.seconds(3)),
        Effect.tapError((cause) => Effect.logError(cause)),
        Effect.mapError(
          () =>
            new ConfigError({
              message: `Healthcheck failed on port ${String(port)}.`,
            })
        )
      );

    if (response.status !== 200) {
      return yield* new ConfigError({
        message: `Healthcheck returned HTTP ${String(response.status)}.`,
      });
    }
  })
).pipe(
  Command.withDescription("Probe the local /healthz endpoint and exit 0 on OK.")
);

const rootCommand = Command.make("t3-usage-venice").pipe(
  Command.withDescription(
    "Venice AI HTTP usage limit source for T3 Code (ratstack.sh)."
  ),
  Command.withSubcommands([checkCommand, serveCommand, healthcheckCommand])
);

const program = Command.run(rootCommand, {
  version: "0.1.0",
}).pipe(
  Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer))
);

NodeRuntime.runMain(program, { disableErrorReporting: true });
