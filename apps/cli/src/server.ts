// @effect-diagnostics-next-line nodeBuiltinImport:off
import { createServer } from "node:http";

import { NodeHttpServer } from "@effect/platform-node";
import type {
  MeteredSnapshotPolicyError,
  QuotaFailure,
} from "@t3-usage-venice/core";
import {
  MeteredSnapshotResponseSchema,
  QuotaCache,
  T3QuotaResponseSchema,
  verifyBearerToken,
} from "@t3-usage-venice/core";
import type { Schema } from "effect";
import { Effect, Layer, Redacted } from "effect";
import type { HttpServerRequest } from "effect/http";
import { HttpRouter, HttpServerResponse } from "effect/http";

export interface QuotaServerOptions {
  readonly quotaPath: `/${string}`;
  readonly authToken?: Redacted.Redacted | undefined;
}

const jsonHeaders = {
  "cache-control": "no-store",
} as const;

const healthHandler = Effect.fn("server.healthz")(function* handleHealth() {
  return yield* HttpServerResponse.json(
    { status: "ok" },
    { headers: jsonHeaders, status: 200 }
  ).pipe(Effect.orDie);
});

const makeQuotaHandler = <A>(
  authToken: Redacted.Redacted | undefined,
  read: Effect.Effect<A, QuotaFailure | MeteredSnapshotPolicyError, QuotaCache>,
  schema: Schema.Codec<A>
) => {
  const respond = HttpServerResponse.schemaJson(schema);

  return Effect.fn("server.quota")(function* handleQuotaRequest(
    request: HttpServerRequest.HttpServerRequest
  ) {
    const authHeader = request.headers.authorization;
    const expectedToken =
      authToken === undefined ? undefined : Redacted.value(authToken);
    const authorized = yield* verifyBearerToken(authHeader, expectedToken);

    if (!authorized) {
      return yield* HttpServerResponse.json(
        { error: "Unauthorized" },
        {
          headers: {
            ...jsonHeaders,
            "www-authenticate": "Bearer",
          },
          status: 401,
        }
      ).pipe(Effect.orDie);
    }

    const result = yield* Effect.result(read);

    if (result._tag === "Failure") {
      if (result.failure._tag === "MeteredSnapshotPolicyError") {
        return yield* HttpServerResponse.json(
          { error: "Metered snapshot policy incomplete" },
          { headers: jsonHeaders, status: 503 }
        ).pipe(Effect.orDie);
      }

      yield* Effect.logWarning("Venice quota fetch failed", {
        errorTag: result.failure._tag,
      });

      return yield* HttpServerResponse.json(
        { error: "Upstream Venice quota unavailable" },
        { headers: jsonHeaders, status: 502 }
      ).pipe(Effect.orDie);
    }

    return yield* respond(result.success, {
      headers: jsonHeaders,
      status: 200,
    }).pipe(Effect.orDie);
  });
};

export const QuotaRoutesLayer = (options: QuotaServerOptions) => {
  const quotaHandler = makeQuotaHandler(
    options.authToken,
    QuotaCache.use((cache) => cache.getQuota),
    T3QuotaResponseSchema
  );
  const snapshotHandler = makeQuotaHandler(
    options.authToken,
    QuotaCache.use((cache) => cache.getMeteredSnapshot),
    MeteredSnapshotResponseSchema
  );
  const path = options.quotaPath;
  const routes = [
    HttpRouter.route("GET", "/healthz", healthHandler()),
    HttpRouter.route("GET", "/", quotaHandler),
    HttpRouter.route("GET", "/snapshot", snapshotHandler),
  ];

  if (path !== "/") {
    routes.push(
      HttpRouter.route("GET", path, quotaHandler),
      HttpRouter.route("GET", `${path}/snapshot`, snapshotHandler)
    );
  }

  return HttpRouter.addAll(routes);
};

export const QuotaHttpServerLive = (
  options: QuotaServerOptions & {
    readonly host: string;
    readonly port: number;
  }
) =>
  HttpRouter.serve(QuotaRoutesLayer(options)).pipe(
    Layer.provide(
      NodeHttpServer.layer(createServer, {
        host: options.host,
        port: options.port,
      })
    )
  );
