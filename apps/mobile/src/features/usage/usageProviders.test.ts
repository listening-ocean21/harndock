import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ServerProviderUsageBalance,
  ServerProviderUsageBalanceFailure,
  ServerProviderUsageLimits,
} from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import { limitsNotice, usageBalancePresentation } from "@t3tools/shared/usageLimitsCopy";
import { mSource } from "gt-react-native";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeAppearance: "light" }),
}));

import { buildSubscriptionUsageSnapshot } from "../../widgets/subscriptionUsageSnapshot";
import { providerColors } from "./providerColors";
import {
  DSH_BALANCE_GATEWAY_NOTE,
  PROVIDER_LABEL,
  PROVIDER_ORDER,
  usageLimitsProviderKind,
  usageProviderKind,
} from "./usageProviders";

const checkedAt = "2026-12-20T10:00:00.000Z";
const updatedAt = "2026-12-20T09:00:00.000Z";

function limitsWithBalance(balance: ServerProviderUsageBalance): ServerProviderUsageLimits {
  return { checkedAt, windows: [], balance };
}

function freshBalance(): ServerProviderUsageBalance {
  return {
    source: "deepseekApiKey",
    currency: "CNY",
    status: "fresh",
    totalBalance: "12.34",
    toppedUpBalance: "10.00",
    grantedBalance: "2.34",
    updatedAt,
    lastAttemptAt: checkedAt,
  };
}

function dshProvider(balance: ServerProviderUsageBalance): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("dsh"),
    driver: ProviderDriverKind.make("acpRegistry"),
    displayName: "DSH",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "unauthenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: limitsWithBalance(balance),
  };
}

describe("usage providers", () => {
  it("includes DSH in provider order, labels, and colors", () => {
    expect(PROVIDER_ORDER).toContain("dsh");
    expect(usageProviderKind("dsh")).toBe("dsh");
    expect(PROVIDER_LABEL.dsh).toBe("DSH");
    expect(providerColors("light").dsh).toBe("#4d6bfe");
    expect(providerColors("dark").dsh).toBe("#4d6bfe");
  });

  it("maps ACP Registry limits to DSH only when a balance is present", () => {
    expect(usageLimitsProviderKind("acpRegistry", true)).toBe("dsh");
    expect(usageLimitsProviderKind("acpRegistry", false)).toBeNull();
    expect(usageLimitsProviderKind("codex", true)).toBe("codex");
  });
});

describe("usage balance presentation", () => {
  it("formats a fresh official balance with details and no warning", () => {
    expect(
      usageBalancePresentation(
        limitsWithBalance({
          source: "deepseekApiKey",
          currency: "CNY",
          status: "fresh",
          totalBalance: "1234.567",
          toppedUpBalance: "1000",
          grantedBalance: "234.567",
          updatedAt,
          lastAttemptAt: checkedAt,
        }),
        mSource,
      ),
    ).toEqual({
      status: "fresh",
      total: "¥1,234.56",
      toppedUp: "¥1,000.00",
      granted: "¥234.56",
      updatedAt,
      notice: null,
    });
  });

  it("keeps the last successful balance and update time when stale", () => {
    const presentation = usageBalancePresentation(
      limitsWithBalance({
        source: "deepseekApiKey",
        currency: "CNY",
        status: "stale",
        totalBalance: "12.34",
        toppedUpBalance: "10.00",
        grantedBalance: null,
        updatedAt,
        lastAttemptAt: checkedAt,
        failure: "requestFailed",
      }),
      mSource,
    );
    expect(presentation?.status).toBe("stale");
    expect(presentation?.total).toBe("¥12.34");
    expect(presentation?.toppedUp).toBe("¥10.00");
    expect(presentation?.granted).toBeNull();
    expect(presentation?.updatedAt).toBe(updatedAt);
    expect(presentation?.notice?.toLowerCase()).toContain("last successful");
  });

  it("never renders an unavailable balance as zero", () => {
    const presentation = usageBalancePresentation(
      limitsWithBalance({
        source: "deepseekApiKey",
        currency: "CNY",
        status: "unavailable",
        totalBalance: null,
        toppedUpBalance: null,
        grantedBalance: null,
        updatedAt: null,
        lastAttemptAt: checkedAt,
        failure: "credentialMissing",
      }),
      mSource,
    );
    expect(presentation?.status).toBe("unavailable");
    expect(presentation?.total).toBeNull();
    expect(presentation?.toppedUp).toBeNull();
    expect(presentation?.granted).toBeNull();
    expect(presentation?.updatedAt).toBeNull();
    expect(presentation?.notice).toBeTruthy();
  });

  it("explains every balance failure instead of reporting no limits", () => {
    const failures: readonly ServerProviderUsageBalanceFailure[] = [
      "usageAccessRequired",
      "credentialMissing",
      "credentialInvalid",
      "requestFailed",
      "invalidResponse",
    ];
    for (const failure of failures) {
      const notice = usageBalancePresentation(
        limitsWithBalance({
          source: "deepseekApiKey",
          currency: "CNY",
          status: "unavailable",
          totalBalance: null,
          toppedUpBalance: null,
          grantedBalance: null,
          updatedAt: null,
          lastAttemptAt: checkedAt,
          failure,
        }),
        mSource,
      )?.notice;
      expect(notice, failure).toBeTruthy();
      expect(notice, failure).not.toBe("No limits reported.");
    }
  });

  it("keeps the legacy empty-limits notice when an old snapshot has no balance", () => {
    const legacy: ServerProviderUsageLimits = { checkedAt, windows: [] };
    expect(usageBalancePresentation(legacy, mSource)).toBeNull();
    expect(limitsNotice(legacy, mSource)).toBe("No limits reported.");
  });

  it("always explains that third-party DSH gateways expose no balance API", () => {
    expect(mSource(DSH_BALANCE_GATEWAY_NOTE)).toBe(
      "Third-party gateways used through DSH do not expose a balance API yet. Their token usage is still counted in Usage.",
    );
  });

  it("keeps DSH balances out of the subscription widget", () => {
    const snapshot = buildSubscriptionUsageSnapshot(
      new Map([
        [
          EnvironmentId.make("env"),
          {
            entry: { target: { label: "Local" } },
            serverConfig: { providers: [dshProvider(freshBalance())] },
          },
        ],
      ]),
      "t3code://usage",
    );
    expect(snapshot.providers).toEqual([]);
    expect(JSON.stringify(snapshot)).not.toContain("DSH");
    expect(JSON.stringify(snapshot)).not.toContain("¥");
  });
});
