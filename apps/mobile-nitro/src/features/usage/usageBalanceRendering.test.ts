import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ServerProviderUsageBalanceFailure,
  ServerProviderUsageLimits,
} from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import { mSource } from "gt-i18n";
import * as NodeModule from "node:module";
import { createElement, isValidElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  presentations: new Map() as Map<EnvironmentId, unknown>,
  preferencesAtom: Symbol("preferences"),
  presentationsAtom: Symbol("presentations"),
  now: Date.parse("2026-12-20T10:00:00.000Z"),
  route: {
    params: {
      accountKey: "primary:dsh",
      windowId: "session",
      windowKind: "session",
      environmentIds: null,
    },
  },
  threadPicks: null as unknown,
}));
vi.mock("nitro-ui-renderer", async () => {
  const { createElement } = await import("react");
  const View = ({ children }: { readonly children?: ReactNode }) =>
    createElement("div", null, children);
  const Text = ({ children }: { readonly children?: ReactNode }) =>
    createElement("span", null, children);
  const ScrollView = ({ children }: { readonly children?: ReactNode }) =>
    createElement("div", null, children);
  const ScrollViewContent = ({ children }: { readonly children?: ReactNode }) =>
    createElement("div", null, children);
  return {
    Appearance: { getColorScheme: () => "light" },
    Image: () => null,
    ScrollView,
    ScrollViewContent,
    Text,
    View,
  };
});
vi.mock("nitro-ui-navigation", () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
  useRoute: () => mocks.route,
}));
vi.mock("@effect/atom-react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@effect/atom-react")>();
  return {
    ...actual,
    useAtomValue: (atom: unknown, selector?: (value: unknown) => unknown) => {
      if (atom === mocks.preferencesAtom) {
        return selector ? selector({ usageLimitsShowUsed: false }) : { usageLimitsShowUsed: false };
      }
      return mocks.presentations;
    },
  };
});
vi.mock("../../ui/theme.ts", () => ({
  useTheme: () => ({
    appearance: "light",
    border: "#ddd",
    foreground: "#111",
    groupedCard: "#fff",
    muted: "#888",
    screen: "#fff",
    secondary: "#444",
    subtle: "#eee",
    tertiary: "#666",
    warningBackground: "#fff7ed",
    warningBorder: "#fdba74",
    warningForeground: "#b45309",
  }),
}));

vi.mock("../../i18n/messages.ts", async () => {
  const { mSource } = await import("gt-i18n");
  return { m: mSource, useMessages: () => mSource };
});
vi.mock("../../state/preferences.ts", () => ({ preferencesAtom: mocks.preferencesAtom }));
vi.mock("../../state/environments.ts", () => ({
  environmentPresentations: {
    presentationsAtom: mocks.presentationsAtom,
    presentationsWithProvidersAtom: mocks.presentationsAtom,
  },
}));
vi.mock("../../state/registry.ts", () => ({ appAtomRegistry: {} }));
vi.mock("../../state/server.ts", () => ({
  environmentSession: {},
  readEnvironmentScope: vi.fn(),
  serverEnvironment: {},
  sessionHasScope: vi.fn(),
}));
vi.mock("../../ui/Pressable.tsx", async () => {
  const { createElement } = await import("react");
  return {
    Pressable: ({ children }: { readonly children?: ReactNode }) =>
      createElement("button", null, children),
  };
});
vi.mock("../../ui/Icon.tsx", () => ({ Icon: () => null }));
vi.mock("../../ui/OpenLink.tsx", () => ({ OpenLink: () => null }));
vi.mock("../../ui/ScrollPage.tsx", async () => {
  const { createElement } = await import("react");
  return {
    ScrollPage: ({ children }: { readonly children?: ReactNode }) =>
      createElement("div", null, children),
  };
});
vi.mock("../modelPicker/ProviderIcon.tsx", () => ({ ProviderIcon: () => null }));
vi.mock("../modelPicker/ModelPicker.tsx", () => ({ useThreadPicks: () => mocks.threadPicks }));
vi.mock("./UsageLimits.tsx", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./UsageLimits.tsx")>();
  return { ...actual, useNowMinuteMs: () => mocks.now };
});

import { ComposerUsageLimits } from "../thread/ComposerUsageLimits.tsx";
import { UsageAccountScreen } from "./UsageAccountScreen.tsx";
import { UsageBalanceDetails, useUsageLimitBlocks } from "./UsageLimits.tsx";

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

const requireFromMobile = NodeModule.createRequire(
  new URL("../../../../mobile/package.json", import.meta.url),
);
const { renderToStaticMarkup } = requireFromMobile("react-dom/server") as {
  renderToStaticMarkup(node: ReactNode): string;
};

function render(node: ReactNode): string {
  return renderToStaticMarkup(createElement("div", null, node));
}

