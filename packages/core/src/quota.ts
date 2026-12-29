import { DateTime, Option } from "effect";

import type {
  HighWaterMarks,
  MeteredSnapshotResponse,
  QuotaPolicyConfig,
  T3QuotaAccount,
  T3QuotaResponse,
  T3QuotaWindow,
  VeniceBillingBalanceResponse,
  VeniceRateLimitsResponse,
  VeniceSnapshot,
} from "./schema.js";

const finiteNonNegative = (value: number | null | undefined): number => {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return 0;
  }

  return value;
};

const optionalPositive = (
  value: number | null | undefined
): number | undefined => {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }

  return value;
};

const validIsoTimestamp = (
  value: string | null | undefined
): string | undefined => {
  if (typeof value !== "string") {
    return undefined;
  }

  const trimmed = value.trim();

  if (trimmed.length === 0) {
    return undefined;
  }

  const parsed = DateTime.make(trimmed);

  return Option.isSome(parsed) ? trimmed : undefined;
};

const roundTwo = (value: number): number => Math.round(value * 100) / 100;

const formatNumber = (value: number): string => roundTwo(value).toFixed(2);

const computeUsedPercent = (remaining: number, cap: number): number => {
  if (cap <= 0) {
    return remaining > 0 ? 0 : 100;
  }

  const ratio = ((cap - remaining) / cap) * 100;
  const clamped = Math.min(100, Math.max(0, ratio));

  return roundTwo(clamped);
};

export const normalizeVeniceSnapshot = (
  rateLimits: VeniceRateLimitsResponse,
  billingBalance?: VeniceBillingBalanceResponse
): VeniceSnapshot => {
  const { data } = rateLimits;
  const usd = finiteNonNegative(
    billingBalance?.balances.usd ?? data.balances.USD
  );
  const diem = finiteNonNegative(
    billingBalance?.balances.diem ?? data.balances.DIEM
  );
  const bundledCredits = finiteNonNegative(
    billingBalance?.balances.bundledCredits ?? data.balances.BUNDLED_CREDITS
  );
  const earnedCredits = finiteNonNegative(
    billingBalance?.balances.earnedCredits ?? data.balances.EARNED_CREDITS
  );
  const diemEpochAllocation = optionalPositive(
    billingBalance?.diemEpochAllocation
  );
  const nextEpochBegins = validIsoTimestamp(data.nextEpochBegins);
  const apiTierId = data.apiTier?.id;

  return {
    accessPermitted:
      billingBalance === undefined
        ? data.accessPermitted
        : data.accessPermitted && billingBalance.canConsume,
    ...(apiTierId !== undefined && apiTierId.length > 0 ? { apiTierId } : {}),
    usd,
    diem,
    bundledCredits,
    earnedCredits,
    ...(diemEpochAllocation === undefined ? {} : { diemEpochAllocation }),
    ...(nextEpochBegins === undefined ? {} : { nextEpochBegins }),
  };
};

export const updateHighWaterMarks = (
  previous: HighWaterMarks,
  snapshot: VeniceSnapshot
): HighWaterMarks => ({
  bundledCredits: Math.max(previous.bundledCredits, snapshot.bundledCredits),
  diem: Math.max(previous.diem, snapshot.diem),
  usd: Math.max(previous.usd, snapshot.usd),
});

const MINUTES_PER_MS = 60_000;
const DIEM_EPOCH_DURATION_MINS = 1440;

const daysInUtcMonth = (year: number, monthOneBased: number): number => {
  switch (monthOneBased) {
    case 2: {
      const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
      return isLeap ? 29 : 28;
    }
    case 4:
    case 6:
    case 9:
    case 11: {
      return 30;
    }
    default: {
      return 31;
    }
  }
};

const monthBoundary = (
  anchor: DateTime.DateTime.Parts,
  monthOffset: number
): DateTime.Utc => {
  const totalMonths = anchor.year * 12 + (anchor.month - 1) + monthOffset;
  const year = Math.floor(totalMonths / 12);
  const month = (((totalMonths % 12) + 12) % 12) + 1;
  const day = Math.min(anchor.day, daysInUtcMonth(year, month));

  return DateTime.makeUnsafe({
    day,
    hour: anchor.hour,
    millisecond: anchor.millisecond,
    minute: anchor.minute,
    month,
    second: anchor.second,
    year,
  });
};

