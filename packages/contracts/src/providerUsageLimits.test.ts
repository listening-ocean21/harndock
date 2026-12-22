import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  ProviderUsageLimitsUpdate,
  ServerProviderUsageBalance,
  ServerProviderUsageLimits,
} from "./providerUsageLimits.ts";
import { USAGE_CONTRACT_VERSION, UsageProviderKind } from "./usage.ts";

const checkedAt = "2026-09-03T12:00:00.000Z";
const fresh = {
  source: "deepseekApiKey" as const,
  currency: "CNY" as const,
  status: "fresh" as const,
  totalBalance: "12.3450",
  toppedUpBalance: "10.00",
  grantedBalance: null,
  updatedAt: checkedAt,
  lastAttemptAt: checkedAt,
};
const unavailable = {
  source: "deepseekApiKey" as const,
  currency: "CNY" as const,
  status: "unavailable" as const,
  totalBalance: null,
  toppedUpBalance: null,
  grantedBalance: null,
  updatedAt: null,
  lastAttemptAt: checkedAt,
  failure: "credentialMissing" as const,
};
const isBalance = Schema.is(ServerProviderUsageBalance);
const isLimits = Schema.is(ServerProviderUsageLimits);
const isUpdate = Schema.is(ProviderUsageLimitsUpdate);

describe("UsageProviderKind", () => {
  it("includes DSH without changing the wire version", () => {
    expect(Schema.is(UsageProviderKind)("dsh")).toBe(true);
    expect(USAGE_CONTRACT_VERSION).toBe(6);
  });
});

describe("ServerProviderUsageBalance", () => {
  it("accepts fresh, stale, and all unavailable failure variants", () => {
    expect(isBalance(fresh)).toBe(true);
    expect(isBalance({ ...fresh, toppedUpBalance: null, grantedBalance: null })).toBe(true);
    expect(
      isBalance({
        ...fresh,
        status: "stale",
        totalBalance: "-0.00",
        toppedUpBalance: null,
        grantedBalance: null,
        failure: "requestFailed",
      }),
    ).toBe(true);
    expect(
      isBalance({
        ...fresh,
        status: "stale",
        totalBalance: "0",
        failure: "invalidResponse",
      }),
    ).toBe(true);
    for (const failure of [
      "usageAccessRequired",
      "credentialMissing",
      "credentialInvalid",
      "requestFailed",
      "invalidResponse",
    ] as const) {
      expect(isBalance({ ...unavailable, failure })).toBe(true);
    }
  });

  it("accepts decimal zero and negative zero only for fresh and stale balances", () => {
    for (const zero of ["0", "-0", "0.00", "-0.00", "0000.0000"]) {
      expect(isBalance({ ...fresh, totalBalance: zero })).toBe(true);
      expect(
        isBalance({ ...fresh, status: "stale", totalBalance: zero, failure: "requestFailed" }),
      ).toBe(true);
    }
    expect(isBalance({ ...unavailable, totalBalance: "0" })).toBe(false);
    expect(isBalance({ ...unavailable, totalBalance: "0.00" })).toBe(false);
    expect(isBalance({ ...unavailable, toppedUpBalance: "0" })).toBe(false);
    expect(isBalance({ ...unavailable, grantedBalance: "0" })).toBe(false);
  });

  it("enforces the 64 character decimal limit", () => {
    const maxAmount = "1".repeat(64);
    expect(isBalance({ ...fresh, totalBalance: maxAmount })).toBe(true);
    expect(isBalance({ ...fresh, totalBalance: `${maxAmount}1` })).toBe(false);
    expect(isBalance({ ...fresh, toppedUpBalance: maxAmount })).toBe(true);
    expect(isBalance({ ...fresh, grantedBalance: maxAmount })).toBe(true);
  });

  it("rejects non-decimal and malformed amounts", () => {
    for (const amount of [
      "",
      "NaN",
      "Infinity",
      "1e3",
      "+1",
      ".5",
      "1.",
      " 1",
      "1 ",
      "1,000",
      "1.2.3",
      "--1",
      "١",
    ]) {
      expect(isBalance({ ...fresh, totalBalance: amount })).toBe(false);
      expect(isBalance({ ...fresh, toppedUpBalance: amount })).toBe(false);
      expect(isBalance({ ...fresh, grantedBalance: amount })).toBe(false);
    }
  });

  it("accepts real calendar dates and timezone offsets", () => {
    for (const timestamp of [
      checkedAt,
      "2024-02-29T23:59:59Z",
      "2000-02-29T12:00:00.123456+08:00",
      "2026-09-03T12:00:00-05:30",
    ]) {
      expect(isBalance({ ...fresh, updatedAt: timestamp })).toBe(true);
      expect(isBalance({ ...fresh, lastAttemptAt: timestamp })).toBe(true);
    }
  });

  it("rejects invalid ISO timestamps", () => {
    for (const timestamp of [
      "not-a-date",
      "2026-09-03",
      "2026-09-03T12:00:00",
      "2026-02-29T12:00:00.000Z",
      "2026-02-30T12:00:00.000Z",
      "1900-02-29T12:00:00.000Z",
      "2026-09-03T24:00:00.000Z",
      "2026-09-03T12:60:00.000Z",
      "2026-09-03T12:00:00+24:00",
      "2026-09-03T12:00:00+23:60",
      "2026-09-03T12:00:00+99:99",
    ]) {
      expect(isBalance({ ...fresh, updatedAt: timestamp })).toBe(false);
      expect(isBalance({ ...fresh, lastAttemptAt: timestamp })).toBe(false);
    }
  });

  it("rejects contradictory status combinations", () => {
    expect(isBalance({ ...fresh, totalBalance: null })).toBe(false);
    expect(isBalance({ ...fresh, updatedAt: null })).toBe(false);
    expect(isBalance({ ...fresh, failure: "requestFailed" })).toBe(false);
    expect(
      isBalance({ ...fresh, status: "stale", totalBalance: null, failure: "requestFailed" }),
    ).toBe(false);
    expect(
      isBalance({ ...fresh, status: "stale", updatedAt: null, failure: "requestFailed" }),
    ).toBe(false);
    expect(isBalance({ ...fresh, status: "stale" })).toBe(false);
    expect(isBalance({ ...fresh, status: "stale", failure: "usageAccessRequired" })).toBe(false);
    expect(isBalance({ ...unavailable, updatedAt: checkedAt })).toBe(false);
    const { failure: _failure, ...missingFailure } = unavailable;
    expect(isBalance(missingFailure)).toBe(false);
  });
});

describe("usage balance update contracts", () => {
  it("accepts omitted, null, and strict object balance updates", () => {
    expect(isUpdate({ windows: [] })).toBe(true);
    expect(isUpdate({ windows: [], balance: null })).toBe(true);
    expect(isUpdate({ windows: [], balance: fresh })).toBe(true);
    expect(isUpdate({ windows: [], balance: { ...fresh, status: "stale" } })).toBe(false);
    expect(isUpdate({ balance: null })).toBe(false);
  });

  it("keeps balance optional on full limits and validates it when present", () => {
    expect(isLimits({ checkedAt, windows: [] })).toBe(true);
    expect(isLimits({ checkedAt, windows: [], balance: fresh })).toBe(true);
    expect(isLimits({ checkedAt, windows: [], balance: { ...fresh, totalBalance: null } })).toBe(
      false,
    );
  });
});
