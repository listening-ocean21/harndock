import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { SidebarProviderSwitcher, type SidebarProviderOption } from "./SidebarProviderSwitcher";

const CODEX: SidebarProviderOption = {
  instanceId: "codex",
  displayName: "Codex",
  activeCount: 7,
  hasWorking: true,
};

const CLAUDE: SidebarProviderOption = {
  instanceId: "claude",
  displayName: "Claude",
  activeCount: 1,
  hasWorking: false,
};

const GEMINI: SidebarProviderOption = {
  instanceId: "gemini",
  displayName: "Gemini",
  activeCount: 2,
  hasWorking: false,
};

const CURSOR: SidebarProviderOption = {
  instanceId: "cursor",
  displayName: "Cursor",
  activeCount: 1,
  hasWorking: false,
};

describe("SidebarProviderSwitcher", () => {
  it("hides itself when there is at most one provider", () => {
    expect(
      renderToStaticMarkup(
        <SidebarProviderSwitcher
          providers={[CODEX]}
          selectedScope="all"
          onSelectScope={() => {}}
        />,
      ),
    ).toBe("");
  });

  it("renders full labels for 2-3 providers and shows working dot only on unselected working tabs", () => {
    const htmlClaudeSelected = renderToStaticMarkup(
      <SidebarProviderSwitcher
        providers={[CODEX, CLAUDE]}
        selectedScope="claude"
        onSelectScope={() => {}}
      />,
    );

    expect(htmlClaudeSelected).toContain('data-provider-mode="full"');
    expect(htmlClaudeSelected).toContain('data-provider-scope="all"');
    expect(htmlClaudeSelected).toContain(">Codex<");
    expect(htmlClaudeSelected).toContain(">Claude<");
    expect(htmlClaudeSelected).toContain('data-testid="sidebar-provider-working-dot"');

    const htmlCodexSelected = renderToStaticMarkup(
      <SidebarProviderSwitcher
        providers={[CODEX, CLAUDE]}
        selectedScope="codex"
        onSelectScope={() => {}}
      />,
    );

    expect(htmlCodexSelected).not.toContain('data-testid="sidebar-provider-working-dot"');
  });

  it("switches to compact icon-plus-count mode for 4 or more providers", () => {
    const html = renderToStaticMarkup(
      <SidebarProviderSwitcher
        providers={[CODEX, CLAUDE, GEMINI, CURSOR]}
        selectedScope="all"
        onSelectScope={() => {}}
      />,
    );

    expect(html).toContain('data-provider-mode="compact"');
    expect(html).not.toContain(">Codex<");
    expect(html).not.toContain(">Claude<");
    expect(html).toContain('aria-label="Codex (7)"');
    expect(html).toContain('aria-label="Cursor (1)"');
  });

  it("allows the provider icon wrapper to expand for inline instance badges", () => {
    const html = renderToStaticMarkup(
      <SidebarProviderSwitcher
        providers={[
          { ...CODEX, driverKind: ProviderDriverKind.make("codex"), showBadge: true },
          { ...CLAUDE, driverKind: ProviderDriverKind.make("claudeAgent"), showBadge: false },
          { ...GEMINI, driverKind: ProviderDriverKind.make("antigravity"), showBadge: true },
          { ...CURSOR, driverKind: ProviderDriverKind.make("antigravity"), showBadge: true },
        ]}
        selectedScope="all"
        onSelectScope={() => {}}
      />,
    );

    expect(html).toContain("flex h-4 min-w-4 shrink-0 items-center justify-center");
    expect(html).not.toContain("flex size-4 shrink-0 items-center justify-center");
  });
});
