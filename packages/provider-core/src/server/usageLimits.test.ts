import type {
  ServerProviderUsageBalance,
  ServerProviderUsageLimits,
} from "@t3tools/contracts/providerUsageLimits";
import { describe, expect, it } from "vite-plus/test";

import { applyUsageLimitsUpdate, resolveUsageLimitsAfterProbe } from "./usageLimits.ts";

const checkedAt = "2026-09-03T12:00:00.000Z";
const session = {
  id: "five_hour",
  kind: "session",
  label: "Session",
  usedPercent: 40,
  windowDurationMins: 300,
  resetsAt: "2026-09-03T14:00:00.000Z",
} as const;
const weekly = {
  id: "seven_day",
  kind: "weekly",
  label: "Weekly",
  usedPercent: 20,
  windowDurationMins: 10_080,
} as const;
const published: ServerProviderUsageLimits = { checkedAt, windows: [session, weekly] };

function balance(overrides: Partial<ServerProviderUsageBalance> = {}): ServerProviderUsageBalance {
  return {
    source: "deepseekApiKey",
    currency: "CNY",
    status: "fresh",
    totalBalance: "12.3450",
    toppedUpBalance: "10.00",
    grantedBalance: null,
    updatedAt: checkedAt,
    lastAttemptAt: checkedAt,
    ...overrides,
  };
}

const freshBalance = balance();
const staleBalance = balance({ status: "stale", failure: "requestFailed" });
const unavailableBalance = balance({
  status: "unavailable",
  totalBalance: null,
  toppedUpBalance: null,
  updatedAt: null,
  failure: "credentialMissing",
});

