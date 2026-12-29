import { Schema } from "effect";

export class VeniceAuthError extends Schema.TaggedError<VeniceAuthError>()(
  "VeniceAuthError",
  {
    status: Schema.Finite,
    message: Schema.String,
  }
) {}

export class VeniceRequestError extends Schema.TaggedError<VeniceRequestError>()(
  "VeniceRequestError",
  {
    status: Schema.optional(Schema.Finite),
    message: Schema.String,
  }
) {}

export class VeniceDecodeError extends Schema.TaggedError<VeniceDecodeError>()(
  "VeniceDecodeError",
  {
    message: Schema.String,
  }
) {}

export class ConfigError extends Schema.TaggedError<ConfigError>()(
  "ConfigError",
  {
    message: Schema.String,
  }
) {}

export class MeteredSnapshotPolicyError extends Schema.TaggedError<
  MeteredSnapshotPolicyError,
  { readonly brand: unique symbol }
>()("MeteredSnapshotPolicyError", {}) {}

export const QuotaFailureSchema = Schema.Union([
  VeniceAuthError,
  VeniceRequestError,
  VeniceDecodeError,
  ConfigError,
]);

export type QuotaFailure = Schema.Schema.Type<typeof QuotaFailureSchema>;
