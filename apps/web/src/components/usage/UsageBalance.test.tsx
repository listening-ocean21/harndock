import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ServerProviderUsageLimits,
  UsageLimitsReport,
} from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { UsageProviderKind } from "@t3tools/contracts/usage";
import {
  collectLimitAccounts,
  collectLimitPools,
  formatUsageBalance,
  hasDisplayableUsageLimits,
  type LimitPresentations,
} from "@t3tools/shared/usageLimits";
import { limitsNotice, usageBalancePresentation } from "@t3tools/shared/usageLimitsCopy";
import { decodeHTML } from "entities";
import { mSource } from "gt-react";
import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  atomValue: null as unknown,
  settings: {
    timestampFormat: "24-hour" as "locale" | "12-hour" | "24-hour",
    usageLimitsShowUsed: false,
  },
}));

vi.mock("@effect/atom-react", async (original) => ({
  ...(await original()),
  useAtomValue: (() => mocks.atomValue) as never,
}));

vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useClientSettings: ((selector?: (settings: typeof mocks.settings) => unknown) =>
    selector ? selector(mocks.settings) : mocks.settings) as never,
  usePrimarySettings: ((selector?: (settings: typeof mocks.settings) => unknown) =>
    selector ? selector(mocks.settings) : mocks.settings) as never,
}));

vi.mock(import("@tanstack/react-router"), async (original) => {
  const actual = await original();
  const { createElement } = await import("react");
  return {
    ...actual,
    Link: (({
      to,
      children,
      ...props
    }: {
      readonly to: string;
      readonly children?: ReactNode;
    } & Record<string, unknown>) => createElement("a", { href: to, ...props }, children)) as never,
  };
});

vi.mock(import("../ui/tooltip"), async (original) => {
  const actual = await original();
  const { cloneElement, createElement, isValidElement } = await import("react");
  return {
    ...actual,
    Tooltip: (({ children }: { readonly children?: ReactNode }) =>
      createElement("div", { "data-test-tooltip": "true" }, children)) as never,
    TooltipTrigger: (({
      render,
      children,
      ...props
    }: {
      readonly render?: ReactNode;
      readonly children?: ReactNode;
    } & Record<string, unknown>) =>
      isValidElement(render)
        ? cloneElement(render as ReactElement<Record<string, unknown>>, props, children)
        : createElement("div", props, children)) as never,
    TooltipPopup: (({ children }: { readonly children?: ReactNode }) =>
      createElement("div", { "data-test-tooltip-content": "true" }, children)) as never,
  };
});

vi.mock(import("../settings/AcpRegistryIcon"), async (original) => {
  const actual = await original();
  const { createElement } = await import("react");
  return {
    ...actual,
    AcpRegistryAgentIcon: (() => createElement("span", { "data-test-acp-icon": "true" })) as never,
  };
});

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (() => true) as never,
}));

import { formatDateTimeTimestamp } from "../../timestampFormat";
import { usageLimitsBannerItem } from "../chat/ComposerUsageLimits";
import { ThreadDetailsUsage } from "../chat/ThreadDetailsUsage";
import { barColor, UsageLimitsSection } from "./UsageLimits";
import { UsageLimitsPooled } from "./UsageLimitsPooled";
import { DSH_BALANCE_GATEWAY_NOTE, UsageBalance } from "./UsageBalance";
import { PROVIDER_ORDER, PROVIDER_PRESENTATION } from "./usageProviders";

const checkedAt = "2026-10-30T12:00:00.000Z";
const updatedAt = "2026-10-30T11:00:00.000Z";
const now = Date.parse("2026-10-30T12:05:00.000Z");
const environmentId = EnvironmentId.make("primary");
const dshDriver = ProviderDriverKind.make("acpRegistry");
const codexDriver = ProviderDriverKind.make("codex");
const claudeDriver = ProviderDriverKind.make("claudeAgent");
const dshInstanceId = ProviderInstanceId.make("dsh");