describe("applyUsageLimitsUpdate", () => {
  it("returns the published object itself when no window moved", () => {
    const next = applyUsageLimitsUpdate({
      previous: published,
      checkedAt: "2026-09-03T12:00:05.000Z",
      update: {
        windows: [
          { ...weekly },
          { id: "five_hour", kind: "session", label: "Session", usedPercent: 40 },
        ],
      },
    });
    expect(next).toBe(published);
    expect(
      applyUsageLimitsUpdate({
        previous: published,
        checkedAt,
        update: { windows: [{ ...weekly, overageAllowed: true }] },
      })?.windows.find((window) => window.id === weekly.id)?.overageAllowed,
    ).toBe(true);
    const scoped = { checkedAt, windows: [{ ...weekly, modelIds: ["opencode/a"] }] };
    const providerScoped = { checkedAt, windows: [{ ...weekly, providerIds: ["opencode"] }] };
    expect(
      applyUsageLimitsUpdate({
        previous: providerScoped,
        checkedAt,
        update: { windows: [{ ...weekly, providerIds: ["console-custom"] }] },
      })?.windows[0]?.providerIds,
    ).toEqual(["console-custom"]);
    expect(
      applyUsageLimitsUpdate({
        previous: scoped,
        checkedAt,
        update: { windows: [{ ...weekly, modelIds: ["opencode/a"] }] },
      }),
    ).toBe(scoped);
    expect(
      applyUsageLimitsUpdate({
        previous: scoped,
        checkedAt,
        update: { windows: [{ ...weekly, modelIds: ["opencode/b"] }] },
      })?.windows[0]?.modelIds,
    ).toEqual(["opencode/b"]);

    const withBalance: ServerProviderUsageLimits = { ...published, balance: freshBalance };
    expect(
      applyUsageLimitsUpdate({
        previous: withBalance,
        checkedAt: "2026-09-03T12:00:05.000Z",
        update: {
          windows: [
            { ...weekly },
            { id: "five_hour", kind: "session", label: "Session", usedPercent: 40 },
          ],
          balance: { ...freshBalance },
        },
      }),
    ).toBe(withBalance);
  });

  it("upserts by id and keeps the reset a percent-only update omits", () => {
    const withBalance: ServerProviderUsageLimits = { ...published, balance: freshBalance };
    const next = applyUsageLimitsUpdate({
      previous: withBalance,
      checkedAt: "2026-09-03T12:00:05.000Z",
      update: {
        windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent: 55 }],
      },
    });
    expect(next).not.toBe(withBalance);
    expect(next).toEqual({
      checkedAt: "2026-09-03T12:00:05.000Z",
      windows: [{ ...session, usedPercent: 55 }, weekly],
      balance: freshBalance,
    });
  });

  it("applies balance-only replacement and null clearing while preserving windows", () => {
    const previous: ServerProviderUsageLimits = { ...published, balance: freshBalance };
    expect(
      applyUsageLimitsUpdate({
        previous,
        checkedAt: "2026-09-03T12:00:05.000Z",
        update: { windows: [] },
      }),
    ).toBe(previous);

    const replacement = balance({ totalBalance: "99.99" });
    const replaced = applyUsageLimitsUpdate({
      previous,
      checkedAt: "2026-09-03T12:00:05.000Z",
      update: { windows: [], balance: replacement },
    });
    expect(replaced).not.toBe(previous);
    expect(replaced).toEqual({
      checkedAt: "2026-09-03T12:00:05.000Z",
      windows: published.windows,
      balance: replacement,
    });

    const cleared = applyUsageLimitsUpdate({
      previous: replaced,
      checkedAt: "2026-09-03T12:00:06.000Z",
      update: { windows: [], balance: null },
    });
    expect(cleared).toEqual({
      checkedAt: "2026-09-03T12:00:06.000Z",
      windows: published.windows,
    });
    expect(cleared?.balance).toBeUndefined();
    expect("balance" in (cleared ?? {})).toBe(false);
  });

  it("preserves windows identity and metadata when only balance changes", () => {
    const previous: ServerProviderUsageLimits = {
      ...published,
      resetCredits: { availableCount: 2 },
      externalUsage: { label: "Usage", url: "https://example.com/usage" },
      credentialFingerprint: "workspace:w1",
      needsUsageAccess: true,
      balance: freshBalance,
    };
    const replacement = balance({ totalBalance: "42.00" });
    const replaced = applyUsageLimitsUpdate({
      previous,
      checkedAt: "2026-09-03T12:00:05.000Z",
      update: { windows: [], balance: replacement },
    });
    expect(replaced?.windows).toBe(previous.windows);
    expect(replaced).toMatchObject({
      checkedAt: "2026-09-03T12:00:05.000Z",
      resetCredits: previous.resetCredits,
      externalUsage: previous.externalUsage,
      credentialFingerprint: previous.credentialFingerprint,
      needsUsageAccess: true,
      balance: replacement,
    });

    const cleared = applyUsageLimitsUpdate({
      previous,
      checkedAt: "2026-09-03T12:00:06.000Z",
      update: { windows: [], balance: null },
    });
    expect(cleared?.windows).toBe(previous.windows);
    expect(cleared?.needsUsageAccess).toBe(true);
    expect(cleared?.balance).toBeUndefined();
  });

  it("creates a balance-only snapshot when no previous limits exist", () => {
    expect(
      applyUsageLimitsUpdate({
        previous: undefined,
        checkedAt: "2026-09-03T12:00:05.000Z",
        update: { windows: [], balance: staleBalance },
      }),
    ).toEqual({
      checkedAt: "2026-09-03T12:00:05.000Z",
      windows: [],
      balance: staleBalance,
    });
  });

  it("updates windows and balance together", () => {
    const next = applyUsageLimitsUpdate({
      previous: { ...published, balance: freshBalance },
      checkedAt: "2026-09-03T12:00:05.000Z",
      update: {
        windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent: 55 }],
        balance: staleBalance,
      },
    });
    expect(next).toEqual({
      checkedAt: "2026-09-03T12:00:05.000Z",
      windows: [{ ...session, usedPercent: 55 }, weekly],
      balance: staleBalance,
    });
  });
});