function LimitsProbe() {
  const blocks = useUsageLimitBlocks({
    enabled: true,
    now: Date.parse(checkedAt),
    failedLabels: [],
    selectedEnvironmentIds: null,
  });
  return createElement(
    "div",
    null,
    blocks.map((block) => createElement("section", { key: block.key }, block.node)),
  );
}

describe("mobile-nitro DSH balance rendering", () => {
  it("renders fresh, stale, unavailable, and access-gated balances with shared semantics", () => {
    const fresh = render(createElement(UsageBalanceDetails, { limits: freshLimits() }));
    expect(fresh).toContain("Official DeepSeek API balance");
    expect(fresh).toContain("¥12,345.67");
    expect(fresh).toContain("Topped-up balance");
    expect(fresh).toContain("¥10,000.00");
    expect(fresh).toContain("Granted balance");
    expect(fresh).toContain("¥2,345.67");
    expect(fresh).toContain(
      mSource(
        "Third-party gateways used through DSH do not expose a balance API yet. Their token usage is still counted in Usage.",
      ),
    );
    expect(fresh).not.toContain("%");
    expect(fresh).not.toContain("progressbar");
    expect(fresh).not.toContain("¥0.00");

    const stale = render(createElement(UsageBalanceDetails, { limits: staleLimits() }));
    expect(stale).toContain("¥12,345.67");
    expect(stale).toContain("Last successful update");
    expect(stale).toContain("Showing the last successfully retrieved balance.");
    expect(stale).toContain("Could not retrieve the DeepSeek balance. Try again later.");

    const unavailable = render(
      createElement(UsageBalanceDetails, { limits: unavailableLimits("invalidResponse") }),
    );
    expect(unavailable).toContain("Unavailable");
    expect(unavailable).toContain("The DeepSeek balance response was invalid.");
    expect(unavailable).not.toContain("¥");
    expect(unavailable).not.toContain("Topped-up balance");
    expect(unavailable).not.toContain("Granted balance");

    const gated = render(
      createElement(UsageBalanceDetails, {
        limits: { ...staleLimits(), needsUsageAccess: true },
      }),
    );
    expect(gated).toContain("Allow usage access to show this agent");
    expect(gated).not.toContain("¥12,345.67");
    expect(gated).not.toContain("Official DeepSeek API balance");
  });

  it("renders a balance-only DSH limits block without progress UI", () => {
    mocks.presentations = presentations(freshLimits());
    const html = render(createElement(LimitsProbe));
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
    expect(html).not.toContain("progressbar");
    expect(html).not.toContain("¥0.00");
  });

  it("renders unavailable on the balance-only DSH account screen", () => {
    mocks.presentations = presentations(unavailableLimits("credentialInvalid"));
    const html = render(createElement(UsageAccountScreen));
    expect(html).toContain("DSH");
    expect(html).toContain("Unavailable");
    expect(html).toContain("The DeepSeek API key could not be used.");
    expect(html).not.toContain("¥");
    expect(html).not.toContain("%");
  });

  it("keeps the legacy empty-limits notice when an old snapshot has no balance", () => {
    mocks.presentations = presentations({ checkedAt, windows: [] });
    const html = render(createElement(LimitsProbe));
    expect(html).toContain("No limits reported.");
    expect(html).not.toContain("Official DeepSeek API balance");
    expect(render(createElement(UsageBalanceDetails, { limits: { checkedAt, windows: [] } }))).toBe(
      "<div></div>",
    );
  });

  it("renders DSH balance semantics in the composer for fresh, stale, unavailable, and legacy snapshots", () => {
    const renderComposer = (limits: ServerProviderUsageLimits) => {
      mocks.threadPicks = {
        selection: { instanceId: dshInstanceId, model: "deepseek-chat" },
        config: { providers: [dshProvider(limits)], usageLimitSources: [] },
      };
      return render(
        createElement(ComposerUsageLimits, {
          threadRef: { environmentId, threadId: "thread-1" as never },
          openedAt: Date.parse(checkedAt),
          maxHeight: 300,
          onClose: vi.fn(),
        }),
      );
    };

    const fresh = renderComposer(freshLimits());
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

    const stale = renderComposer(staleLimits());
    expect(stale).toContain("¥12,345.67");
    expect(stale).toContain("Showing the last successfully retrieved balance.");

    const unavailable = renderComposer(unavailableLimits("invalidResponse"));
    expect(unavailable).toContain("Unavailable");
    expect(unavailable).toContain("The DeepSeek balance response was invalid.");
    expect(unavailable).not.toContain("¥");

    const legacy = renderComposer({ checkedAt, windows: [] });
    expect(legacy).toContain("This provider does not currently report limits.");
    expect(legacy).not.toContain("Official DeepSeek API balance");
  });
});
