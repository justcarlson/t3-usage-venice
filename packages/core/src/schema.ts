import { Schema } from "effect";

export const VeniceBalancesSchema = Schema.Struct({
  USD: Schema.optional(Schema.NullOr(Schema.Finite)),
  DIEM: Schema.optional(Schema.NullOr(Schema.Finite)),
  BUNDLED_CREDITS: Schema.optional(Schema.NullOr(Schema.Finite)),
  EARNED_CREDITS: Schema.optional(Schema.NullOr(Schema.Finite)),
});

export const VeniceApiTierSchema = Schema.Struct({
  id: Schema.String,
  isCharged: Schema.Boolean,
});

export const VeniceRateLimitsDataSchema = Schema.Struct({
  accessPermitted: Schema.Boolean,
  apiTier: Schema.optional(Schema.NullOr(VeniceApiTierSchema)),
  balances: VeniceBalancesSchema,
  keyExpiration: Schema.optional(Schema.NullOr(Schema.String)),
  nextEpochBegins: Schema.optional(Schema.NullOr(Schema.String)),
});

export const VeniceRateLimitsResponseSchema = Schema.Struct({
  data: VeniceRateLimitsDataSchema,
});

export type VeniceRateLimitsResponse = Schema.Schema.Type<
  typeof VeniceRateLimitsResponseSchema
>;

export const VeniceBillingBalancesSchema = Schema.Struct({
  diem: Schema.optional(Schema.NullOr(Schema.Finite)),
  usd: Schema.optional(Schema.NullOr(Schema.Finite)),
  bundledCredits: Schema.optional(Schema.NullOr(Schema.Finite)),
  earnedCredits: Schema.optional(Schema.NullOr(Schema.Finite)),
});

export const VeniceBillingBalanceResponseSchema = Schema.Struct({
  canConsume: Schema.Boolean,
  consumptionCurrency: Schema.NullOr(Schema.String),
  balances: VeniceBillingBalancesSchema,
  diemEpochAllocation: Schema.optional(Schema.NullOr(Schema.Finite)),
});

export type VeniceBillingBalanceResponse = Schema.Schema.Type<
  typeof VeniceBillingBalanceResponseSchema
>;

export const VeniceSnapshotSchema = Schema.Struct({
  accessPermitted: Schema.Boolean,
  apiTierId: Schema.optional(Schema.String),
  usd: Schema.Finite,
  diem: Schema.Finite,
  bundledCredits: Schema.Finite,
  earnedCredits: Schema.Finite,
  diemEpochAllocation: Schema.optional(Schema.Finite),
  nextEpochBegins: Schema.optional(Schema.String),
});

export type VeniceSnapshot = Schema.Schema.Type<typeof VeniceSnapshotSchema>;

export const T3WindowKindSchema = Schema.Literals([
  "session",
  "weekly",
  "monthly",
  "other",
]);

export type T3WindowKind = Schema.Schema.Type<typeof T3WindowKindSchema>;

export const T3QuotaWindowSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  kind: T3WindowKindSchema,
  label: Schema.NonEmptyString,
  usedPercent: Schema.Finite.check(
    Schema.isBetween({ minimum: 0, maximum: 100 })
  ),
  resetsAt: Schema.optional(Schema.NonEmptyString),
  windowDurationMins: Schema.optional(
    Schema.Int.check(Schema.isGreaterThan(0))
  ),
});

export type T3QuotaWindow = Schema.Schema.Type<typeof T3QuotaWindowSchema>;

export const T3QuotaAccountSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  label: Schema.NonEmptyString,
  providerInstanceId: Schema.optional(Schema.NonEmptyString),
  windows: Schema.Array(T3QuotaWindowSchema),
});

export type T3QuotaAccount = Schema.Schema.Type<typeof T3QuotaAccountSchema>;

export const T3QuotaResponseSchema = Schema.Struct({
  version: Schema.Literal(1),
  accounts: Schema.Array(T3QuotaAccountSchema),
});

export type T3QuotaResponse = Schema.Schema.Type<typeof T3QuotaResponseSchema>;

const UsdAmount = Schema.String.check(Schema.isPattern(/^\d+\.\d{2}$/));

export const MeteredSnapshotResponseSchema = Schema.Struct({
  schema: Schema.Literal("jstack.metered-snapshot/1"),
  source: Schema.Literal("venice"),
  observed_at: Schema.NonEmptyString,
  access_permitted: Schema.Boolean,
  cycle_start: Schema.NonEmptyString,
  cycle_reset: Schema.NonEmptyString,
  cycle_allocation_usd: UsdAmount,
  remaining_usd: UsdAmount,
  pending_debits_usd: Schema.Literal("0.00"),
});

export type MeteredSnapshotResponse = Schema.Schema.Type<
  typeof MeteredSnapshotResponseSchema
>;

export const QuotaPolicyConfigSchema = Schema.Struct({
  accountId: Schema.String,
  accountLabel: Schema.String,
  providerInstanceId: Schema.optional(Schema.String),
  bundledCreditsCap: Schema.optional(Schema.Finite),
  bundledResetAnchor: Schema.optional(Schema.NonEmptyString),
  diemCap: Schema.optional(Schema.Finite),
  usdCap: Schema.optional(Schema.Finite),
  cacheTtlMs: Schema.Finite,
  staleMaxAgeMs: Schema.Finite,
});

export type QuotaPolicyConfig = Schema.Schema.Type<
  typeof QuotaPolicyConfigSchema
>;

export const HighWaterMarksSchema = Schema.Struct({
  bundledCredits: Schema.Finite,
  diem: Schema.Finite,
  usd: Schema.Finite,
});

export type HighWaterMarks = Schema.Schema.Type<typeof HighWaterMarksSchema>;

export const EMPTY_HIGH_WATER_MARKS: HighWaterMarks = {
  bundledCredits: 0,
  diem: 0,
  usd: 0,
};
