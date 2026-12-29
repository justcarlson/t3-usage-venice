import { ConfigError, parseBundledResetAnchor } from "@t3-usage-venice/core";
import type { QuotaPolicyConfig } from "@t3-usage-venice/core";
import { Config, DateTime, Effect, FileSystem, Option, Redacted } from "effect";

export interface RuntimeConfig {
  readonly veniceApiKey: Redacted.Redacted;
  readonly veniceAdminApiKey?: Redacted.Redacted | undefined;
  readonly veniceBaseUrl: string;
  readonly quotaAuthToken?: Redacted.Redacted | undefined;
  readonly host: string;
  readonly port: number;
  readonly quotaPath: `/${string}`;
  readonly policy: QuotaPolicyConfig;
}

const optionalEnvString = (name: string) =>
  Config.option(Config.String(name)).pipe(
    Effect.map((opt) => {
      const trimmed = Option.getOrUndefined(opt)?.trim();

      return trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined;
    }),
    Effect.mapError(
      (cause) =>
        new ConfigError({
          message: `Failed to read ${name}: ${cause.message}`,
        })
    )
  );

const optionalEnvPositiveNumber = Effect.fnUntraced(
  function* optionalEnvPositiveNumber(name: string) {
    const raw = yield* optionalEnvString(name);

    if (raw === undefined) {
      return;
    }

    const parsed = Number(raw);

    if (!Number.isFinite(parsed) || parsed <= 0) {
      return yield* new ConfigError({
        message: `${name} must be a positive finite number.`,
      });
    }

    return parsed;
  }
);

const optionalBundledResetAnchor = Effect.fnUntraced(
  function* optionalBundledResetAnchor() {
    const name = "VENICE_BUNDLED_RESET_ANCHOR";
    const raw = yield* optionalEnvString(name);

    if (raw === undefined) {
      return;
    }

    const parsed = parseBundledResetAnchor(raw);

    if (Option.isNone(parsed)) {
      return yield* new ConfigError({
        message: `${name} must be a valid ISO-8601 timestamp.`,
      });
    }

    return DateTime.formatIso(parsed.value);
  }
);

const optionalEnvIntInRange = Effect.fnUntraced(function* optionalEnvIntInRange(
  name: string,
  defaultValue: number,
  min: number,
  max: number
) {
  const raw = yield* optionalEnvString(name);

  if (raw === undefined) {
    return defaultValue;
  }

  const parsed = Number(raw);

  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    return yield* new ConfigError({
      message: `${name} must be an integer between ${String(min)} and ${String(max)}.`,
    });
  }

  return parsed;
});

const readSecretValue = Effect.fn("config.readSecretValue")(
  function* readSecretValue(valueEnv: string, fileEnv: string) {
    const filePath = yield* optionalEnvString(fileEnv);

    if (filePath !== undefined) {
      const fs = yield* FileSystem.FileSystem;
      const raw = yield* fs.readFileString(filePath).pipe(
        Effect.mapError(
          (cause) =>
            new ConfigError({
              message: `Failed to read ${fileEnv} at ${filePath}: ${cause.message}`,
            })
        )
      );
      const trimmed = raw.trim();

      if (trimmed.length === 0) {
        return yield* new ConfigError({
          message: `${fileEnv} at ${filePath} is empty.`,
        });
      }

      return Redacted.make(trimmed);
    }

    const direct = yield* optionalEnvString(valueEnv);

    return direct === undefined ? undefined : Redacted.make(direct);
  }
);

const normalizeBaseUrl = Effect.fn("config.normalizeBaseUrl")(
  function* normalizeBaseUrl(raw: string) {
    const parsed = URL.parse(raw);

    if (
      parsed === null ||
      (parsed.protocol !== "https:" && parsed.protocol !== "http:")
    ) {
      return yield* new ConfigError({
        message: "VENICE_BASE_URL must be a valid http or https URL.",
      });
    }

    return parsed.toString().replace(/\/+$/, "");
  }
);

