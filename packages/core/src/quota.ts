import type {
  HighWaterMarks,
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

  const parsed = Date.parse(trimmed);

  return Number.isFinite(parsed) ? trimmed : undefined;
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

const buildBundledWindow = (
  snapshot: VeniceSnapshot,
  bundledCap: number | undefined,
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
      ? `Bundled credits ($${formatNumber(snapshot.bundledCredits)} left)`
      : `Bundled credits ($${formatNumber(snapshot.bundledCredits)} / $${formatNumber(bundledCap)} left)`;

  return {
    id: "bundled-credits",
    kind: "monthly",
    label,
    usedPercent,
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
      ? `DIEM epoch (${formatNumber(snapshot.diem)} left)`
      : `DIEM epoch (${formatNumber(snapshot.diem)} / ${formatNumber(diemCap)} left)`;

  return {
    id: "diem-epoch",
    kind: "session",
    label,
    usedPercent,
    ...(snapshot.nextEpochBegins === undefined
      ? {}
      : { resetsAt: snapshot.nextEpochBegins }),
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
      ? `USD balance ($${formatNumber(snapshot.usd)} left)`
      : `USD balance ($${formatNumber(snapshot.usd)} / $${formatNumber(usdCap)} left)`;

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
  highWater: HighWaterMarks
): T3QuotaResponse => {
  const windows: T3QuotaWindow[] = [];
  const bundledWindow = buildBundledWindow(
    snapshot,
    optionalPositive(config.bundledCreditsCap),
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
      label: `Earned credits ($${formatNumber(snapshot.earnedCredits)} left)`,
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
      label: "No active balance ($0.00 left)",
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
