import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ServerProviderUsageBalanceFailure,
  ServerProviderUsageLimits,
  UsageLimitsReport,
} from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { mSource } from "gt-react-native";
import { describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  presentations: new Map() as Map<EnvironmentId, unknown>,
  showUsedAtom: Symbol("showUsed"),
  presentationsAtom: Symbol("presentations"),
}));

vi.mock("react-native", async () => {
  const { createElement } = await import("react");
  const View = ({ children }: { readonly children?: ReactNode }) =>
    createElement("div", null, children);
  const Pressable = ({ children }: { readonly children?: ReactNode }) =>
    createElement("button", { type: "button" }, children);
  const ScrollView = ({ children }: { readonly children?: ReactNode }) =>
    createElement("div", null, children);
  return { Linking: { openURL: vi.fn() }, Pressable, ScrollView, View };
});

vi.mock("react-native-svg", () => ({
  Defs: () => null,
  Path: () => null,
  Pattern: () => null,
  Rect: () => null,
  Svg: ({ children }: { readonly children?: ReactNode }) => createElement("svg", null, children),
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ navigate: vi.fn() }) }));
vi.mock("@effect/atom-react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@effect/atom-react")>();
  return {
    ...actual,
    useAtomMount: () => undefined,
    useAtomValue: (atom: unknown) => (atom === mocks.showUsedAtom ? false : mocks.presentations),
  };
});
vi.mock("gt-react-native", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react-native")>();
  const sourceGT = await gt.getGT();
  return { ...gt, useGT: () => sourceGT, useMessages: () => gt.mSource };
});
vi.mock("../../state/preferences", () => ({ usageLimitsShowUsedAtom: mocks.showUsedAtom }));
vi.mock("../../state/presentation", () => ({
  environmentPresentations: {
    presentationsAtom: mocks.presentationsAtom,
    presentationsWithProvidersAtom: mocks.presentationsAtom,
  },
}));
vi.mock("../../state/server", () => ({ serverEnvironment: {} }));
vi.mock("../../state/session", () => ({
  readEnvironmentScope: vi.fn(),
  useEnvironmentScope: vi.fn(),
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../../components/ui/Dialog", () => ({}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", async () => {
  const { createElement } = await import("react");
  return {
    AppText: ({ children }: { readonly children?: ReactNode }) =>
      createElement("span", null, children),
  };
});
vi.mock("../../components/ui/ScreenScrollView", async () => {
  const { createElement } = await import("react");
  return {
    ScreenScrollView: ({ children }: { readonly children?: ReactNode }) =>
      createElement("div", null, children),
  };
});
vi.mock("../../components/ProviderIcon", () => ({ ProviderIcon: () => null }));
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenExternalUrl: vi.fn() }));
vi.mock("../../lib/clock", () => ({
  useNowMinuteMs: () => Date.parse("2026-12-20T10:00:00.000Z"),
}));
vi.mock("../../native/v5-workspace-context", async () => {
  const { createContext } = await import("react");
  return { NativeWorkspaceTabActivityContext: createContext({ active: true }) };
});
vi.mock("../home/home-route-visibility", () => ({
  useAtomValueWhileVisible: () => mocks.presentations,
}));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeAppearance: "light" }),
}));
vi.mock("../settings/components/SettingsScreen", async () => {
  const { createElement } = await import("react");
  return {
    SettingsScreen: ({ children }: { readonly children?: ReactNode }) =>
      createElement("div", null, children),
  };
});
vi.mock("./usageLimitsRefresh", () => ({
  limitsAutoRefreshSetAtom: {},
  limitsRefreshFailuresAtom: () => ({}),
  refreshEnvironmentLimits: vi.fn(),
}));

import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { ComposerUsageLimits } from "../threads/ComposerUsageLimits";
import { UsageBalanceDetails } from "./UsageLimitsSection";
import { UsageLimitAccountScreen, UsageLimitsSection } from "./UsageLimitsPooled";

const checkedAt = "2026-12-20T10:00:00.000Z";
const updatedAt = "2026-12-20T09:00:00.000Z";
const environmentId = EnvironmentId.make("primary");
const dshDriver = ProviderDriverKind.make("acpRegistry");
const dshInstanceId = ProviderInstanceId.make("dsh");