function freshLimits(
  overrides: Partial<ServerProviderUsageLimits> = {},
): ServerProviderUsageLimits {
  return {
    checkedAt,
    windows: [],
    balance: {
      source: "deepseekApiKey",
      currency: "CNY",
      status: "fresh",
      totalBalance: "12345.678",
      toppedUpBalance: "10000.00",
      grantedBalance: "2345.678",
      updatedAt,
      lastAttemptAt: checkedAt,
    },
    ...overrides,
  };
}

function staleLimits(): ServerProviderUsageLimits {
  return {
    checkedAt,
    windows: [],
    balance: {
      source: "deepseekApiKey",
      currency: "CNY",
      status: "stale",
      totalBalance: "12345.678",
      toppedUpBalance: "10000.00",
      grantedBalance: "2345.678",
      updatedAt,
      lastAttemptAt: checkedAt,
      failure: "requestFailed",
    },
  };
}

function unavailableLimits(
  failure:
    | "usageAccessRequired"
    | "credentialMissing"
    | "credentialInvalid"
    | "requestFailed"
    | "invalidResponse" = "credentialMissing",
): ServerProviderUsageLimits {
  return {
    checkedAt,
    windows: [],
    balance: {
      source: "deepseekApiKey",
      currency: "CNY",
      status: "unavailable",
      totalBalance: null,
      toppedUpBalance: null,
      grantedBalance: null,
      updatedAt: null,
      lastAttemptAt: checkedAt,
      failure,
    },
  };
}

function provider(
  instanceId: ProviderInstanceId,
  driver: ProviderDriverKind,
  usageLimits: ServerProviderUsageLimits,
  displayName?: string,
): ServerProvider {
  return {
    instanceId,
    driver,
    ...(displayName ? { displayName } : {}),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated", type: "customEndpoint", label: "DeepSeek API" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits,
  };
}

function presentationsFor(
  providers: readonly ServerProvider[],
  label = "Primary",
): LimitPresentations {
  return new Map([
    [
      environmentId,
      {
        entry: { target: { label } },
        serverConfig: { providers, usageLimitSources: [] },
      },
    ],
  ]);
}

function renderBalance(
  limits: ServerProviderUsageLimits,
  props: { compact?: boolean; showGatewayNote?: boolean } = {},
) {
  return decodeHTML(renderToStaticMarkup(<UsageBalance limits={limits} {...props} />));
}

function limitsReport(limits: ServerProviderUsageLimits): UsageLimitsReport {
  return {
    createdAt: checkedAt,
    accounts: [
      {
        id: "dsh",
        driver: dshDriver,
        label: "DSH [dsh]",
        instanceId: dshInstanceId,
        displayName: "DSH",
        limits,
      },
    ],
    notices: [],
  };
}

function renderBanner(limits: ServerProviderUsageLimits) {
  const item = usageLimitsBannerItem(
    "usage-limits:dsh",
    limitsReport(limits),
    environmentId,
    () => {},
  );
  return decodeHTML(
    renderToStaticMarkup(
      <>
        {item.title}
        {item.description}
        {item.children}
      </>,
    ),
  );
}

function renderThreadDetails(limits: ServerProviderUsageLimits) {
  mocks.atomValue = [provider(dshInstanceId, dshDriver, limits, "DSH")];
  return decodeHTML(
    renderToStaticMarkup(
      <ThreadDetailsUsage
        environmentId={environmentId}
        providerInstanceId={dshInstanceId}
        model="deepseek-chat"
        sources={[]}
        cwd={null}
      />,
    ),
  );
}

describe("DSH usage presentation", () => {
  it("registers DSH label, color, order, and driver mapping", () => {
    expect(PROVIDER_PRESENTATION.dsh).toMatchObject({
      label: "DSH",
      color: "#4d6bfe",
      driverKind: dshDriver,
    });
    expect(PROVIDER_ORDER).toContain("dsh");
    expect(barColor(dshDriver)).toBe("#4d6bfe");
  });
});

