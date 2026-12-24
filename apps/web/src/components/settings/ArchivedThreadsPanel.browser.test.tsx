import { RegistryProvider } from "@effect/atom-react";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { makeThreadProjectionFixture } from "../../test-fixtures";
import { render } from "../../../test/render";
import { ArchivedThreadsPanel } from "./ArchivedThreadsPanel";

const state = vi.hoisted(() => ({
  snapshots: [] as ReadonlyArray<unknown>,
  providerEntries: new Map() as ReadonlyMap<string, ReadonlyMap<string, unknown>>,
  unarchive: vi.fn(),
  deleteThread: vi.fn(),
}));

vi.mock("../Sidebar", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    sidebarProviderEntriesAtom: Atom.make(() => state.providerEntries),
  };
});
vi.mock("../chat/ProviderInstanceIcon", () => ({ ProviderInstanceIcon: () => null }));
vi.mock("../ProjectFavicon", () => ({ ProjectFavicon: () => null }));
vi.mock("./SettingsScopeContext", () => ({
  useOptionalSettingsScope: () => null,
  useSettingsScope: () => ({
    scope: {
      kind: "all",
      label: "All",
      members: [],
      environmentIds: [EnvironmentId.make("local")],
    },
    groups: [],
    environments: [
      { environmentId: EnvironmentId.make("local"), label: "Local", displayUrl: null },
    ],
  }),
}));
vi.mock("../../lib/archivedThreadsState", () => ({
  useArchivedThreadSnapshots: () => ({
    snapshots: state.snapshots,
    error: null,
    isLoading: false,
    refresh: vi.fn(),
  }),
}));
vi.mock("../../hooks/useThreadActions", () => ({
  useThreadActions: () => ({
    unarchiveThread: state.unarchive,
    confirmAndDeleteThread: state.deleteThread,
  }),
}));

const local = EnvironmentId.make("local");
const alphaId = ProjectId.make("alpha");
const betaId = ProjectId.make("beta");
const codex = ProviderInstanceId.make("codex");
const dsh = ProviderInstanceId.make("dsh");
const claude = ProviderInstanceId.make("claude");

function providerEntry(instanceId: ProviderInstanceId, driverKind: string, displayName: string) {
  return {
    instanceId,
    driverKind: ProviderDriverKind.make(driverKind),
    enabled: true,
    displayName,
    accentColor: null,
    acpRegistryAgentId: null,
    acpRegistryIconUrl: null,
    models: [],
  };
}

function rawProject(id: ProjectId, title: string) {
  return {
    id,
    title,
    workspaceRoot: `/projects/${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function rawArchivedThread(input: {
  id: string;
  projectId: ProjectId;
  instanceId: ProviderInstanceId;
  title: string;
  archivedAt: string;
}) {
  return {
    ...makeThreadProjectionFixture().thread,
    id: ThreadId.make(input.id),
    projectId: input.projectId,
    title: input.title,
    providerInstanceId: input.instanceId,
    modelSelection: { instanceId: input.instanceId, model: "test-model" },
    status: "idle" as const,
    latestRunId: null,
    activeRunId: null,
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    archivedAt: DateTime.makeUnsafe(input.archivedAt),
  } satisfies OrchestrationV2ThreadShell;
}

function setup() {
  state.unarchive.mockReset();
  state.deleteThread.mockReset();
  state.providerEntries = new Map([
    [
      local,
      new Map([
        [codex, providerEntry(codex, "codex", "Codex")],
        [dsh, providerEntry(dsh, "dsh", "DeepSeek")],
        [claude, providerEntry(claude, "claude", "Claude")],
      ]),
    ],
  ]);
  state.snapshots = [
    {
      environmentId: local,
      snapshot: {
        projects: [rawProject(alphaId, "T3 Code"), rawProject(betaId, "Fleet")],
        threads: [
          rawArchivedThread({
            id: "codex-alpha",
            projectId: alphaId,
            instanceId: codex,
            title: "Fix archive grouping",
            archivedAt: "2026-12-20T10:00:00.000Z",
          }),
          rawArchivedThread({
            id: "codex-beta",
            projectId: betaId,
            instanceId: codex,
            title: "Deployment checklist",
            archivedAt: "2026-12-20T09:00:00.000Z",
          }),
          rawArchivedThread({
            id: "dsh-alpha",
            projectId: alphaId,
            instanceId: dsh,
            title: "Check DSH balance",
            archivedAt: "2026-12-20T11:00:00.000Z",
          }),
          rawArchivedThread({
            id: "claude-beta",
            projectId: betaId,
            instanceId: claude,
            title: "Review release notes",
            archivedAt: "2026-12-20T08:00:00.000Z",
          }),
        ],
      },
    },
  ];
}

describe("ArchivedThreadsPanel provider grouping", () => {
  it("renders provider sections, then directory groups, and filters by provider", async () => {
    setup();
    await using screen = await render(
      <RegistryProvider>
        <ArchivedThreadsPanel />
      </RegistryProvider>,
    );

    await expect.element(screen.getByText("Fix archive grouping")).toBeVisible();
    const sections = [
      ...screen.container.querySelectorAll<HTMLElement>('[data-testid="archived-provider-group"]'),
    ];
    expect(sections.map((section) => section.dataset.providerGroup)).toEqual([
      "local:codex",
      "local:dsh",
      "local:claude",
    ]);
    expect(sections.map((section) => section.querySelector("h2")?.textContent?.trim())).toEqual([
      "Codex",
      "DeepSeek",
      "Claude",
    ]);

    const directories = (section: HTMLElement) =>
      [...section.querySelectorAll<HTMLElement>('[data-testid="archived-directory-group"]')].map(
        (directory) => ({
          key: directory.dataset.archivedDirectory,
          text: directory.textContent,
        }),
      );
    expect(directories(sections[0]!)).toEqual([
      { key: "local:alpha", text: expect.stringContaining("T3 Code") },
      { key: "local:beta", text: expect.stringContaining("Fleet") },
    ]);
    expect(directories(sections[1]!)).toEqual([
      { key: "local:alpha", text: expect.stringContaining("T3 Code") },
    ]);
    expect(directories(sections[2]!)).toEqual([
      { key: "local:beta", text: expect.stringContaining("Fleet") },
    ]);

    const search = screen.getByRole("searchbox", { name: "Search archived threads" });
    await userEvent.type(search.element(), "deepseek");
    await expect
      .poll(
        () => screen.container.querySelectorAll('[data-testid="archived-provider-group"]').length,
      )
      .toBe(1);
    expect(
      screen.container.querySelector<HTMLElement>('[data-testid="archived-provider-group"]')
        ?.dataset.providerGroup,
    ).toBe("local:dsh");
    await expect.element(screen.getByText("Check DSH balance")).toBeVisible();
    expect(screen.container.textContent).not.toContain("Fix archive grouping");
  });
});