function freshLimits(): ServerProviderUsageLimits {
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
  failure: ServerProviderUsageBalanceFailure = "credentialMissing",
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

function dshProvider(limits: ServerProviderUsageLimits): ServerProvider {
  return {
    instanceId: dshInstanceId,
    driver: dshDriver,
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
    usageLimits: limits,
  };
}

function presentations(limits: ServerProviderUsageLimits) {
  return new Map([
    [
      environmentId,
      { entry: { target: { label: "Local" } }, serverConfig: { providers: [dshProvider(limits)] } },
    ],
  ]);
}

function report(limits: ServerProviderUsageLimits): UsageLimitsReport {
  return {
    createdAt: checkedAt,
    accounts: [
      {
        id: "dsh",
        driver: dshDriver,
        label: "DSH [dsh]",
        displayName: "DSH",
        instanceId: dshInstanceId,
        limits,
      },
    ],
    notices: [],
  };
}

function render(node: ReactNode): string {
  return renderToStaticMarkup(createElement("div", null, node));
}

describe("mobile DSH balance rendering", () => {
  it("renders fresh balance details without progress or invented zero", () => {
    const html = render(createElement(UsageBalanceDetails, { limits: freshLimits() }));
    expect(html).toContain("Official DeepSeek API balance");
    expect(html).toContain("¥12,345.67");
    expect(html).toContain("Topped-up balance");
    expect(html).toContain("¥10,000.00");
    expect(html).toContain("Granted balance");
    expect(html).toContain("¥2,345.67");
    expect(html).toContain(
      mSource(
        "Third-party gateways used through DSH do not expose a balance API yet. Their token usage is still counted in Usage.",
      ),
    );
    expect(html).not.toContain("%");
    expect(html).not.toContain("progressbar");
    expect(html).not.toContain("¥0.00");
  });

  it("keeps stale amounts with the update time and failure notice", () => {
    const html = render(createElement(UsageBalanceDetails, { limits: staleLimits() }));
    expect(html).toContain("¥12,345.67");
    expect(html).toContain("Last successful update");
    expect(html).toContain("Showing the last successfully retrieved balance.");
    expect(html).toContain("Could not retrieve the DeepSeek balance. Try again later.");
    expect(html).not.toContain("%");
  });

  it("renders unavailable without any currency amount or breakdown", () => {
    const html = render(createElement(UsageBalanceDetails, { limits: unavailableLimits() }));
    expect(html).toContain("Unavailable");
    expect(html).toContain("No DeepSeek API key was found.");
    expect(html).not.toContain("¥");
    expect(html).not.toContain("Topped-up balance");
    expect(html).not.toContain("Granted balance");
    expect(html).not.toContain("%");
  });

  it("hides old amounts behind the usage-access notice", () => {
    const html = render(
      createElement(UsageBalanceDetails, {
        limits: { ...staleLimits(), needsUsageAccess: true },
      }),
    );
    expect(html).toContain("Allow usage access to show this agent");
    expect(html).not.toContain("¥12,345.67");
    expect(html).not.toContain("Official DeepSeek API balance");
  });

  it("renders a balance-only DSH pool without windows, percentages, or progress UI", () => {
    mocks.presentations = presentations(freshLimits());
    const html = render(
      createElement(
        NativeWorkspaceTabActivityContext.Provider,
        { value: { active: true, isActive: () => true } },
        createElement(UsageLimitsSection, {
          now: Date.parse(checkedAt),
          failedLabels: [],
          selectedEnvironmentIds: null,
        }),
      ),
    );
    expect(html).toContain("DSH");
    expect(html).toContain("Official DeepSeek API balance");
    expect(html).toContain("¥12,345.67");
    expect(html).toContain("Topped-up balance");
    expect(html).toContain("Granted balance");
    expect(html).toContain(
      "Third-party gateways used through DSH do not expose a balance API yet.",
    );
    expect(html).not.toContain("% left");
    expect(html).not.toContain("% used");
    expect(html).not.toContain("bg-subtle");
    expect(html).not.toContain("¥0.00");
  });

  it("renders unavailable on the balance-only DSH account page", () => {
    mocks.presentations = presentations(unavailableLimits("credentialInvalid"));
    const html = render(
      createElement(UsageLimitAccountScreen, {
        route: {
          params: {
            accountKey: "primary:dsh",
            windowId: "session",
            windowKind: "session",
            environmentIds: null,
          },
        },
      } as never),
    );
    expect(html).toContain("DSH");
    expect(html).toContain("Unavailable");
    expect(html).toContain("The DeepSeek API key could not be used.");
    expect(html).not.toContain("¥");
    expect(html).not.toContain("%");
  });

  it("renders DSH balance semantics in the composer for fresh, stale, unavailable, and legacy snapshots", () => {
    const fresh = render(
      createElement(ComposerUsageLimits, {
        report: report(freshLimits()),
        environmentId,
        maxHeight: 300,
        onClose: vi.fn(),
      }),
    );
    expect(fresh).toContain("DSH");
    expect(fresh).toContain("Official DeepSeek API balance");
    expect(fresh).toContain("¥12,345.67");
    expect(fresh).toContain("Topped-up balance");
    expect(fresh).toContain("Granted balance");
    expect(fresh).toContain(
      "Third-party gateways used through DSH do not expose a balance API yet.",
    );
    expect(fresh).not.toContain("% left");
    expect(fresh).not.toContain("% used");
    expect(fresh).not.toContain("¥0.00");

    const stale = render(
      createElement(ComposerUsageLimits, {
        report: report(staleLimits()),
        environmentId,
        maxHeight: 300,
        onClose: vi.fn(),
      }),
    );
    expect(stale).toContain("¥12,345.67");
    expect(stale).toContain("Showing the last successfully retrieved balance.");
    expect(stale).not.toContain("%");

    const unavailable = render(
      createElement(ComposerUsageLimits, {
        report: report(unavailableLimits("invalidResponse")),
        environmentId,
        maxHeight: 300,
        onClose: vi.fn(),
      }),
    );
    expect(unavailable).toContain("Unavailable");
    expect(unavailable).toContain("The DeepSeek balance response was invalid.");
    expect(unavailable).not.toContain("¥");
    expect(unavailable).not.toContain("%");

    const legacy = render(
      createElement(ComposerUsageLimits, {
        report: report({ checkedAt, windows: [] }),
        environmentId,
        maxHeight: 300,
        onClose: vi.fn(),
      }),
    );
    expect(legacy).toContain("No limits reported.");
    expect(legacy).not.toContain("Official DeepSeek API balance");
  });
});