describe("UsageBalance", () => {
  it("renders exact fresh balance amounts, breakdown, and the gateway note without progress UI", () => {
    const limits = freshLimits();
    const html = renderBalance(limits);

    expect(html).toContain("Official DeepSeek API balance");
    expect(html).toContain("¥12,345.67");
    expect(html).toContain("Topped-up balance");
    expect(html).toContain("¥10,000.00");
    expect(html).toContain("Granted balance");
    expect(html).toContain("¥2,345.67");
    expect(html).toContain(mSource(DSH_BALANCE_GATEWAY_NOTE));
    expect(html).not.toContain("text-warning-foreground");
    expect(html).not.toContain("%");
    expect(html).not.toContain('role="progressbar"');
    expect(html).not.toContain("bg-muted");
    expect(usageBalancePresentation(limits)).toMatchObject({
      status: "fresh",
      total: "¥12,345.67",
      toppedUp: "¥10,000.00",
      granted: "¥2,345.67",
      updatedAt,
      notice: null,
    });
  });

  it("keeps stale amounts and breakdown, and shows the last successful update and notice", () => {
    const limits = staleLimits();
    const html = renderBalance(limits);
    const presentation = usageBalancePresentation(limits);

    expect(html).toContain("¥12,345.67");
    expect(html).toContain("¥10,000.00");
    expect(html).toContain("¥2,345.67");
    expect(html).toContain("Last successful update");
    expect(html).toContain(formatDateTimeTimestamp(updatedAt, mocks.settings.timestampFormat));
    expect(html).toContain(presentation?.notice ?? "");
    expect(html).toContain("text-warning-foreground");
    expect(html).not.toContain("¥0.00");
  });

  it("shows Unavailable and the failure notice without rendering amounts", () => {
    for (const failure of [
      "usageAccessRequired",
      "credentialMissing",
      "credentialInvalid",
      "requestFailed",
      "invalidResponse",
    ] as const) {
      const limits = unavailableLimits(failure);
      const html = renderBalance(limits);

      expect(html).toContain("Unavailable");
      expect(html).toContain(limitsNotice(limits) ?? "");
      expect(html).not.toContain("¥");
      expect(html).not.toContain("0.00");
      expect(html).not.toContain("Topped-up balance");
      expect(html).not.toContain("Granted balance");
    }
  });

  it("never leaks balances from a contradictory unavailable snapshot", () => {
    const limits = {
      ...unavailableLimits("requestFailed"),
      balance: {
        ...unavailableLimits("requestFailed").balance,
        totalBalance: "999.99",
        toppedUpBalance: "999.99",
        grantedBalance: "999.99",
      },
    } as unknown as ServerProviderUsageLimits;
    const html = renderBalance(limits);

    expect(html).toContain("Unavailable");
    expect(html).not.toContain("¥");
    expect(html).not.toContain("999.99");
  });

  it("hides old amounts behind a usage access prompt", () => {
    const limits = { ...staleLimits(), needsUsageAccess: true as const };
    const html = renderBalance(limits);

    expect(html).toContain("Allow usage access to show this agent's limits.");
    expect(html).not.toContain("¥12,345.67");
    expect(html).not.toContain("Topped-up balance");
    expect(html).not.toContain("Granted balance");
  });

  it("renders nothing for snapshots without a balance and keeps the legacy notice", () => {
    const limits: ServerProviderUsageLimits = { checkedAt, windows: [] };
    expect(renderBalance(limits)).toBe("");
    expect(limitsNotice(limits)).toBe("No limits reported.");
    expect(usageBalancePresentation(limits)).toBeNull();
  });

  it("formats exact shared amounts without binary floating point drift", () => {
    expect(formatUsageBalance("12345.678", "CNY")).toBe("¥12,345.67");
    expect(formatUsageBalance("-1.005", "CNY")).toBe("-¥1.01");
    expect(formatUsageBalance("0.004", "CNY")).toBe("<¥0.01");
    expect(formatUsageBalance("-0", "CNY")).toBe("¥0.00");
    expect(formatUsageBalance("not-an-amount", "CNY")).toBeNull();
    expect(formatUsageBalance("1.00", "USD")).toBeNull();
  });
});

