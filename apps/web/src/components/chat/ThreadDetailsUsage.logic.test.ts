import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ServerProviderUsageLimits,
  UsageLimitSourceSnapshot,
} from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { describe, expect, it } from "vite-plus/test";

import { poolSources, resolveThreadDetailsLimits } from "./ThreadDetailsUsage.logic";

const now = Date.parse("2026-10-30T12:00:00.000Z");
const checkedAt = "2026-10-30T11:59:00.000Z";
const claude = ProviderDriverKind.make("claudeAgent");
const codex = ProviderDriverKind.make("codex");
const dsh = ProviderDriverKind.make("acpRegistry");
const instanceId = ProviderInstanceId.make("claudeAgent");
const dshInstanceId = ProviderInstanceId.make("dsh");

function limitsAt(usedPercent: number): ServerProviderUsageLimits {
  return {
    checkedAt,
    windows: [
      {
        id: "five_hour",
        kind: "session",
        label: "Session",
        usedPercent,
        windowDurationMins: 300,
        resetsAt: "2026-10-30T13:17:00.000Z",
      },
    ],
  };
}

const unsupported: ServerProviderUsageLimits = {
  checkedAt,
  windows: [],
  unavailable: { reason: "unsupported" },
};

function instance(
  providerInstanceId: ProviderInstanceId,
  driver: ProviderDriverKind,
  usageLimits: ServerProviderUsageLimits,
): ServerProvider {
  return {
    instanceId: providerInstanceId,
    driver,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: {
      status: "authenticated",
      type: "customEndpoint",
      label: "Custom API endpoint",
      endpoint: "http://127.0.0.1:8317",
    },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits,
  };
}

function claudeInstance(usageLimits: ServerProviderUsageLimits): ServerProvider {
  return instance(instanceId, claude, usageLimits);
}

interface HubAccountInput {
  readonly id: string;
  readonly driver?: ProviderDriverKind;
  readonly models?: readonly string[];
  readonly limits: ServerProviderUsageLimits;
}

function hub(
  label: string,
  accounts: readonly HubAccountInput[],
  origin = "http://127.0.0.1:8317",
): UsageLimitSourceSnapshot {
  return {
    id: UsageLimitSourceId.make(label),
    kind: "cliproxy",
    label,
    origin,
    checkedAt,
    accounts: accounts.map((account) => ({
      id: account.id,
      driver: account.driver ?? claude,
      ...(account.models ? { models: account.models } : {}),
      usageLimits: account.limits,
    })),
  };
}

function shown(
  own: ServerProviderUsageLimits,
  sources: readonly UsageLimitSourceSnapshot[],
  model: string | null,
) {
  const resolved = resolveThreadDetailsLimits(
    instanceId,
    model,
    [claudeInstance(own)],
    sources,
    now,
  );
  if (resolved?.kind !== "pool") return resolved;
  return {
    kind: resolved.kind,
    rows: resolved.windows.map((window) => ({
      label: window.label,
      left: window.remainingPercent,
      accounts: window.members.length,
      from: poolSources(window),
    })),
  };
}

describe("resolveThreadDetailsLimits", () => {
  it("pools only the accounts the hub routes the model to, even of another driver", () => {
    const sources = [
      hub("Hub", [
        { id: "a.json", models: ["claude-opus-5-5"], limits: limitsAt(10) },
        { id: "c.json", driver: codex, models: ["gpt-5.6-sol"], limits: limitsAt(30) },
      ]),
    ];
    expect(shown(unsupported, sources, "gpt-5.6-sol[1m]")).toEqual({
      kind: "pool",
      rows: [{ label: "Session", left: 70, accounts: 1, from: { hubs: ["Hub"], signedIn: false } }],
    });
  });

  it("keeps a DSH balance snapshot instead of replacing it with a routed hub pool", () => {
    const limitations: ServerProviderUsageLimits = {
      checkedAt,
      windows: [],
      balance: {
        source: "deepseekApiKey",
        currency: "CNY",
        status: "stale",
        totalBalance: "12.34",
        toppedUpBalance: "10.00",
        grantedBalance: "2.34",
        updatedAt: "2026-10-30T11:00:00.000Z",
        lastAttemptAt: checkedAt,
        failure: "requestFailed",
      },
    };
    const sources = [hub("Hub", [{ id: "a.json", driver: dsh, limits: limitsAt(10) }])];

    expect(
      resolveThreadDetailsLimits(
        dshInstanceId,
        "deepseek-chat",
        [instance(dshInstanceId, dsh, limitations)],
        sources,
        now,
      ),
    ).toEqual({ kind: "instance", limits: limitations });
  });

  it("keeps a DSH usage-access snapshot instead of replacing it with a routed hub pool", () => {
    const limitations: ServerProviderUsageLimits = {
      checkedAt,
      windows: [],
      needsUsageAccess: true,
      balance: {
        source: "deepseekApiKey",
        currency: "CNY",
        status: "unavailable",
        totalBalance: null,
        toppedUpBalance: null,
        grantedBalance: null,
        updatedAt: null,
        lastAttemptAt: checkedAt,
        failure: "usageAccessRequired",
      },
    };
    const sources = [hub("Hub", [{ id: "a.json", driver: dsh, limits: limitsAt(10) }])];

    expect(
      resolveThreadDetailsLimits(
        dshInstanceId,
        "deepseek-chat",
        [instance(dshInstanceId, dsh, limitations)],
        sources,
        now,
      ),
    ).toEqual({ kind: "instance", limits: limitations });
  });

  it("keeps the legacy no-limits notice for an older snapshot without balance", () => {
    const limitations: ServerProviderUsageLimits = { checkedAt, windows: [] };

    expect(
      resolveThreadDetailsLimits(
        dshInstanceId,
        "deepseek-chat",
        [instance(dshInstanceId, dsh, limitations)],
        [],
        now,
      ),
    ).toEqual({ kind: "instance", limits: limitations });
    expect(limitsNotice(limitations)).toBe("No limits reported.");
  });
});