describe("resolveUsageLimitsAfterProbe", () => {
  it("uses read order for windows while taking metadata from the successful probe", () => {
    const live = {
      checkedAt: "2026-09-03T12:00:05.000Z",
      windows: [
        { ...session, usedPercent: 95 },
        { ...weekly, usedPercent: 70 },
      ],
      resetCredits: { availableCount: 2 },
      externalUsage: { label: "Old dashboard", url: "https://example.com/old" },
    };
    const probed = {
      ...published,
      windows: [{ ...session, usedPercent: 0 }],
      resetCredits: { availableCount: 1 },
      externalUsage: { label: "Usage dashboard", url: "https://example.com/usage" },
    };

    expect(resolveUsageLimitsAfterProbe({ published: live, probed })).toEqual({
      ...probed,
      checkedAt: live.checkedAt,
      windows: live.windows,
    });

    const sameTime = { ...probed, checkedAt: live.checkedAt };
    const newer = { ...probed, checkedAt: "2026-09-03T12:00:06.000Z" };
    expect(resolveUsageLimitsAfterProbe({ published: live, probed: sameTime })).toEqual(sameTime);
    expect(resolveUsageLimitsAfterProbe({ published: live, probed: newer })).toEqual(newer);
  });

  it("keeps the last good windows through a failed probe but not an unsupported one", () => {
    const failed = { checkedAt, windows: [], unavailable: { reason: "probeFailed" as const } };
    const unsupported = { checkedAt, windows: [], unavailable: { reason: "unsupported" as const } };
    expect(resolveUsageLimitsAfterProbe({ published, probed: failed })).toBe(published);
    expect(resolveUsageLimitsAfterProbe({ published, probed: unsupported })).toBe(unsupported);
    expect(resolveUsageLimitsAfterProbe({ published: undefined, probed: failed })).toBe(failed);
  });

  it("keeps, replaces, or clears balance on successful probes", () => {
    const live: ServerProviderUsageLimits = { ...published, balance: freshBalance };
    const probe = {
      checkedAt: "2026-09-03T12:00:05.000Z",
      windows: [{ ...session, usedPercent: 15 }],
    };

    const kept = resolveUsageLimitsAfterProbe({ published: live, probed: probe });
    expect(kept).toEqual({ ...probe, balance: freshBalance });
    expect(kept?.balance).toBe(freshBalance);

    const replacement = balance({ totalBalance: "88.88" });
    const replaced = resolveUsageLimitsAfterProbe({
      published: live,
      probed: { ...probe, balance: replacement },
    });
    expect(replaced?.balance).toBe(replacement);

    const cleared = resolveUsageLimitsAfterProbe({
      published: live,
      probed: { ...probe, balance: null },
    });
    expect(cleared).toEqual(probe);
    expect(cleared?.balance).toBeUndefined();
  });

  it("preserves, replaces, or clears balance after replacing an unavailable snapshot", () => {
    const previous: ServerProviderUsageLimits = {
      checkedAt: "2026-09-03T12:00:05.000Z",
      windows: [],
      unavailable: { reason: "unsupported" },
      balance: freshBalance,
    };
    const probe = {
      checkedAt: "2026-09-03T12:00:06.000Z",
      windows: [{ ...session, usedPercent: 15 }],
    };

    const kept = resolveUsageLimitsAfterProbe({ published: previous, probed: probe });
    expect(kept).toEqual({ ...probe, balance: freshBalance });
    expect(kept?.balance).toBe(freshBalance);

    const replacement = balance({ totalBalance: "33.33" });
    expect(
      resolveUsageLimitsAfterProbe({
        published: previous,
        probed: { ...probe, balance: replacement },
      }),
    ).toEqual({ ...probe, balance: replacement });

    const cleared = resolveUsageLimitsAfterProbe({
      published: previous,
      probed: { ...probe, balance: null },
    });
    expect(cleared).toEqual(probe);
    expect(cleared?.balance).toBeUndefined();
  });

  it("keeps the newer tick windows while applying the probe's balance choice", () => {
    const live: ServerProviderUsageLimits = {
      checkedAt: "2026-09-03T12:00:05.000Z",
      windows: [{ ...session, usedPercent: 95 }, weekly],
      balance: freshBalance,
    };
    const olderProbe = {
      checkedAt: "2026-09-03T12:00:01.000Z",
      windows: [{ ...session, usedPercent: 10 }],
    };

    const kept = resolveUsageLimitsAfterProbe({ published: live, probed: olderProbe });
    expect(kept).toEqual({
      ...olderProbe,
      checkedAt: live.checkedAt,
      windows: live.windows,
      balance: freshBalance,
    });

    const replacement = balance({ totalBalance: "77.77" });
    expect(
      resolveUsageLimitsAfterProbe({
        published: live,
        probed: { ...olderProbe, balance: replacement },
      })?.balance,
    ).toBe(replacement);

    const cleared = resolveUsageLimitsAfterProbe({
      published: live,
      probed: { ...olderProbe, balance: null },
    });
    expect(cleared?.balance).toBeUndefined();
    expect(cleared?.windows).toBe(live.windows);
  });

  it("updates tracked probes with balance while merging tick windows", () => {
    const base: ServerProviderUsageLimits = {
      checkedAt: "2026-09-03T12:00:00.000Z",
      windows: [
        { ...session, usedPercent: 10 },
        { ...weekly, usedPercent: 15 },
      ],
      balance: freshBalance,
    };
    const tick = applyUsageLimitsUpdate({
      previous: base,
      checkedAt: "2026-09-03T12:00:05.000Z",
      update: { windows: [{ ...weekly, usedPercent: 30 }] },
    });
    expect(tick?.balance).toBe(freshBalance);
    const probeWindows = [
      { ...session, usedPercent: 20 },
      { ...weekly, usedPercent: 25 },
    ];
    const replacement = balance({ totalBalance: "66.66" });
    const merged = resolveUsageLimitsAfterProbe({
      published: tick,
      probed: {
        checkedAt: "2026-09-03T12:00:01.000Z",
        windows: probeWindows,
        balance: replacement,
      },
    });
    expect(merged).toEqual({
      checkedAt: "2026-09-03T12:00:05.000Z",
      windows: [
        { ...session, usedPercent: 20 },
        { ...weekly, usedPercent: 30 },
      ],
      balance: replacement,
    });
  });

  it("keeps windows through a failed probe while applying balance changes", () => {
    const live: ServerProviderUsageLimits = { ...published, balance: freshBalance };
    const failed = {
      checkedAt: "2026-09-03T12:00:05.000Z",
      windows: [],
      unavailable: { reason: "probeFailed" as const },
    };
    expect(resolveUsageLimitsAfterProbe({ published: live, probed: failed })).toBe(live);

    const replaced = resolveUsageLimitsAfterProbe({
      published: live,
      probed: { ...failed, balance: unavailableBalance },
    });
    expect(replaced).toEqual({ ...published, balance: unavailableBalance });

    const cleared = resolveUsageLimitsAfterProbe({
      published: live,
      probed: { ...failed, balance: null },
    });
    expect(cleared).toEqual(published);
    expect(cleared?.balance).toBeUndefined();
  });

  it("lets needsUsageAccess and unsupported results override previous balances", () => {
    const live: ServerProviderUsageLimits = { ...published, balance: staleBalance };
    const access = {
      checkedAt: "2026-09-03T12:00:05.000Z",
      windows: [],
      needsUsageAccess: true as const,
      balance: unavailableBalance,
    };
    expect(resolveUsageLimitsAfterProbe({ published: live, probed: access })).toBe(access);

    const accessWithoutBalance = {
      checkedAt: "2026-09-03T12:00:05.000Z",
      windows: [],
      needsUsageAccess: true as const,
    };
    const withoutBalance = resolveUsageLimitsAfterProbe({
      published: live,
      probed: accessWithoutBalance,
    });
    expect(withoutBalance).toBe(accessWithoutBalance);
    expect(withoutBalance?.balance).toBeUndefined();

    const unsupported = {
      checkedAt: "2026-09-03T12:00:05.000Z",
      windows: [],
      unavailable: { reason: "unsupported" as const },
    };
    expect(resolveUsageLimitsAfterProbe({ published: live, probed: unsupported })).toBe(
      unsupported,
    );
  });
});