export const computeMonthlyCycleWindow = (
  anchorIso: string,
  nowMs: number
):
  | {
      readonly cycleStart: string;
      readonly resetsAt: string;
      readonly windowDurationMins: number;
    }
  | undefined => {
  const anchorOpt = DateTime.make(anchorIso);
  const nowOpt = Number.isFinite(nowMs) ? DateTime.make(nowMs) : Option.none();

  if (Option.isNone(anchorOpt) || Option.isNone(nowOpt)) {
    return undefined;
  }

  const anchorParts = DateTime.toPartsUtc(anchorOpt.value);
  const nowParts = DateTime.toPartsUtc(nowOpt.value);

  let offset =
    (nowParts.year - anchorParts.year) * 12 +
    (nowParts.month - anchorParts.month);

  while (
    DateTime.toEpochMillis(monthBoundary(anchorParts, offset + 1)) <= nowMs
  ) {
    offset += 1;
  }

  while (DateTime.toEpochMillis(monthBoundary(anchorParts, offset)) > nowMs) {
    offset -= 1;
  }

  const cycleStart = monthBoundary(anchorParts, offset);
  const cycleEnd = monthBoundary(anchorParts, offset + 1);
  const windowDurationMins = Math.round(
    (DateTime.toEpochMillis(cycleEnd) - DateTime.toEpochMillis(cycleStart)) /
      MINUTES_PER_MS
  );

  if (windowDurationMins <= 0) {
    return undefined;
  }

  return {
    cycleStart: DateTime.formatIso(cycleStart),
    resetsAt: DateTime.formatIso(cycleEnd),
    windowDurationMins,
  };
};

export const parseBundledResetAnchor = (value: string) => {
  // Check the calendar date before converting offsets to UTC. DateTime.make
  // otherwise normalizes impossible days such as February 31 into March.
  const date = value.slice(0, 10);
  const day = DateTime.make(date);
  if (Option.isNone(day) || DateTime.formatIsoDateUtc(day.value) !== date) {
    return Option.none<DateTime.Utc>();
  }

  return DateTime.make(value);
};

interface MeteredPolicy {
  readonly anchor: string;
  readonly cap: number;
}

export const getMeteredPolicy = (
  policy: QuotaPolicyConfig
): MeteredPolicy | undefined => {
  const cap = optionalPositive(policy.bundledCreditsCap);
  const anchor = policy.bundledResetAnchor?.trim();

  if (
    cap === undefined ||
    anchor === undefined ||
    Option.isNone(parseBundledResetAnchor(anchor))
  ) {
    return undefined;
  }

  return { anchor, cap };
};

export const computeMeteredSnapshot = (
  snapshot: VeniceSnapshot,
  cachedAtMs: number,
  policy: MeteredPolicy
): MeteredSnapshotResponse | undefined => {
  const cycle = computeMonthlyCycleWindow(policy.anchor, cachedAtMs);

  if (cycle === undefined) {
    return undefined;
  }

  return {
    schema: "jstack.metered-snapshot/1",
    source: "venice",
    observed_at: DateTime.formatIso(DateTime.makeUnsafe(cachedAtMs)),
    access_permitted: snapshot.accessPermitted,
    cycle_start: cycle.cycleStart,
    cycle_reset: cycle.resetsAt,
    cycle_allocation_usd: formatNumber(policy.cap),
    remaining_usd: formatNumber(snapshot.bundledCredits),
    pending_debits_usd: "0.00",
  };
};

const buildBundledWindow = (
  snapshot: VeniceSnapshot,
  bundledCap: number | undefined,
  bundledResetAnchor: string | undefined,
  nowMs: number | undefined,
  highWater: HighWaterMarks
): T3QuotaWindow | undefined => {
  if (snapshot.bundledCredits <= 0 && bundledCap === undefined) {
    return undefined;
  }

  const denominator =
    bundledCap ?? Math.max(snapshot.bundledCredits, highWater.bundledCredits);
  const usedPercent = computeUsedPercent(snapshot.bundledCredits, denominator);
  const label =
    bundledCap === undefined
      ? `Bundled credits ($${formatNumber(snapshot.bundledCredits)})`
      : `Bundled credits ($${formatNumber(snapshot.bundledCredits)} / $${formatNumber(bundledCap)})`;
  const cycle =
    bundledResetAnchor === undefined || nowMs === undefined
      ? undefined
      : computeMonthlyCycleWindow(bundledResetAnchor, nowMs);

  return {
    id: "bundled-credits",
    kind: "monthly",
    label,
    usedPercent,
    ...(cycle === undefined
      ? {}
      : {
          resetsAt: cycle.resetsAt,
          windowDurationMins: cycle.windowDurationMins,
        }),
  };
};

