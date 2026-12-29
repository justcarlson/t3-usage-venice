import { describe, expect, it } from "@effect/vitest";
import { Schema } from "effect";

import {
  computeMonthlyCycleWindow,
  computeT3Quota,
  EMPTY_HIGH_WATER_MARKS,
  normalizeVeniceSnapshot,
  T3QuotaResponseSchema,
  updateHighWaterMarks,
} from "../src/index.js";
import type { QuotaPolicyConfig } from "../src/index.js";

const decodeT3 = Schema.decodeUnknownSync(T3QuotaResponseSchema);

const basePolicy: QuotaPolicyConfig = {
  accountId: "venice",
  accountLabel: "Venice AI",
  bundledCreditsCap: 225,
  cacheTtlMs: 60_000,
  staleMaxAgeMs: 600_000,
};

describe("computeT3Quota", () => {
  it("maps bundled credits against configured cap and emits valid T3 v1 JSON", () => {
    const snapshot = normalizeVeniceSnapshot({
      data: {
        accessPermitted: true,
        apiTier: { id: "paid", isCharged: true },
        balances: {
          BUNDLED_CREDITS: 191.1466747,
          DIEM: 0,
          USD: 0.09584969,
        },
        keyExpiration: null,
        nextEpochBegins: "2026-12-16T00:00:00.000Z",
      },
    });

    const quota = computeT3Quota(
      snapshot,
      {
        ...basePolicy,
        bundledResetAnchor: "2026-01-15T00:00:00Z",
        providerInstanceId: "opencode",
      },
      EMPTY_HIGH_WATER_MARKS,
      Date.parse("2026-01-20T12:00:00Z")
    );
    const parsed = decodeT3(quota);

    expect(parsed.version).toBe(1);
    expect(parsed.accounts).toHaveLength(1);
    expect(parsed.accounts[0]?.providerInstanceId).toBe("opencode");
    expect(parsed.accounts[0]?.windows).toEqual([
      {
        id: "bundled-credits",
        kind: "monthly",
        label: "Bundled credits ($191.15 / $225.00)",
        resetsAt: "2026-02-15T00:00:00.000Z",
        usedPercent: 15.05,
        windowDurationMins: 44_640,
      },
    ]);
  });

  it("tracks high-water mark when no explicit bundled cap is configured", () => {
    const policyWithoutCap: QuotaPolicyConfig = {
      accountId: "venice",
      accountLabel: "Venice AI",
      cacheTtlMs: 60_000,
      staleMaxAgeMs: 600_000,
    };

    const first = normalizeVeniceSnapshot({
      data: {
        accessPermitted: true,
        balances: { BUNDLED_CREDITS: 100, DIEM: 0, USD: 0 },
      },
    });
    const hw1 = updateHighWaterMarks(EMPTY_HIGH_WATER_MARKS, first);
    const q1 = computeT3Quota(first, policyWithoutCap, hw1);

    expect(q1.accounts[0]?.windows[0]?.usedPercent).toBe(0);

    const second = normalizeVeniceSnapshot({
      data: {
        accessPermitted: true,
        balances: { BUNDLED_CREDITS: 75, DIEM: 0, USD: 0 },
      },
    });
    const hw2 = updateHighWaterMarks(hw1, second);
    const q2 = computeT3Quota(second, policyWithoutCap, hw2);

    expect(q2.accounts[0]?.windows[0]?.usedPercent).toBe(25);
    expect(q2.accounts[0]?.windows[0]?.label).toBe("Bundled credits ($75.00)");
    expect(q2.accounts[0]?.windows[0]?.resetsAt).toBeUndefined();
    expect(q2.accounts[0]?.windows[0]?.windowDurationMins).toBeUndefined();
  });

  it("combines billing/balance diemEpochAllocation with nextEpochBegins", () => {
    const snapshot = normalizeVeniceSnapshot(
      {
        data: {
          accessPermitted: true,
          balances: { BUNDLED_CREDITS: 0, DIEM: 90.5, USD: 25 },
          nextEpochBegins: "2026-12-16T00:00:00.000Z",
        },
      },
      {
        balances: {
          bundledCredits: 0,
          diem: 90.5,
          earnedCredits: 0,
          usd: 25,
        },
        canConsume: true,
        consumptionCurrency: "DIEM",
        diemEpochAllocation: 100,
      }
    );

    const quota = computeT3Quota(
      snapshot,
      {
        accountId: "venice",
        accountLabel: "Venice AI",
        cacheTtlMs: 60_000,
        staleMaxAgeMs: 600_000,
        usdCap: 50,
      },
      EMPTY_HIGH_WATER_MARKS
    );

    expect(quota.accounts[0]?.providerInstanceId).toBeUndefined();
    expect(quota.accounts[0]?.windows).toEqual([
      {
        id: "diem-epoch",
        kind: "session",
        label: "DIEM epoch (90.50 / 100.00)",
        resetsAt: "2026-12-16T00:00:00.000Z",
        usedPercent: 9.5,
        windowDurationMins: 1440,
      },
      {
        id: "usd-balance",
        kind: "other",
        label: "USD balance ($25.00 / $50.00)",
        usedPercent: 50,
      },
    ]);
  });

  it("omits invalid resetsAt and flags accessPermitted=false at 100% used", () => {
    const snapshot = normalizeVeniceSnapshot({
      data: {
        accessPermitted: false,
        balances: { BUNDLED_CREDITS: 0, DIEM: 0, USD: 0 },
        nextEpochBegins: "not-a-timestamp",
      },
    });

    const quota = computeT3Quota(
      snapshot,
      {
        accountId: "venice",
        accountLabel: "Venice AI",
        cacheTtlMs: 60_000,
        staleMaxAgeMs: 600_000,
      },
      EMPTY_HIGH_WATER_MARKS
    );

    expect(quota.accounts[0]?.windows).toEqual([
      {
        id: "account-status",
        kind: "other",
        label: "Account exhausted or access denied",
        usedPercent: 100,
      },
    ]);
  });

  it("rolls monthly reset anchors across month boundaries with end-of-month clamping", () => {
    expect(
      computeMonthlyCycleWindow(
        "2026-01-31T06:30:00Z",
        Date.parse("2026-02-15T00:00:00Z")
      )
    ).toEqual({
      cycleStart: "2026-01-31T06:30:00.000Z",
      resetsAt: "2026-02-28T06:30:00.000Z",
      windowDurationMins: 28 * 1440,
    });

    expect(
      computeMonthlyCycleWindow(
        "2026-01-31T06:30:00Z",
        Date.parse("2026-02-28T06:30:00Z")
      )
    ).toEqual({
      cycleStart: "2026-02-28T06:30:00.000Z",
      resetsAt: "2026-03-31T06:30:00.000Z",
      windowDurationMins: 31 * 1440,
    });

    expect(
      computeMonthlyCycleWindow(
        "2026-05-15T00:00:00Z",
        Date.parse("2026-04-20T00:00:00Z")
      )
    ).toEqual({
      cycleStart: "2026-04-15T00:00:00.000Z",
      resetsAt: "2026-05-15T00:00:00.000Z",
      windowDurationMins: 30 * 1440,
    });

    expect(
      computeMonthlyCycleWindow(
        "invalid-date",
        Date.parse("2026-04-20T00:00:00Z")
      )
    ).toBeUndefined();
  });
});