describe("DSH composer balance banner", () => {
  it("renders the fresh balance instead of percentage rows and labels the account DSH", () => {
    const html = renderBanner(freshLimits());

    expect(html).toContain("Usage limits");
    expect(html).toContain("DSH");
    expect(html).toContain("Official DeepSeek API balance");
    expect(html).toContain("¥12,345.67");
    expect(html).toContain("Topped-up balance");
    expect(html).toContain("¥10,000.00");
    expect(html).toContain("Granted balance");
    expect(html).toContain("¥2,345.67");
    expect(html).toContain(mSource(DSH_BALANCE_GATEWAY_NOTE));
    expect(html).not.toContain("% left");
    expect(html).not.toContain("% used");
    expect(html).not.toContain('role="progressbar"');
    expect(html).not.toContain("¥0.00");
  });

  it("keeps stale amounts and shows the last successful update and failure notice", () => {
    const limits = staleLimits();
    const html = renderBanner(limits);

    expect(html).toContain("¥12,345.67");
    expect(html).toContain("Last successful update");
    expect(html).toContain(formatDateTimeTimestamp(updatedAt, mocks.settings.timestampFormat));
    expect(html).toContain(usageBalancePresentation(limits)?.notice ?? "");
    expect(html).not.toContain('role="progressbar"');
  });

  it("shows unavailable without amounts or percentage rows", () => {
    const html = renderBanner(unavailableLimits("requestFailed"));

    expect(html).toContain("Unavailable");
    expect(html).toContain("Could not retrieve the DeepSeek balance. Try again later.");
    expect(html).toContain(mSource(DSH_BALANCE_GATEWAY_NOTE));
    expect(html).not.toContain("¥");
    expect(html).not.toContain("% left");
    expect(html).not.toContain("% used");
  });

  it("keeps the legacy No limits reported notice without a balance", () => {
    const html = renderBanner({ checkedAt, windows: [] });

    expect(html).toContain("No limits reported.");
    expect(html).not.toContain("Official DeepSeek API balance");
  });
});

describe("DSH thread details balance row", () => {
  it("renders a text-only balance row linked to Usage", () => {
    const html = renderThreadDetails(freshLimits());

    expect(html).toContain("DSH balance");
    expect(html).toContain("¥12,345.67");
    expect(html).toContain("Official DeepSeek API balance");
    expect(html).toContain("¥10,000.00");
    expect(html).toContain("¥2,345.67");
    expect(html).toContain('href="/usage"');
    expect(html).toContain(mSource(DSH_BALANCE_GATEWAY_NOTE));
    expect(html).not.toContain("% left");
    expect(html).not.toContain("% used");
    expect(html).not.toContain("h-[3px]");
    expect(html).not.toContain("¥0.00");
  });

  it("keeps stale amounts and exposes the update time and notice in the row details", () => {
    const limits = staleLimits();
    const html = renderThreadDetails(limits);

    expect(html).toContain("¥12,345.67");
    expect(html).toContain("Last successful update");
    expect(html).toContain(formatDateTimeTimestamp(updatedAt, mocks.settings.timestampFormat));
    expect(html).toContain(usageBalancePresentation(limits)?.notice ?? "");
    expect(html).not.toContain("h-[3px]");
  });

  it("shows Unavailable without amounts and keeps the Usage link", () => {
    const html = renderThreadDetails(unavailableLimits("invalidResponse"));

    expect(html).toContain("Unavailable");
    expect(html).toContain("The DeepSeek balance response was invalid. Try again later.");
    expect(html).toContain('href="/usage"');
    expect(html).not.toContain("¥");
    expect(html).not.toContain("h-[3px]");
  });

  it("preserves the usage access setup entry instead of showing old balances", () => {
    const limits = {
      ...staleLimits(),
      needsUsageAccess: true as const,
    };
    const html = renderThreadDetails(limits);

    expect(html).toContain("Set up");
    expect(html).not.toContain("¥12,345.67");
    expect(html).not.toContain("Official DeepSeek API balance");
    expect(html).not.toContain("h-[3px]");
  });

  it("keeps the legacy No limits reported row for snapshots without balance", () => {
    const html = renderThreadDetails({ checkedAt, windows: [] });

    expect(html).toContain("No limits reported.");
    expect(html).toContain("Unavailable");
    expect(html).toContain('href="/usage"');
    expect(html).not.toContain("DSH balance");
  });
});

