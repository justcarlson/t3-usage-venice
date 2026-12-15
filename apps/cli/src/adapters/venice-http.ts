import type {
  VeniceBillingBalanceResponse,
  VeniceRateLimitsResponse,
} from "@t3-usage-venice/core";
import {
  normalizeVeniceSnapshot,
  VeniceAuthError,
  VeniceBillingBalanceResponseSchema,
  VeniceClient,
  VeniceDecodeError,
  VeniceRateLimitsResponseSchema,
  VeniceRequestError,
} from "@t3-usage-venice/core";
import { Duration, Effect, Layer, Option, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

export interface VeniceHttpConfig {
  readonly baseUrl: string;
  readonly apiKey: Redacted.Redacted;
  readonly adminApiKey?: Redacted.Redacted | undefined;
  readonly timeoutMs?: number | undefined;
}

const decodeRateLimits = Schema.decodeUnknownEffect(
  VeniceRateLimitsResponseSchema
);
const decodeBillingBalance = Schema.decodeUnknownEffect(
  VeniceBillingBalanceResponseSchema
);

const executeGetJson = Effect.fn("VeniceHttp.getJson")(function* runGetJson(
  client: HttpClient.HttpClient,
  url: string,
  token: Redacted.Redacted,
  timeoutMs: number
) {
  const request = HttpClientRequest.get(url).pipe(
    HttpClientRequest.acceptJson,
    HttpClientRequest.bearerToken(Redacted.value(token))
  );

  const attempt = Effect.gen(function* fetchAndReadBody() {
    const response = yield* client.execute(request).pipe(
      Effect.tapError((cause) => Effect.logDebug(cause)),
      Effect.mapError(
        () =>
          new VeniceRequestError({
            message: "Venice HTTP request failed.",
          })
      )
    );

    if (response.status === 401 || response.status === 403) {
      return yield* new VeniceAuthError({
        message: `Venice rejected the API key with HTTP ${String(response.status)}.`,
        status: response.status,
      });
    }

    if (response.status < 200 || response.status >= 300) {
      return yield* new VeniceRequestError({
        message: `Venice returned HTTP ${String(response.status)}.`,
        status: response.status,
      });
    }

    return yield* response.json.pipe(
      Effect.tapError((cause) => Effect.logError(cause)),
      Effect.mapError(
        () =>
          new VeniceDecodeError({
            message: "Venice returned a non-JSON response body.",
          })
      )
    );
  });

  return yield* attempt.pipe(
    Effect.timeoutOrElse({
      duration: Duration.millis(timeoutMs),
      orElse: () =>
        Effect.fail(
          new VeniceRequestError({
            message: `Venice request timed out after ${String(timeoutMs)}ms.`,
          })
        ),
    })
  );
});

export const VeniceHttpClientLive = (config: VeniceHttpConfig) =>
  Layer.effect(
    VeniceClient,
    Effect.gen(function* buildVeniceClient() {
      const client = yield* HttpClient.HttpClient;
      const timeoutMs = config.timeoutMs ?? 8000;
      const baseUrl = config.baseUrl.replace(/\/+$/, "");

      const fetchRateLimits = Effect.fn("VeniceHttp.fetchRateLimits")(
        function* loadRateLimits(): Effect.fn.Return<
          VeniceRateLimitsResponse,
          VeniceAuthError | VeniceRequestError | VeniceDecodeError
        > {
          const payload = yield* executeGetJson(
            client,
            `${baseUrl}/api_keys/rate_limits`,
            config.apiKey,
            timeoutMs
          );

          return yield* decodeRateLimits(payload).pipe(
            Effect.tapError((cause) => Effect.logError(cause)),
            Effect.mapError(
              () =>
                new VeniceDecodeError({
                  message: "Venice /api_keys/rate_limits schema mismatch.",
                })
            )
          );
        }
      );

      const fetchOptionalBillingBalance = Effect.fn(
        "VeniceHttp.fetchOptionalBillingBalance"
      )(function* loadBillingBalance(): Effect.fn.Return<
        Option.Option<VeniceBillingBalanceResponse>
      > {
        if (config.adminApiKey === undefined) {
          return Option.none();
        }

        const attempt = yield* executeGetJson(
          client,
          `${baseUrl}/billing/balance`,
          config.adminApiKey,
          timeoutMs
        ).pipe(
          Effect.flatMap((payload) =>
            decodeBillingBalance(payload).pipe(
              Effect.tapError((cause) => Effect.logError(cause)),
              Effect.mapError(
                () =>
                  new VeniceDecodeError({
                    message: "Venice /billing/balance schema mismatch.",
                  })
              )
            )
          ),
          Effect.option
        );

        return attempt;
      });

      const fetchSnapshot = Effect.fn("VeniceHttp.fetchSnapshot")(
        function* loadSnapshot() {
          const [rateLimits, billingBalance] = yield* Effect.all([
            fetchRateLimits(),
            fetchOptionalBillingBalance(),
          ]);

          return normalizeVeniceSnapshot(
            rateLimits,
            Option.getOrUndefined(billingBalance)
          );
        }
      );

      return VeniceClient.of({ fetchSnapshot: fetchSnapshot() });
    })
  );