const buildDiemWindow = (
  snapshot: VeniceSnapshot,
  diemCap: number | undefined,
  highWater: HighWaterMarks
): T3QuotaWindow | undefined => {
  if (snapshot.diem <= 0 && diemCap === undefined) {
    return undefined;
  }

  const denominator = diemCap ?? Math.max(snapshot.diem, highWater.diem);
  const usedPercent = computeUsedPercent(snapshot.diem, denominator);
  const label =
    diemCap === undefined
      ? `DIEM epoch (${formatNumber(snapshot.diem)})`
      : `DIEM epoch (${formatNumber(snapshot.diem)} / ${formatNumber(diemCap)})`;

  return {
    id: "diem-epoch",
    kind: "session",
    label,
    usedPercent,
    ...(snapshot.nextEpochBegins === undefined
      ? {}
      : {
          resetsAt: snapshot.nextEpochBegins,
          windowDurationMins: DIEM_EPOCH_DURATION_MINS,
        }),
  };
};

const buildUsdWindow = (
  snapshot: VeniceSnapshot,
  usdCap: number | undefined,
  highWater: HighWaterMarks
): T3QuotaWindow | undefined => {
  const shouldShowUsd =
    usdCap !== undefined ||
    (snapshot.bundledCredits === 0 && snapshot.diem === 0 && snapshot.usd > 0);

  if (!shouldShowUsd) {
    return undefined;
  }

  const denominator = usdCap ?? Math.max(snapshot.usd, highWater.usd);
  const usedPercent = computeUsedPercent(snapshot.usd, denominator);
  const label =
    usdCap === undefined
      ? `USD balance ($${formatNumber(snapshot.usd)})`
      : `USD balance ($${formatNumber(snapshot.usd)} / $${formatNumber(usdCap)})`;

  return {
    id: "usd-balance",
    kind: "other",
    label,
    usedPercent,
  };
};

export const computeT3Quota = (
  snapshot: VeniceSnapshot,
  config: QuotaPolicyConfig,
  highWater: HighWaterMarks,
  nowMs?: number
): T3QuotaResponse => {
  const windows: T3QuotaWindow[] = [];
  const bundledWindow = buildBundledWindow(
    snapshot,
    optionalPositive(config.bundledCreditsCap),
    config.bundledResetAnchor,
    nowMs,
    highWater
  );
  const diemWindow = buildDiemWindow(
    snapshot,
    optionalPositive(snapshot.diemEpochAllocation) ??
      optionalPositive(config.diemCap),
    highWater
  );
  const usdWindow = buildUsdWindow(
    snapshot,
    optionalPositive(config.usdCap),
    highWater
  );

  if (bundledWindow !== undefined) {
    windows.push(bundledWindow);
  }

  if (diemWindow !== undefined) {
    windows.push(diemWindow);
  }

  if (usdWindow !== undefined) {
    windows.push(usdWindow);
  }

  if (snapshot.earnedCredits > 0) {
    windows.push({
      id: "earned-credits",
      kind: "other",
      label: `Earned credits ($${formatNumber(snapshot.earnedCredits)})`,
      usedPercent: 0,
    });
  }

  if (!snapshot.accessPermitted) {
    windows.push({
      id: "account-status",
      kind: "other",
      label: "Account exhausted or access denied",
      usedPercent: 100,
    });
  } else if (windows.length === 0) {
    windows.push({
      id: "balance",
      kind: "other",
      label: "No active balance ($0.00)",
      usedPercent: 100,
    });
  }

  const providerInstanceId = config.providerInstanceId?.trim();
  const account: T3QuotaAccount = {
    id: config.accountId.trim() || "venice",
    label: config.accountLabel.trim() || "Venice AI",
    ...(providerInstanceId !== undefined && providerInstanceId.length > 0
      ? { providerInstanceId }
      : {}),
    windows,
  };

  return {
    version: 1,
    accounts: [account],
  };
};