describe("DSH pooled limits", () => {
  it("includes balance-only DSH accounts in a zero-window pool without merging them into other providers", () => {
    const dshProvider = provider(dshInstanceId, dshDriver, freshLimits(), "DSH");
    const accounts = collectLimitAccounts(presentationsFor([dshProvider]));
    const pools = collectLimitPools(accounts, now);

    expect(accounts).toHaveLength(1);
    expect(hasDisplayableUsageLimits(dshProvider.usageLimits!)).toBe(true);
    expect(pools).toHaveLength(1);
    expect(pools[0]?.driver).toBe("acpRegistry");
    expect(pools[0]?.windows).toEqual([]);
    expect(pools.some((pool) => pool.driver === "codex" || pool.driver === "claudeAgent")).toBe(
      false,
    );
  });

  it("keeps the empty state and the legacy No limits reported notice without balance", () => {
    const emptyHtml = decodeHTML(
      renderToStaticMarkup(<UsageLimitsPooled presentations={presentationsFor([])} now={now} />),
    );
    expect(emptyHtml).toContain(
      "No provider on the selected environments reports subscription limits.",
    );
    expect(emptyHtml).not.toContain("DSH");

    const legacyHtml = decodeHTML(
      renderToStaticMarkup(
        <UsageLimitsPooled
          presentations={presentationsFor([
            provider(dshInstanceId, dshDriver, { checkedAt, windows: [] }, "DSH"),
          ])}
          now={now}
        />,
      ),
    );
    expect(legacyHtml).toContain("No limits reported.");
    expect(legacyHtml).not.toContain("Official DeepSeek API balance");
    expect(legacyHtml).not.toContain("¥");
  });

  it("renders a DSH heading, exact amounts, breakdown, and gateway note once without progress bars", () => {
    const html = decodeHTML(
      renderToStaticMarkup(
        <UsageLimitsPooled
          presentations={presentationsFor([
            provider(dshInstanceId, dshDriver, freshLimits(), "DSH Work"),
          ])}
          now={now}
        />,
      ),
    );

    expect(html).toContain(">DSH<");
    expect(html).not.toContain("ACP Registry");
    expect(html).toContain("¥12,345.67");
    expect(html).toContain("¥10,000.00");
    expect(html).toContain("¥2,345.67");
    expect(html).toContain(mSource(DSH_BALANCE_GATEWAY_NOTE));
    expect(html).not.toContain("@container/pool");
    expect(html).not.toContain("% left");
    expect(html).not.toContain("% used");
    expect(html).not.toContain("¥0.00");
  });

  it("renders stale and unavailable pool states with notices instead of progress UI", () => {
    const staleHtml = decodeHTML(
      renderToStaticMarkup(
        <UsageLimitsPooled
          presentations={presentationsFor([provider(dshInstanceId, dshDriver, staleLimits())])}
          now={now}
        />,
      ),
    );
    expect(staleHtml).toContain("¥12,345.67");
    expect(staleHtml).toContain("Last successful update");
    expect(staleHtml).toContain(limitsNotice(staleLimits()) ?? "");
    expect(staleHtml).not.toContain("@container/pool");

    const unavailableHtml = decodeHTML(
      renderToStaticMarkup(
        <UsageLimitsPooled
          presentations={presentationsFor([
            provider(dshInstanceId, dshDriver, unavailableLimits("requestFailed")),
          ])}
          now={now}
        />,
      ),
    );
    expect(unavailableHtml).toContain("Unavailable");
    expect(unavailableHtml).toContain("Could not retrieve the DeepSeek balance. Try again later.");
    expect(unavailableHtml).not.toContain("¥");
    expect(unavailableHtml).not.toContain("@container/pool");
  });

  it("renders one gateway note for multiple DSH balance cards", () => {
    const secondId = ProviderInstanceId.make("dsh-work");
    const html = decodeHTML(
      renderToStaticMarkup(
        <UsageLimitsPooled
          presentations={presentationsFor([
            provider(dshInstanceId, dshDriver, freshLimits(), "DSH"),
            provider(secondId, dshDriver, freshLimits(), "DSH Work"),
          ])}
          now={now}
        />,
      ),
    );
    const note = mSource(DSH_BALANCE_GATEWAY_NOTE);
    expect(html.split(note).length - 1).toBe(1);
    expect(html).toContain("DSH Work");
  });

  it("does not add DSH gateway copy to non-DSH providers", () => {
    const codexProvider = provider(
      ProviderInstanceId.make("codex"),
      codexDriver,
      {
        checkedAt,
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "Session",
            usedPercent: 25,
            windowDurationMins: 300,
            resetsAt: "2026-10-30T13:00:00.000Z",
          },
        ],
      },
      "Codex",
    );
    const html = renderToStaticMarkup(
      <UsageLimitsPooled presentations={presentationsFor([codexProvider])} now={now} />,
    );

    expect(html).toContain("Codex");
    expect(html).toContain("Session");
    expect(html).not.toContain("DSH");
    expect(html).not.toContain(mSource(DSH_BALANCE_GATEWAY_NOTE));
  });

  it("keeps DSH out of Codex and Claude subscription pools", () => {
    const codexProvider = provider(
      ProviderInstanceId.make("codex"),
      codexDriver,
      {
        checkedAt,
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "Session",
            usedPercent: 25,
            windowDurationMins: 300,
            resetsAt: "2026-10-30T13:00:00.000Z",
          },
        ],
      },
      "Codex",
    );
    const claudeProvider = provider(
      ProviderInstanceId.make("claude"),
      claudeDriver,
      {
        checkedAt,
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "Session",
            usedPercent: 40,
            windowDurationMins: 300,
            resetsAt: "2026-10-30T13:00:00.000Z",
          },
        ],
      },
      "Claude",
    );
    const dshProvider = provider(dshInstanceId, dshDriver, freshLimits(), "DSH");
    const pools = collectLimitPools(
      collectLimitAccounts(presentationsFor([codexProvider, claudeProvider, dshProvider])),
      now,
    );
    const codexPool = pools.find((pool) => pool.driver === "codex");
    const claudePool = pools.find((pool) => pool.driver === "claudeAgent");
    const dshPool = pools.find((pool) => pool.driver === "acpRegistry");

    expect(codexPool?.accounts.map((account) => account.driver)).toEqual(["codex"]);
    expect(claudePool?.accounts.map((account) => account.driver)).toEqual(["claudeAgent"]);
    expect(dshPool?.accounts.every((account) => account.limits.balance !== undefined)).toBe(true);
    expect(dshPool?.windows).toEqual([]);
  });

  it("filters DSH pools through hiddenProviders", () => {
    const dshProvider = provider(dshInstanceId, dshDriver, freshLimits(), "DSH");
    mocks.atomValue = presentationsFor([dshProvider]);

    const visibleHtml = decodeHTML(
      renderToStaticMarkup(
        <UsageLimitsSection
          selectedEnvironmentIds={null}
          hiddenProviders={new Set<UsageProviderKind>()}
          now={now}
        />,
      ),
    );
    expect(visibleHtml).toContain(">DSH<");
    expect(visibleHtml).toContain("¥12,345.67");

    const hiddenHtml = renderToStaticMarkup(
      <UsageLimitsSection
        selectedEnvironmentIds={null}
        hiddenProviders={new Set<UsageProviderKind>(["dsh"])}
        now={now}
      />,
    );
    expect(hiddenHtml).not.toContain("DSH");
    expect(hiddenHtml).not.toContain("¥12,345.67");
  });
});