const normalizeQuotaPath = Effect.fn("config.normalizeQuotaPath")(
  function* normalizePath(
    raw: string
  ): Effect.fn.Return<`/${string}`, ConfigError> {
    if (!raw.startsWith("/")) {
      return yield* new ConfigError({
        message: "QUOTA_PATH must start with '/'.",
      });
    }

    const collapsed = raw.replace(/\/+$/, "");
    const suffix = collapsed.slice(1);

    return `/${suffix}`;
  }
);

export const loadPortConfig = Effect.fn("config.loadPortConfig")(
  function* loadPortConfig() {
    return yield* optionalEnvIntInRange("PORT", 8787, 1, 65_535);
  }
);

export const loadRuntimeConfig = Effect.fn("config.loadRuntimeConfig")(
  function* loadRuntimeConfig(): Effect.fn.Return<
    RuntimeConfig,
    ConfigError,
    FileSystem.FileSystem
  > {
    const veniceApiKey = yield* readSecretValue(
      "VENICE_API_KEY",
      "VENICE_API_KEY_FILE"
    );

    if (veniceApiKey === undefined) {
      return yield* new ConfigError({
        message: "Set VENICE_API_KEY or VENICE_API_KEY_FILE.",
      });
    }

    const veniceAdminApiKey = yield* readSecretValue(
      "VENICE_ADMIN_API_KEY",
      "VENICE_ADMIN_API_KEY_FILE"
    );
    const quotaAuthToken = yield* readSecretValue(
      "QUOTA_AUTH_TOKEN",
      "QUOTA_AUTH_TOKEN_FILE"
    );

    const rawBaseUrl =
      (yield* optionalEnvString("VENICE_BASE_URL")) ??
      "https://api.venice.ai/api/v1";
    const veniceBaseUrl = yield* normalizeBaseUrl(rawBaseUrl);

    const host = (yield* optionalEnvString("HOST")) ?? "127.0.0.1";
    const port = yield* loadPortConfig();
    const rawQuotaPath =
      (yield* optionalEnvString("QUOTA_PATH")) ?? "/usage/venice";
    const quotaPath = yield* normalizeQuotaPath(rawQuotaPath);

    const cacheTtlSeconds = yield* optionalEnvIntInRange(
      "CACHE_TTL_SECONDS",
      60,
      1,
      86_400
    );
    const staleMaxAgeSeconds = yield* optionalEnvIntInRange(
      "STALE_MAX_AGE_SECONDS",
      600,
      0,
      86_400
    );

    const accountId =
      (yield* optionalEnvString("VENICE_ACCOUNT_ID")) ?? "venice";
    const accountLabel =
      (yield* optionalEnvString("VENICE_ACCOUNT_LABEL")) ?? "Venice AI";
    const providerInstanceId = yield* optionalEnvString(
      "T3_PROVIDER_INSTANCE_ID"
    );
    const bundledCreditsCap = yield* optionalEnvPositiveNumber(
      "VENICE_BUNDLED_CREDITS_CAP"
    );
    const bundledResetAnchor = yield* optionalBundledResetAnchor();
    const diemCap = yield* optionalEnvPositiveNumber("VENICE_DIEM_CAP");
    const usdCap = yield* optionalEnvPositiveNumber("VENICE_USD_CAP");

    const policy: QuotaPolicyConfig = {
      accountId,
      accountLabel,
      ...(providerInstanceId === undefined ? {} : { providerInstanceId }),
      ...(bundledCreditsCap === undefined ? {} : { bundledCreditsCap }),
      ...(bundledResetAnchor === undefined ? {} : { bundledResetAnchor }),
      ...(diemCap === undefined ? {} : { diemCap }),
      ...(usdCap === undefined ? {} : { usdCap }),
      cacheTtlMs: cacheTtlSeconds * 1000,
      staleMaxAgeMs: staleMaxAgeSeconds * 1000,
    };

    return {
      veniceApiKey,
      ...(veniceAdminApiKey === undefined ? {} : { veniceAdminApiKey }),
      veniceBaseUrl,
      ...(quotaAuthToken === undefined ? {} : { quotaAuthToken }),
      host,
      port,
      quotaPath,
      policy,
    };
  }
);
