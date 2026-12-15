// @effect-diagnostics-next-line nodeBuiltinImport:off
import { createServer } from "node:http";

import { NodeHttpServer } from "@effect/platform-node";
import {
  QuotaCache,
  T3QuotaResponseSchema,
  verifyBearerToken,
} from "@t3-usage-venice/core";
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

const respondT3Quota = HttpServerResponse.schemaJson(T3QuotaResponseSchema);

const healthHandler = Effect.fn("server.healthz")(function* handleHealth() {
  return yield* HttpServerResponse.json(
    { status: "ok" },
    { headers: jsonHeaders, status: 200 }
  ).pipe(Effect.orDie);
});

const makeQuotaHandler = (authToken: Redacted.Redacted | undefined) =>
  Effect.fn("server.quota")(function* handleQuotaRequest(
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

    const cache = yield* QuotaCache;
    const result = yield* Effect.result(cache.getQuota);

    if (result._tag === "Failure") {
      yield* Effect.logWarning("Venice quota fetch failed", {
        errorTag: result.failure._tag,
      });

      return yield* HttpServerResponse.json(
        { error: "Upstream Venice quota unavailable" },
        { headers: jsonHeaders, status: 502 }
      ).pipe(Effect.orDie);
    }

    return yield* respondT3Quota(result.success, {
      headers: jsonHeaders,
      status: 200,
    }).pipe(Effect.orDie);
  });

export const QuotaRoutesLayer = (options: QuotaServerOptions) => {
  const quotaHandler = makeQuotaHandler(options.authToken);
  const path = options.quotaPath;
  const routes = [
    HttpRouter.route("GET", "/healthz", healthHandler()),
    HttpRouter.route("GET", path, quotaHandler),
  ];

  if (path !== "/") {
    routes.push(HttpRouter.route("GET", "/", quotaHandler));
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
