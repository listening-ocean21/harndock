import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";

import { buildSidebarQuotaItems } from "./sidebarQuotaSummary";

function makeProvider(
  overrides: Partial<ServerProvider> & {
    readonly driver: ProviderDriverKind;
    readonly instanceId: ProviderInstanceId;
  },
): ServerProvider {
  return {
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-25T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

describe("buildSidebarQuotaItems", () => {
  const envId = EnvironmentId.make("env-local");
  const now = Date.parse("2026-12-25T02:00:00.000Z");

  it("extracts both 5h session and 7d weekly windows alongside balance-only DSH", () => {
    const presentations = new Map([
      [
        envId,
        {
          entry: { target: { label: "Local" } },
          serverConfig: {
            providers: [
              makeProvider({
                driver: ProviderDriverKind.make("claudeAgent"),
                instanceId: ProviderInstanceId.make("claudeAgent"),
                displayName: "Claude Code",
                usageLimits: {
                  checkedAt: "2026-12-25T02:00:00.000Z",
                  windows: [
                    {
                      id: "five_hour",
                      kind: "session",
                      label: "5-hour",
                      usedPercent: 22,
                      resetsAt: "2026-12-25T04:14:00.000Z",
                    },
                    {
                      id: "seven_day",
                      kind: "weekly",
                      label: "Weekly",
                      usedPercent: 38,
                      resetsAt: "2026-12-28T00:00:00.000Z",
                    },
                  ],
                },
              }),
              makeProvider({
                driver: ProviderDriverKind.make("acpRegistry"),
                instanceId: ProviderInstanceId.make("deepseek-harness"),
                displayName: "DeepSeek Harness",
                usageLimits: {
                  checkedAt: "2026-12-25T02:00:00.000Z",
                  windows: [],
                  balance: {
                    source: "deepseekApiKey",
                    status: "fresh",
                    currency: "CNY",
                    totalBalance: "48.20",
                    toppedUpBalance: "48.20",
                    grantedBalance: "0.00",
                    updatedAt: "2026-12-25T02:00:00.000Z",
                    lastAttemptAt: "2026-12-25T02:00:00.000Z",
                  },
                },
              }),
            ],
          },
        },
      ],
    ]);

    const items = buildSidebarQuotaItems(presentations, now, false);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      driver: "claudeAgent",
      shortLabel: "Claude",
      ringPercent: 78,
      primary: { remainingPercent: 78, displayedPercent: 78 },
      weekly: { remainingPercent: 62, displayedPercent: 62 },
    });
    expect(items[1]).toMatchObject({
      driver: "acpRegistry",
      acpRegistryAgentId: "deepseek-harness",
      shortLabel: "DSH",
      ringPercent: 100,
      primary: null,
      weekly: null,
      balance: { formattedTotal: "¥48.20", status: "ok" },
    });

    const usedItems = buildSidebarQuotaItems(presentations, now, true);
    expect(usedItems[0]).toMatchObject({
      ringPercent: 22,
      primary: { remainingPercent: 78, displayedPercent: 22 },
      weekly: { remainingPercent: 62, displayedPercent: 38 },
    });
  });

  it("renders separate quota items for multiple accounts of the same driver (e.g. two Antigravity accounts)", () => {
    const presentations = new Map([
      [
        envId,
        {
          entry: { target: { label: "Local" } },
          serverConfig: {
            providers: [
              makeProvider({
                driver: ProviderDriverKind.make("antigravity"),
                instanceId: ProviderInstanceId.make("antigravity"),
                displayName: "Antigravity Personal",
                auth: { status: "authenticated", email: "personal@example.com" },
                usageLimits: {
                  checkedAt: "2026-12-25T02:00:00.000Z",
                  windows: [
                    {
                      id: "gemini-session",
                      kind: "session",
                      label: "Session",
                      usedPercent: 30,
                      resetsAt: "2026-12-25T05:00:00.000Z",
                    },
                    {
                      id: "gemini-weekly",
                      kind: "weekly",
                      label: "Weekly",
                      usedPercent: 45,
                      resetsAt: "2026-12-28T00:00:00.000Z",
                    },
                  ],
                },
              }),
              makeProvider({
                driver: ProviderDriverKind.make("antigravity"),
                instanceId: ProviderInstanceId.make("antigravity-work"),
                displayName: "Antigravity Work",
                accentColor: "#22c55e",
                auth: { status: "authenticated", email: "work@example.com" },
                usageLimits: {
                  checkedAt: "2026-12-25T02:00:00.000Z",
                  windows: [
                    {
                      id: "gemini-session",
                      kind: "session",
                      label: "Session",
                      usedPercent: 10,
                      resetsAt: "2026-12-25T06:00:00.000Z",
                    },
                    {
                      id: "gemini-weekly",
                      kind: "weekly",
                      label: "Weekly",
                      usedPercent: 15,
                      resetsAt: "2026-12-29T00:00:00.000Z",
                    },
                  ],
                },
              }),
            ],
          },
        },
      ],
    ]);

    const items = buildSidebarQuotaItems(presentations, now, false);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      driver: "antigravity",
      shortLabel: "Personal",
      displayName: "Antigravity Personal",
      showBadge: true,
      ringPercent: 70,
      primary: { remainingPercent: 70, displayedPercent: 70 },
      weekly: { remainingPercent: 55, displayedPercent: 55 },
    });
    expect(items[1]).toMatchObject({
      driver: "antigravity",
      shortLabel: "Work",
      displayName: "Antigravity Work",
      accentColor: "#22c55e",
      showBadge: true,
      ringPercent: 90,
      primary: { remainingPercent: 90, displayedPercent: 90 },
      weekly: { remainingPercent: 85, displayedPercent: 85 },
    });
    expect(items[0]!.id).not.toBe(items[1]!.id);
  });

  it("returns empty array when no provider has displayable limits", () => {
    const presentations = new Map([
      [
        envId,
        {
          entry: { target: { label: "Local" } },
          serverConfig: { providers: [] },
        },
      ],
    ]);
    expect(buildSidebarQuotaItems(presentations, now, false)).toEqual([]);
  });
});
