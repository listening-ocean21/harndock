import appCss from "../index.css?inline";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import { sortSettledThreads } from "@t3tools/client-runtime/state/thread-sort";
import * as shelfHooks from "../state/olderSettledShelf";
import type { ArchivedSnapshotEntry } from "@t3tools/client-runtime/state/threads";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { IssueTrackerKind } from "@t3tools/contracts/issue";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { isMacPlatform } from "@t3tools/shared/keybindings";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { useState } from "react";

import { act, fakeTimers, render, stubGlobal } from "../../test/render";
import { planAdvanceToNextThread } from "../advanceToNextThread";
import { settleAndAdvance } from "../settleAndAdvance";
import { openCommandPalette } from "../commandPaletteBus";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { makeThreadFixture, makeThreadProjectionFixture } from "../test-fixtures";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useNowMinute } from "../hooks/useNowMinute";
import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import { I18nProvider } from "../i18n/I18nProvider";
import { readLocalApi } from "../localApi";
import {
  readEnvironmentServerConfigLoaded,
  readThreadShell,
  useProjects,
  useQuietThreadShells,
  useServerConfigEnvironmentIds,
  useServerConfigs,
} from "../state/entities";
import { projectFaviconUrlAtom } from "../state/assets";
import { useConnectedEnvironmentIds, useEnvironmentIdentities } from "../state/environments";
import { useEnvironmentScope } from "../state/session";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { canMoveThreadWorkspace, openThreadWorkspaceDialog } from "../state/threadWorkspace";
import { useThreadRunningTerminalIds } from "../state/terminalSessions";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import { useThreadSelectionStore } from "../threadSelectionStore";
import {
  getSidebarProjectSettingsKey,
  type SidebarProjectSnapshot,
} from "../sidebarProjectGrouping";
import { useUiStateStore } from "../uiStateStore";
import type { Project } from "../types";
import Sidebar from "./Sidebar";
import { THREAD_JUMP_HINT_SHOW_DELAY_MS } from "./Sidebar.logic";
import { SidebarProjectFolderHeader } from "./sidebar/SidebarProjectFolderHeader";
import { SidebarProviderGroupHeader } from "./sidebar/SidebarProviderGroupHeader";
import { SidebarThreadStepProgress, SortableThreadRow } from "./sidebar/SidebarThreadRow";
import { SharedTooltipProvider } from "./ui/shared-tooltip";
import { SidebarProvider } from "./ui/sidebar";

const archivedThreadsState = vi.hoisted(() => ({
  snapshots: [] as ReadonlyArray<ArchivedSnapshotEntry>,
  error: null as string | null,
  isLoading: false,
  refresh: vi.fn(),
}));
vi.mock("../lib/archivedThreadsState", () => ({
  useArchivedThreadSnapshots: () => archivedThreadsState,
}));

vi.mock(import("../state/olderSettledShelf"), async (original) => {
  const actual = await original();
  return { ...actual, useOlderSettledShelf: vi.fn(actual.useOlderSettledShelf) };
});
vi.mock("../state/assets", { spy: true });
vi.mock("@t3tools/client-runtime/state/thread-sort", { spy: true });
vi.mock("../state/entities", { spy: true });
vi.mock("../state/environments", { spy: true });
vi.mock("../hooks/useHandleNewThread", { spy: true });
vi.mock("../hooks/useNowMinute", { spy: true });
vi.mock("../hooks/useThreadRouteTarget", { spy: true });
vi.mock("./sidebar/SidebarThreadRow", { spy: true });
vi.mock("../state/session", { spy: true });
vi.mock("../state/threadWorkspace", { spy: true });
vi.mock("../state/use-orchestration-command", { spy: true });
vi.mock("../localApi", { spy: true });
vi.mock("../sidebarProjectGrouping", { spy: true });
vi.mock("../state/terminalSessions", { spy: true });
vi.mock(import("../state/server"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@t3tools/shared/keybindings");
  // The desktop defaults: holding Mod alone already matches a thread jump.
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "mod+1", command: "thread.jump.1" },
    { key: "mod+2", command: "thread.jump.2" },
    { key: "mod+shift+[", command: "thread.previous" },
  ]);
  return { ...(await original()), primaryServerKeybindingsAtom: Atom.make(keybindings) };
});
vi.mock("../commandPaletteBus", () => ({
  openCommandPalette: vi.fn(),
  isCommandPaletteOpen: () => false,
}));
vi.mock("./sidebar/SidebarChrome", () => ({
  SidebarChromeHeader: () => null,
  SidebarChromeFooter: () => null,
}));

function project(id: string): Project {
  return {
    id: ProjectId.make(id),
    environmentId: EnvironmentId.make("local"),
    title: id,
    workspaceRoot: `/projects/${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  };
}

function archivedProjectSnapshot(
  target: Project,
): ArchivedSnapshotEntry["snapshot"]["projects"][number] {
  return {
    id: target.id,
    title: target.title,
    workspaceRoot: target.workspaceRoot,
    repositoryIdentity: target.repositoryIdentity,
    defaultModelSelection: target.defaultModelSelection,
    scripts: target.scripts,
    createdAt: target.createdAt,
    updatedAt: target.updatedAt,
  };
}

function archivedThreadSnapshot(input: {
  id: string;
  projectId: ProjectId;
  providerInstanceId?: ProviderInstanceId;
  title: string;
  archivedAt: string;
}): OrchestrationV2ThreadShell {
  const providerInstanceId = input.providerInstanceId ?? ProviderInstanceId.make("codex");
  return {
    ...makeThreadProjectionFixture().thread,
    id: ThreadId.make(input.id),
    projectId: input.projectId,
    title: input.title,
    providerInstanceId,
    modelSelection: { instanceId: providerInstanceId, model: "test-model" },
    status: "idle",
    latestRunId: null,
    activeRunId: null,
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
    archivedAt: DateTime.makeUnsafe(input.archivedAt),
  };
}

function archivedSnapshotEntry(input: {
  environmentId: EnvironmentId;
  projects: ReadonlyArray<ArchivedSnapshotEntry["snapshot"]["projects"][number]>;
  threads: ReadonlyArray<OrchestrationV2ThreadShell>;
}): ArchivedSnapshotEntry {
  return {
    environmentId: input.environmentId,
    snapshot: {
      projects: [...input.projects],
      threads: [...input.threads],
    } as unknown as ArchivedSnapshotEntry["snapshot"],
  };
}

describe("sidebar header new thread", () => {
  it.each([
    { mode: "normal", count: 2, shift: false, picker: true },
    { mode: "boring", count: 1, shift: false, picker: false },
  ] as const)("$mode sidebar, $count projects, shift=$shift: picker=$picker", async (scenario) => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      boringSidebarEnabled: scenario.mode === "boring",
    });
    const projects = [project("active"), project("idle")].slice(0, scenario.count);
    const currentProjectRef = {
      environmentId: projects[0]!.environmentId,
      projectId: projects[0]!.id,
    };
    const startThread = vi.fn().mockResolvedValue(null);
    vi.mocked(useProjects).mockReturnValue(projects);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: currentProjectRef,
      defaultProjectFallbackReady: true,
      handleNewThread: startThread,
      routeDraftId: null,
      routeThreadRef: null,
    });
    vi.mocked(openCommandPalette).mockClear();
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );

    await userEvent.click(screen.getByRole("button", { name: "New thread", exact: true }), {
      modifiers: scenario.shift ? ["Shift"] : [],
    });

    if (scenario.picker) {
      expect(openCommandPalette).toHaveBeenCalledExactlyOnceWith({ open: "new-thread-in" });
      expect(startThread).not.toHaveBeenCalled();
    } else {
      expect(openCommandPalette).not.toHaveBeenCalled();
      expect(startThread).toHaveBeenCalledExactlyOnceWith(currentProjectRef);
    }
  });
});

it("hides and restores an environment's threads and drafts from the project picker", async () => {
  using stack = new DisposableStack();
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());
  const ui = useUiStateStore.getState();
  const drafts = useComposerDraftStore.getState();
  stack.defer(() => useUiStateStore.setState(ui, true));
  stack.defer(() => useComposerDraftStore.setState(drafts, true));
  useUiStateStore.setState({ sidebarProjectScopeKeys: [], sidebarExcludedEnvironmentIds: [] });
  const local = project("web");
  const remote = { ...project("api"), environmentId: EnvironmentId.make("remote") };
  vi.mocked(useEnvironmentIdentities).mockReturnValue([
    { environmentId: local.environmentId, label: "Laptop" },
    { environmentId: remote.environmentId, label: "Studio" },
  ]);
  vi.mocked(useProjects).mockReturnValue([local, remote]);
  vi.mocked(useQuietThreadShells).mockReturnValue([
    threadShell(local.id, 0),
    { ...threadShell(remote.id, 1), environmentId: remote.environmentId },
  ]);
  stack.defer(() => vi.mocked(useEnvironmentIdentities).mockRestore());
  stack.defer(() => vi.mocked(useProjects).mockRestore());
  stack.defer(() => vi.mocked(useQuietThreadShells).mockRestore());
  const draftId = DraftId.make("studio-draft");
  drafts.setProjectDraftThreadId(scopeProjectRef(remote.environmentId, remote.id), draftId, {
    threadId: ThreadId.make("studio-thread"),
  });
  drafts.setPrompt(draftId, "Unsent on Studio");

  await using screen = await render(
    <SidebarProvider>
      <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
    </SidebarProvider>,
  );
  const draft = screen.getByTestId("sidebar-draft-row");
  const remoteThread = screen.getByText("Thread 1").first();
  await expect.element(draft).toBeInTheDocument();
  await expect.element(remoteThread).toBeInTheDocument();
  await screen.getByRole("combobox", { name: "Projects", exact: true }).click();
  await page.getByRole("button", { name: "All environments" }).click();
  await page.getByRole("checkbox", { name: "Studio" }).click();
  await expect.element(screen.getByText("Thread 0").first()).toBeInTheDocument();
  await expect.element(remoteThread).not.toBeInTheDocument();
  await expect.element(draft).not.toBeInTheDocument();
  await page.getByRole("checkbox", { name: "All environments" }).click();
  await expect.element(remoteThread).toBeInTheDocument();
  await expect.element(draft).toBeInTheDocument();
});

it("offers a way back when the environment filter hides every thread", async () => {
  using stack = new DisposableStack();
  const ui = useUiStateStore.getState();
  stack.defer(() => useUiStateStore.setState(ui, true));
  const local = project("web");
  const remote = { ...project("api"), environmentId: EnvironmentId.make("remote") };
  useUiStateStore.setState({
    sidebarProjectScopeKeys: [],
    sidebarExcludedEnvironmentIds: [local.environmentId],
  });
  vi.mocked(useEnvironmentIdentities).mockReturnValue([
    { environmentId: local.environmentId, label: "Laptop" },
    { environmentId: remote.environmentId, label: "Studio" },
  ]);
  vi.mocked(useProjects).mockReturnValue([local, remote]);
  vi.mocked(useQuietThreadShells).mockReturnValue([threadShell(local.id, 0)]);
  stack.defer(() => vi.mocked(useEnvironmentIdentities).mockRestore());
  stack.defer(() => vi.mocked(useProjects).mockRestore());
  stack.defer(() => vi.mocked(useQuietThreadShells).mockRestore());

  await using screen = await render(
    <SidebarProvider>
      <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
    </SidebarProvider>,
  );
  await expect
    .element(screen.getByText("No threads in the selected environments"))
    .toBeInTheDocument();
  await screen.getByRole("button", { name: "Show all environments" }).click();
  await expect.element(screen.getByText("Thread 0").first()).toBeInTheDocument();
  expect(useUiStateStore.getState().sidebarExcludedEnvironmentIds).toEqual([]);
});

// regression: #33251 opening a thread outside the project filter reset it to All projects
it("keeps unrelated projects filtered out when a thread outside the filter opens", async () => {
  using stack = new DisposableStack();
  const ui = useUiStateStore.getState();
  stack.defer(() => useUiStateStore.setState(ui, true));
  const [filtered, opened, unrelated] = [project("web"), project("api"), project("docs")];
  useUiStateStore.setState({
    sidebarProjectScopeKeys: [`local:${filtered.workspaceRoot}`],
    sidebarExcludedEnvironmentIds: [],
  });
  const openedThread = threadShell(opened.id, 1);
  vi.mocked(useProjects).mockReturnValue([filtered, opened, unrelated]);
  vi.mocked(useQuietThreadShells).mockReturnValue([
    threadShell(filtered.id, 0),
    openedThread,
    threadShell(unrelated.id, 2),
  ]);
  vi.mocked(useThreadRouteTarget).mockReturnValue(null);
  stack.defer(() => vi.mocked(useProjects).mockRestore());
  stack.defer(() => vi.mocked(useQuietThreadShells).mockRestore());
  stack.defer(() => vi.mocked(useThreadRouteTarget).mockRestore());
  const routeReveal = { observedKey: null, pendingKey: null };
  const sidebar = () => (
    <SidebarProvider>
      <Sidebar routeReveal={routeReveal} />
    </SidebarProvider>
  );

  await using screen = await render(sidebar());
  await expect.element(screen.getByText("Thread 0").first()).toBeInTheDocument();
  await expect.element(screen.getByText("Thread 1")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Thread 2")).not.toBeInTheDocument();

  vi.mocked(useThreadRouteTarget).mockReturnValue({
    kind: "server",
    threadRef: scopeThreadRef(openedThread.environmentId, openedThread.id),
  });
  await screen.rerender(sidebar());
  await expect.element(screen.getByText("Thread 1").first()).toBeInTheDocument();
  expect(useUiStateStore.getState().sidebarProjectScopeKeys).not.toEqual([]);
  await expect.element(screen.getByText("Thread 2")).not.toBeInTheDocument();
});

// regression: #38623 unsent drafts are listed above threads but mod+1..9 skipped them
describe("sidebar numbered jumps", () => {
  it("numbers the unsent draft at the top before the threads below it", async () => {
    const initial = useComposerDraftStore.getState();
    using stack = new DisposableStack();
    stack.defer(() => useComposerDraftStore.setState(initial, true));
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const web = project("web");
    vi.mocked(useProjects).mockReturnValue([web]);
    const thread = threadShell(web.id, 0);
    vi.mocked(useQuietThreadShells).mockReturnValue([thread]);
    const threadRef = scopeThreadRef(thread.environmentId, thread.id);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: null,
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn(),
      routeDraftId: null,
      routeThreadRef: threadRef,
    });
    const draftId = DraftId.make("unsent-draft");
    initial.setProjectDraftThreadId(scopeProjectRef(web.environmentId, web.id), draftId, {
      threadId: ThreadId.make("unsent-draft-thread"),
      createdAt: "2026-01-02T00:00:00.000Z",
    });
    initial.setPrompt(draftId, "Unsent prompt");

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const draftRow = screen.getByTestId("sidebar-draft-row");
    await expect.element(draftRow).toBeInTheDocument();
    await expect.element(screen.getByText("Thread 0").first()).toBeInTheDocument();
    await userEvent.keyboard("{Control>}");
    await expect.element(screen.getByText("Ctrl+1")).toBeVisible();
    await expect.element(draftRow.getByText("Ctrl+1")).toBeVisible();
    await expect.element(screen.getByText("Ctrl+2")).toBeVisible();
    await userEvent.keyboard("{/Control}");

    // Previous thread from the open thread steps up to the draft above it.
    await userEvent.keyboard("{Control>}{Shift>}{BracketLeft}{/Shift}{/Control}");
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).toBe(`/draft/${draftId}`),
    );
    await userEvent.keyboard("{Control>}2{/Control}");
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).not.toBe(`/draft/${draftId}`),
    );
    await userEvent.keyboard("{Control>}1{/Control}");
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).toBe(`/draft/${draftId}`),
    );
  });
});

function threadShell(projectId: ProjectId, index: number): EnvironmentThreadShell {
  return makeThreadFixture({
    environmentId: EnvironmentId.make("local"),
    id: ThreadId.make(`thread-${index}`),
    projectId,
    title: `Thread ${index}`,
  });
}

describe("sidebar render isolation", () => {
  // regression: #33100 Cmd+J re-rendered every sidebar row, which took hundreds of ms with many threads
  it("does not re-render thread rows when a quick Mod shortcut opens and focuses the terminal", async () => {
    using stack = new DisposableStack();
    const activeProject = project("active");
    const threads = Array.from({ length: 5 }, (_, index) => threadShell(activeProject.id, index));
    const routeThreadRef: ScopedThreadRef = {
      environmentId: activeProject.environmentId,
      threadId: threads[0]!.id,
    };
    threads.unshift(threadShell(activeProject.id, 100));
    // A real wall-clock minute tick mid-test re-renders every row and reads as a leak.
    vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: {
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
      },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef,
    });
    const terminal = document.createElement("div");
    terminal.dataset.terminalOwner = "drawer";
    const terminalInput = document.createElement("textarea");
    terminal.append(terminalInput);
    document.body.append(terminal);
    stack.defer(() => terminal.remove());
    stack.defer(() => useTerminalUiStateStore.getState().setTerminalOpen(routeThreadRef, false));
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("Thread 4").first()).toBeInTheDocument();
    const rowRenders = () => vi.mocked(SortableThreadRow).mock.calls.length;

    using _timers = fakeTimers();
    const modifier = isMacPlatform(navigator.platform) ? "Meta" : "Control";
    const beforeShortcut = rowRenders();
    await userEvent.keyboard(`{${modifier}>}`);
    await act(() => useTerminalUiStateStore.getState().setTerminalOpen(routeThreadRef, true));
    await act(() => terminalInput.focus());
    await userEvent.keyboard(`{/${modifier}}`);
    await act(() => terminalInput.blur());
    expect(
      rowRenders() - beforeShortcut,
      "thread rows re-rendered while opening the terminal with a quick Mod shortcut",
    ).toBe(0);

    const jumpLabelsSince = (start: number) =>
      vi
        .mocked(SortableThreadRow)
        .mock.calls.slice(start)
        .map(([props]) => props.jumpLabel)
        .filter((label) => label !== null);
    const beforeHold = rowRenders();
    await userEvent.keyboard(`{${modifier}>}`);
    await act(() => vi.advanceTimersByTime(THREAD_JUMP_HINT_SHOW_DELAY_MS));
    expect(jumpLabelsSince(beforeHold), "holding Mod showed no jump hints").toHaveLength(2);
    expect(rowRenders() - beforeHold, "rows without a jump hint re-rendered").toBe(2);
    const beforeRelease = rowRenders();
    await userEvent.keyboard(`{/${modifier}}`);
    expect(rowRenders()).toBeGreaterThan(beforeRelease);
    expect(jumpLabelsSince(beforeRelease)).toEqual([]);
  });

  it("reuses the sorted Settled shelf while only an active thread changes", async () => {
    const activeProject = project("active");
    const active = threadShell(activeProject.id, 0);
    const settled = Array.from({ length: 40 }, (_, index) => ({
      ...threadShell(activeProject.id, index + 1),
      settledOverride: "settled" as const,
      settledAt: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
    }));
    vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([active, ...settled]);
    await using _restore = {
      [Symbol.asyncDispose]: async () => {
        vi.mocked(useNowMinute).mockReset();
        vi.mocked(useProjects).mockReset();
        vi.mocked(useQuietThreadShells).mockReset();
      },
    };
    const ui = () => (
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>
    );
    await using screen = await render(ui());
    await expect.element(screen.getByText("Thread 0").first()).toBeInTheDocument();

    const sortsBefore = vi.mocked(sortSettledThreads).mock.calls.length;
    const readsBefore = vi.mocked(useQuietThreadShells).mock.calls.length;
    for (let tick = 1; tick <= 5; tick += 1) {
      vi.mocked(useQuietThreadShells).mockReturnValue([
        { ...active, runningSubagentCount: tick },
        ...settled,
      ]);
      await screen.rerender(ui());
    }
    expect(vi.mocked(useQuietThreadShells).mock.calls.length - readsBefore).toBeGreaterThan(4);
    expect(
      vi.mocked(sortSettledThreads).mock.calls.length - sortsBefore,
      "redundant settled sorts while only an active thread changed",
    ).toBe(0);

    const resettled = { ...settled[0]!, settledAt: "2026-01-02T00:00:00.000Z" };
    vi.mocked(useQuietThreadShells).mockReturnValue([active, resettled, ...settled.slice(1)]);
    await screen.rerender(ui());
    const resorts = vi.mocked(sortSettledThreads).mock.results.slice(sortsBefore);
    expect(resorts).toHaveLength(1);
    expect(resorts[0]?.value[0]).toBe(resettled);
  });

  it("virtualizes a large projects menu, isolates thread rows, and defers offscreen and flyby favicons", async () => {
    using stack = new DisposableStack();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());

    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarProjectSortOrder: "manual" });

    const previousScopeKeys = useUiStateStore.getState().sidebarProjectScopeKeys;
    useUiStateStore.getState().setSidebarProjectScopeKeys([]);
    stack.defer(() => useUiStateStore.getState().setSidebarProjectScopeKeys(previousScopeKeys));

    const projects = Array.from({ length: 120 }, (_, index) =>
      project(`project-${String(index).padStart(3, "0")}`),
    );
    const threads = Array.from({ length: 4 }, (_, index) => threadShell(projects[0]!.id, index));
    const routeThreadRef: ScopedThreadRef = {
      environmentId: projects[0]!.environmentId,
      threadId: threads[0]!.id,
    };

    vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
    vi.mocked(useProjects).mockReturnValue(projects);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: {
        environmentId: projects[0]!.environmentId,
        projectId: projects[0]!.id,
      },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef,
    });
    vi.mocked(projectFaviconUrlAtom).mockClear();
    stack.defer(() => {
      vi.mocked(useNowMinute).mockReset();
      vi.mocked(useProjects).mockReset();
      vi.mocked(useQuietThreadShells).mockReset();
      vi.mocked(useThreadRouteTarget).mockReset();
      vi.mocked(useHandleNewThread).mockReset();
    });

    await using screen = await render(
      <SidebarProvider>
        <div className="flex h-[640px] w-72 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("Thread 3").first()).toBeInTheDocument();

    const requestedMenuProjectCwds = () =>
      new Set(
        vi
          .mocked(projectFaviconUrlAtom)
          .mock.calls.map(([target]) => target.cwd)
          .filter((cwd) => cwd !== projects[0]!.workspaceRoot),
      );
    expect(requestedMenuProjectCwds().size).toBe(0);

    const rowRenders = () => vi.mocked(SortableThreadRow).mock.calls.length;
    const beforeOpen = rowRenders();
    await userEvent.click(screen.getByRole("combobox", { name: "Projects", exact: true }));
    const searchInput = page.getByPlaceholder("Search projects...");
    await expect.element(searchInput).toBeVisible();

    await vi.waitFor(() => {
      const items = document.querySelectorAll('[data-slot="combobox-item"]');
      expect(items.length).toBeGreaterThan(0);
      expect(items.length).toBeLessThan(35);
      expect(requestedMenuProjectCwds().size).toBeGreaterThan(0);
    });
    expect(rowRenders() - beforeOpen, "opening Projects menu re-rendered thread rows").toBe(0);

    const mountedOnOpen = document.querySelectorAll('[data-slot="combobox-item"]');
    expect(mountedOnOpen[0]?.getAttribute("aria-setsize")).toBe("122");
    expect(requestedMenuProjectCwds().size).toBeLessThan(mountedOnOpen.length);

    // Highlight an early option via keyboard before manually scrolling far away;
    // aria-activedescendant must keep resolving to that same mounted option.
    const searchInputEl = searchInput.element() as HTMLInputElement;
    await userEvent.keyboard("{ArrowDown}");
    let activeIdBeforeScroll = "";
    await vi.waitFor(() => {
      const activeId = searchInputEl.getAttribute("aria-activedescendant");
      expect(activeId).toBeTruthy();
      const activeOption = document.getElementById(activeId!);
      expect(activeOption?.textContent).toContain("project-000");
      activeIdBeforeScroll = activeId!;
    });

    // Jumping past middle rows settles on the destination without fetching skipped rows.
    const listRoot = document.querySelector<HTMLElement>('[data-slot="combobox-list"]')!;
    const scrollEl = Array.from(listRoot.querySelectorAll<HTMLElement>("*")).find(
      (element) => element.scrollHeight > element.clientHeight,
    )!;
    await act(() => {
      scrollEl.scrollTop = 960;
      scrollEl.dispatchEvent(new Event("scroll"));
      scrollEl.scrollTop = 2560;
      scrollEl.dispatchEvent(new Event("scroll"));
    });

    await vi.waitFor(() => {
      const hasDeepLoaded = Array.from(requestedMenuProjectCwds()).some((cwd) => {
        const match = /^\/projects\/project-(\d+)$/.exec(cwd);
        return match !== null && Number(match[1]) >= 65;
      });
      expect(hasDeepLoaded).toBe(true);
    });
    expect(requestedMenuProjectCwds().has("/projects/project-030")).toBe(false);
    expect(searchInputEl.getAttribute("aria-activedescendant")).toBe(activeIdBeforeScroll);
    const activeOptionAfterScroll = document.getElementById(activeIdBeforeScroll);
    expect(activeOptionAfterScroll).not.toBeNull();
    expect(activeOptionAfterScroll?.textContent).toContain("project-000");
    // Only the active row stays pinned offscreen; neighboring top rows still unmount.
    expect(
      Array.from(document.querySelectorAll('[data-slot="combobox-item"]')).some((item) =>
        item.textContent?.includes("project-002"),
      ),
    ).toBe(false);

    const menuShowsProject = (id: string) =>
      Array.from(document.querySelectorAll('[data-slot="combobox-item"]')).some((item) =>
        item.textContent?.includes(id),
      );

    // Search stays isolated from thread rows, commits via Enter, and deep reopen skips row 0..5.
    const beforeSearch = rowRenders();
    await userEvent.type(searchInput, "project-095");
    await vi.waitFor(() => expect(menuShowsProject("project-095")).toBe(true));
    expect(rowRenders() - beforeSearch, "searching projects re-rendered thread rows").toBe(0);
    await userEvent.keyboard("{Enter}");
    await expect.element(searchInput).not.toBeInTheDocument();
    expect(useUiStateStore.getState().sidebarProjectScopeKeys).toEqual([
      "local:/projects/project-095",
    ]);

    vi.mocked(projectFaviconUrlAtom).mockClear();
    await userEvent.click(screen.getByRole("combobox", { name: "Projects: project-095" }));
    const reopenedSearch = page.getByPlaceholder("Search projects...");
    await vi.waitFor(() => expect(menuShowsProject("project-095")).toBe(true));
    await vi.waitFor(() => expect(requestedMenuProjectCwds().size).toBeGreaterThan(0));
    expect(requestedMenuProjectCwds().has("/projects/project-002")).toBe(false);

    await userEvent.type(reopenedSearch, "project-001");
    await vi.waitFor(() => expect(menuShowsProject("project-001")).toBe(true));
    await userEvent.clear(reopenedSearch);
    await vi.waitFor(() => expect(menuShowsProject("project-095")).toBe(true));

    await userEvent.keyboard("{ArrowDown}{Shift>}{Enter}{/Shift}");
    await vi.waitFor(() =>
      expect(useUiStateStore.getState().sidebarProjectScopeKeys).toEqual([
        "local:/projects/project-095",
        "local:/projects/project-096",
      ]),
    );
    await expect.element(reopenedSearch).toBeVisible();
  });

  it("only re-renders affected thread rows when switching threads", async () => {
    // Keep visibility subscriptions fixed while counting route-driven renders.
    using _observer = stubGlobal("IntersectionObserver", undefined);
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarWorkingShelfEnabled: false });

    const activeProject = project("active");
    const threads = ["aa", "ba", "ca", "da"].map((activeOrderKey, index) => ({
      ...threadShell(activeProject.id, index),
      activeOrderKey,
    }));
    const keys = threads.map((thread) =>
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
    );
    const settledThread = threads[1]!;
    const selection = useThreadSelectionStore.getState();
    selection.clearSelection();
    stack.defer(() => selection.clearSelection());
    stack.defer(() => ThreadUndo.invalidate("settle", keys[1]!));

    const settle = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
    vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReset();
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(
      new Set([activeProject.environmentId]),
    );
    vi.mocked(readEnvironmentServerConfigLoaded).mockReturnValue(true);
    vi.mocked(useOrchestrationCommand).mockReturnValue(settle);
    vi.mocked(readThreadShell).mockImplementation((ref) =>
      ref.threadId === settledThread.id && settle.mock.calls.length > 0
        ? { ...settledThread, settledOverride: "settled", settledAt: settledThread.createdAt }
        : (threads.find((thread) => thread.id === ref.threadId) ?? null),
    );
    stack.defer(() => {
      vi.mocked(useNowMinute).mockReset();
      vi.mocked(useProjects).mockReset();
      vi.mocked(useQuietThreadShells).mockReset();
      vi.mocked(useServerConfigEnvironmentIds).mockReset();
      vi.mocked(readEnvironmentServerConfigLoaded).mockReset();
      vi.mocked(useOrchestrationCommand).mockReset();
      vi.mocked(readThreadShell).mockReset();
    });

    const root = createRootRoute({
      component: () => (
        <SidebarProvider>
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </SidebarProvider>
      ),
    });
    const router = createRouter({
      routeTree: root.addChildren([
        createRoute({ getParentRoute: () => root, path: "/" }),
        createRoute({ getParentRoute: () => root, path: "/$environmentId/$threadId" }),
      ]),
      history: createMemoryHistory({ initialEntries: ["/local/thread-0"] }),
      disableGlobalCatchBoundary: true,
    });
    vi.mocked(useThreadRunningTerminalIds).mockClear();
    await using screen = await render(
      <I18nProvider>
        <RouterProvider router={router} />
      </I18nProvider>,
      {
        // The sidebar needs real route params for each navigation.
        router: false,
      },
    );
    const row = (index: number) =>
      page.elementLocator(screen.container.querySelector(`[data-sidebar-row="${keys[index]}"]`)!);
    const unaffectedRowRenders = () =>
      vi.mocked(useThreadRunningTerminalIds).mock.calls.filter(([ref]) => {
        return ref.threadId === threads[2]!.id || ref.threadId === threads[3]!.id;
      }).length;
    await expect.element(row(0)).toHaveAttribute("aria-current", "page");
    const beforeSwitch = unaffectedRowRenders();
    expect(beforeSwitch).toBeGreaterThan(0);

    await userEvent.click(screen.getByText("Thread 1", { exact: true }));
    await expect.element(row(1)).toHaveAttribute("aria-current", "page");
    expect(unaffectedRowRenders() - beforeSwitch, "unaffected row renders").toBe(0);

    const modifier = isMacPlatform(navigator.platform) ? "Meta" : "Control";
    await userEvent.click(screen.getByText("Thread 3", { exact: true }), { modifiers: [modifier] });
    expect(useThreadSelectionStore.getState().selectedThreadKeys).toEqual(
      new Set([keys[1], keys[3]]),
    );
    expect(router.state.location.pathname).toBe("/local/thread-1");

    await act(() => selection.clearSelection());
    await userEvent.click(row(1).getByRole("button", { name: "Settle thread", exact: true }));
    expect(settle).toHaveBeenCalledExactlyOnceWith({
      environmentId: settledThread.environmentId,
      input: { threadId: settledThread.id },
    });
    await expect.element(row(2)).toHaveAttribute("aria-current", "page");
  });

  it("only re-renders the search results whose highlight changes", async () => {
    // Keep visibility subscriptions fixed while counting highlight-driven renders.
    using _observer = stubGlobal("IntersectionObserver", undefined);
    using stack = new DisposableStack();
    const activeProject = project("active");
    const threads = Array.from({ length: 6 }, (_, index) => threadShell(activeProject.id, index));
    vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    stack.defer(() => {
      vi.mocked(useNowMinute).mockReset();
      vi.mocked(useProjects).mockReset();
      vi.mocked(useQuietThreadShells).mockReset();
    });
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    using _timers = fakeTimers();
    const search = screen.getByRole("combobox", { name: "Search threads" });
    await userEvent.fill(search, "Threa");
    const results = screen
      .getByRole("listbox", { name: "Thread search results" })
      .getByRole("option");
    await expect.element(results).toHaveLength(6);
    await expect.element(results.nth(0)).toHaveAttribute("aria-selected", "true");
    // The message search debounce renders the sidebar once; polling assertions advance fake
    // timers, so finish it before counting.
    vi.advanceTimersByTime(1_000);
    const untouched = new Set(threads.slice(4).map((thread) => thread.id));
    const rendersOfUntouched = () =>
      vi
        .mocked(useThreadRunningTerminalIds)
        .mock.calls.filter(([ref]) => ref.threadId !== null && untouched.has(ref.threadId)).length;

    vi.mocked(useThreadRunningTerminalIds).mockClear();
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(results.nth(1)).toHaveAttribute("aria-selected", "true");
    // The first move renders the sidebar once, to lock the message order.
    vi.mocked(useQuietThreadShells).mockClear();
    await userEvent.hover(results.nth(2));
    await expect.element(results.nth(2)).toHaveAttribute("aria-selected", "true");
    expect(
      rendersOfUntouched(),
      "redundant search result renders while the highlight moved between other rows",
    ).toBe(0);

    await userEvent.keyboard("{ArrowDown}");
    await expect.element(results.nth(3)).toHaveAttribute("aria-selected", "true");
    expect(useQuietThreadShells, "sidebar renders while the highlight moved").toHaveBeenCalledTimes(
      0,
    );

    vi.mocked(useThreadRunningTerminalIds).mockClear();
    await userEvent.fill(search, "Thread");
    await expect.element(results.nth(0)).toHaveAttribute("aria-selected", "true");
    expect(rendersOfUntouched(), "redundant search result renders while typing").toBe(0);
  });
});

describe("sidebar settle sweep", () => {
  // regression: #53960 dragging off the Settle button into the chat pane settled every row the cursor's y crossed
  it("settles nothing when the press is released outside the sidebar", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarWorkingShelfEnabled: false });

    const activeProject = project("active");
    const threads = ["aa", "ba", "ca", "da"].map((activeOrderKey, index) => ({
      ...threadShell(activeProject.id, index),
      activeOrderKey,
    }));
    const keys = threads.map((thread) =>
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
    );
    stack.defer(() => {
      for (const key of keys) ThreadUndo.invalidate("settle", key);
    });
    const settle = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(
      new Set([activeProject.environmentId]),
    );
    vi.mocked(readEnvironmentServerConfigLoaded).mockReturnValue(true);
    vi.mocked(useOrchestrationCommand).mockReturnValue(settle);
    stack.defer(() => {
      vi.mocked(useProjects).mockReset();
      vi.mocked(useQuietThreadShells).mockReset();
      vi.mocked(useServerConfigEnvironmentIds).mockReset();
      vi.mocked(readEnvironmentServerConfigLoaded).mockReset();
      vi.mocked(useOrchestrationCommand).mockReset();
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { router: "/" },
    );
    const rowAt = (index: number) =>
      screen.container.querySelector<HTMLElement>(`[data-sidebar-row="${keys[index]}"]`)!;
    await expect.element(page.elementLocator(rowAt(3))).toBeInTheDocument();
    const button = rowAt(0).querySelector<HTMLElement>('button[aria-label="Settle thread"]')!;
    const start = button.getBoundingClientRect();
    const outsideX = rowAt(0).getBoundingClientRect().right + 400;
    const pointer = (type: string, x: number, y: number, buttons: number) =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        isPrimary: true,
        pointerId: 1,
        button: 0,
        buttons,
        clientX: x,
        clientY: y,
      });

    await act(() => {
      button.dispatchEvent(pointer("pointerdown", start.x + 4, start.y + 4, 1));
      document.dispatchEvent(pointer("pointermove", outsideX, start.y + 4, 1));
      const below = rowAt(2).getBoundingClientRect();
      document.dispatchEvent(pointer("pointermove", outsideX, below.y + 10, 1));
      document.dispatchEvent(pointer("pointerup", outsideX, below.y + 10, 0));
    });

    expect(settle).not.toHaveBeenCalled();
  });
});

describe("sidebar thread click", () => {
  // regression: #40715 macOS counts quick clicks on different rows, so the next row got detail 2 and was ignored
  it("opens another thread when the click arrives with a double-click count", async () => {
    const activeProject = project("active");
    const threads = [threadShell(activeProject.id, 0), threadShell(activeProject.id, 1)];
    const routeThreadRef: ScopedThreadRef = {
      environmentId: activeProject.environmentId,
      threadId: threads[0]!.id,
    };
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: {
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
      },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef,
    });
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { router: "/local/thread-0" },
    );
    const navigate = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);

    const openRow = screen.getByText("Thread 0").first().element();
    await act(() => {
      openRow.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, detail: 2 }),
      );
    });
    expect(navigate).not.toHaveBeenCalled();

    const row = screen.getByText("Thread 1").first().element();
    await act(() => {
      row.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 2 }));
    });

    expect(navigate).toHaveBeenCalledWith(
      expect.objectContaining({ params: expect.objectContaining({ threadId: "thread-1" }) }),
    );
  });
});

describe("sidebar settled pagination", () => {
  it("retries a failed page without revealing another one", async () => {
    // Threads below `loaded` are listed; a page past them fails while `failing` is set.
    let loaded = 0;
    let failing = false;
    const originalShelf = vi.mocked(shelfHooks.useOlderSettledShelf).getMockImplementation()!;
    using _shelf = vi.spyOn(shelfHooks, "useOlderSettledShelf").mockImplementation((input) => {
      const [, setVersion] = useState(0);
      if (!failing) loaded = Math.max(loaded, input.visibleCount);
      return {
        ...originalShelf(input),
        isListed: (thread) => Number(thread.id.split("-")[1]) < loaded,
        failed: input.visibleCount > loaded,
        retry: () => {
          if (input.visibleCount <= loaded) return;
          failing = false;
          setVersion((version) => version + 1);
        },
      };
    });
    const activeProject = project("active");
    const threads = Array.from({ length: 70 }, (_, index) =>
      makeThreadFixture({
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
        id: ThreadId.make(`settled-${String(index).padStart(2, "0")}`),
        title: `Settled thread ${index}`,
        settledOverride: "settled",
        settledAt: "2026-01-01T00:00:00.000Z",
      }),
    );
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(
      new Set([activeProject.environmentId]),
    );
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const settledRows = () => screen.container.querySelectorAll("[data-thread-item]").length;
    const moreButton = () =>
      screen.container.querySelector<HTMLButtonElement>('[data-sidebar-row="settled:more"]');
    await expect
      .element(screen.getByRole("button", { name: "Show 25 more", exact: true }))
      .toBeInTheDocument();
    expect(settledRows()).toBe(10);
    expect(moreButton()?.dataset.sidebarParent).toBe("section:settled");

    failing = true;
    await act(() => moreButton()!.click());
    const retryButton = screen.getByRole("button", {
      name: "Could not load older threads. Retry",
      exact: true,
    });
    await expect.element(retryButton).toBeInTheDocument();
    expect(settledRows()).toBe(10);
    await act(() => (retryButton.element() as HTMLButtonElement).click());
    await expect.poll(settledRows).toBe(35);
    const showLoaded = screen.getByRole("button", { name: "Show 25 more", exact: true });
    await expect.element(showLoaded).toBeInTheDocument();
    await userEvent.click(showLoaded);
    await expect.poll(settledRows).toBe(60);
  });

  // regression: #55393 one offline environment's failed page blocked revealing rows other environments already loaded
  it("reveals loaded rows while another environment's page has failed", async () => {
    const originalShelf = vi.mocked(shelfHooks.useOlderSettledShelf).getMockImplementation()!;
    using _shelf = vi.spyOn(shelfHooks, "useOlderSettledShelf").mockImplementation((input) => ({
      ...originalShelf(input),
      isListed: () => true,
      failed: true,
      retry: () => {},
    }));
    const activeProject = project("active");
    const threads = Array.from({ length: 70 }, (_, index) =>
      makeThreadFixture({
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
        id: ThreadId.make(`settled-${String(index).padStart(2, "0")}`),
        title: `Settled thread ${index}`,
        settledOverride: "settled",
        settledAt: "2026-01-01T00:00:00.000Z",
      }),
    );
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(
      new Set([activeProject.environmentId]),
    );
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const settledRows = () => screen.container.querySelectorAll("[data-thread-item]").length;
    const more = () =>
      screen.container.querySelector<HTMLButtonElement>('[data-sidebar-row="settled:more"]')!;
    await expect
      .element(screen.getByRole("button", { name: "Show 25 more", exact: true }))
      .toBeInTheDocument();
    await vi.waitFor(() => expect(more()).not.toBeNull());
    expect(settledRows()).toBe(10);

    await act(() => more().click());
    await expect.poll(settledRows).toBe(35);
    await userEvent.click(screen.getByRole("button", { name: "Show 25 more", exact: true }));
    await expect.poll(settledRows).toBe(60);
  });
});

describe("sidebar settled placement", () => {
  // regression: #57384 a settled thread showed in Active while its environment's config was missing
  it("keeps a settled thread in the Settled shelf while its environment's config has not loaded", async () => {
    const activeProject = project("active");
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([
      makeThreadFixture({
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
        id: ThreadId.make("settled-thread"),
        title: "Settled thread",
        settledOverride: "settled",
        settledAt: "2026-01-01T00:00:00.000Z",
      }),
    ]);
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(new Set());
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const settledRow = () =>
      screen.container.querySelector<HTMLElement>('[data-thread-item$="settled-thread"]');
    await expect.poll(settledRow).not.toBeNull();

    expect(settledRow()!.dataset.sidebarSection).toBe("settled");
    const sidebarRow = settledRow()!.querySelector<HTMLElement>("[data-sidebar-row]")!;
    expect(sidebarRow.dataset.sidebarParent).toBe("section:settled");
    expect(settledRow()!.dataset.sidebarNesting).toBe("shelf");
    expect(screen.container.querySelector('[data-sidebar-row^="shelf:"]')).toBeNull();
  });

  // regression: #61399 Settled rows drew the project icon after the layout hid it
  it("hides the project icon on a settled row when the layout hides it", async () => {
    const previousSettings = getClientSettings();
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      sidebarRowLayout: { hidden: ["projectIcon"] },
    });
    const activeProject = project("active");
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([
      makeThreadFixture({
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
        id: ThreadId.make("settled-thread"),
        title: "Settled thread",
        settledOverride: "settled",
        settledAt: "2026-01-01T00:00:00.000Z",
      }),
    ]);
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    await using _restore = {
      [Symbol.asyncDispose]: async () => __setClientSettingsForTests(previousSettings),
    };
    const settledRow = () =>
      screen.container.querySelector<HTMLElement>('[data-thread-item$="settled-thread"]');
    await expect.poll(settledRow).not.toBeNull();

    const sidebarRow = settledRow()!.querySelector<HTMLElement>("[data-sidebar-row]")!;
    expect(sidebarRow.dataset.sidebarParent).toBe("section:settled");
    expect(screen.container.querySelector('[data-sidebar-row^="shelf:"]')).toBeNull();
    expect(settledRow()!.querySelector('[data-slot="project-monogram"]')).toBeNull();
  });
});

describe("sidebar scheduled task indicator", () => {
  it("shows the automation icon before the time on scheduled sidebar rows only", async () => {
    await using _viewport = await useDesktopViewport();
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: false });
    const activeProject = project("scheduled");
    const thread = (id: string, overrides: Partial<Parameters<typeof makeThreadFixture>[0]> = {}) =>
      makeThreadFixture({
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
        id: ThreadId.make(id),
        title: id,
        ...overrides,
      });
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    stack.defer(() => vi.mocked(useProjects).mockRestore());
    vi.mocked(useQuietThreadShells).mockReturnValue([
      thread("scheduled-active", { scheduledTaskOrigin: true }),
      thread("plain-active"),
      thread("scheduled-settled", {
        scheduledTaskOrigin: true,
        settledOverride: "settled",
        settledAt: "2026-01-01T00:00:00.000Z",
      }),
      thread("plain-settled", {
        settledOverride: "settled",
        settledAt: "2026-01-01T00:00:00.000Z",
      }),
    ]);
    stack.defer(() => vi.mocked(useQuietThreadShells).mockRestore());
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(
      new Set([activeProject.environmentId]),
    );
    stack.defer(() => vi.mocked(useServerConfigEnvironmentIds).mockRestore());
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    stack.defer(() => vi.mocked(useThreadRouteTarget).mockRestore());
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: {
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
      },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });
    stack.defer(() => vi.mocked(useHandleNewThread).mockRestore());

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const item = (id: string) =>
      screen.container.querySelector<HTMLElement>(`[data-thread-item="local:${id}"]`);
    await expect.poll(() => item("scheduled-active")).not.toBeNull();
    await expect.poll(() => item("scheduled-settled")).not.toBeNull();

    expect(
      item("scheduled-active")!.querySelector('[data-testid="sidebar-row-card"]'),
    ).not.toBeNull();
    expect(
      item("scheduled-settled")!.querySelector('[data-testid="sidebar-row-slim"]'),
    ).not.toBeNull();

    const expectIndicatorBeforeTime = (row: Element, label: string) => {
      const icon = row.querySelector<HTMLElement>('[data-testid="scheduled-task-indicator"]');
      expect(icon, label).not.toBeNull();
      expect(icon!.getAttribute("aria-label"), label).toBe("Automation");
      const following = [...icon!.parentElement!.childNodes].find((node) => node !== icon);
      expect(following?.textContent?.trim(), label).not.toBe("");
      expect(
        icon!.compareDocumentPosition(following!) & Node.DOCUMENT_POSITION_FOLLOWING,
        label,
      ).not.toBe(0);
    };
    expectIndicatorBeforeTime(item("scheduled-active")!, "scheduled-active");
    expectIndicatorBeforeTime(item("scheduled-settled")!, "scheduled-settled");
    expect(
      item("plain-active")!.querySelector('[data-testid="scheduled-task-indicator"]'),
    ).toBeNull();
    expect(
      item("plain-settled")!.querySelector('[data-testid="scheduled-task-indicator"]'),
    ).toBeNull();

    const search = screen.getByRole("combobox", { name: "Search threads" });
    await userEvent.fill(search, "active");
    const results = screen.getByRole("listbox", { name: "Thread search results" });
    const scheduledResult = results.getByRole("option", { name: /scheduled-active/ });
    const plainResult = results.getByRole("option", { name: /plain-active/ });
    await expect.element(scheduledResult).toBeVisible();
    await expect.element(plainResult).toBeVisible();
    expectIndicatorBeforeTime(scheduledResult.element(), "scheduled-active search result");
    expect(
      plainResult.element().querySelector('[data-testid="scheduled-task-indicator"]'),
    ).toBeNull();
  });
});

describe("sidebar archived shelf", () => {
  it("places Archived below Settled and excludes archived threads from live search", async () => {
    using stack = new DisposableStack();
    const ui = useUiStateStore.getState();
    const drafts = useComposerDraftStore.getState();
    const previousArchived = { ...archivedThreadsState };
    stack.defer(() => {
      useUiStateStore.setState(ui, true);
      useComposerDraftStore.setState(drafts, true);
      archiveThreadsStateRestore(previousArchived);
      vi.mocked(useProjects).mockRestore();
      vi.mocked(useQuietThreadShells).mockRestore();
      vi.mocked(useServerConfigs).mockRestore();
      vi.mocked(useThreadRouteTarget).mockRestore();
      vi.mocked(useHandleNewThread).mockRestore();
    });
    useUiStateStore.setState({ sidebarProjectScopeKeys: [], sidebarExcludedEnvironmentIds: [] });

    const local = EnvironmentId.make("local");
    const activeProject = { ...project("active"), environmentId: local };
    const codex = ProviderInstanceId.make("codex");
    const activeThread = makeThreadFixture({
      environmentId: local,
      projectId: activeProject.id,
      id: ThreadId.make("active-thread"),
      title: "Active thread",
      providerInstanceId: codex,
      modelSelection: { instanceId: codex, model: "test-model" },
    });
    const settledThread = makeThreadFixture({
      environmentId: local,
      projectId: activeProject.id,
      id: ThreadId.make("settled-thread"),
      title: "Settled thread",
      providerInstanceId: codex,
      modelSelection: { instanceId: codex, model: "test-model" },
      settledOverride: "settled",
      settledAt: "2026-01-01T00:00:00.000Z",
    });
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([activeThread, settledThread]);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [
          local,
          {
            scratchWorkspaceRoot: null,
            shellThreadFamilies: false,
          } as unknown as EnvironmentServerConfig,
        ],
      ]),
    );
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: local, projectId: activeProject.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });
    archivedThreadsState.snapshots = [
      archivedSnapshotEntry({
        environmentId: local,
        projects: [archivedProjectSnapshot(activeProject)],
        threads: [
          archivedThreadSnapshot({
            id: "archived-thread",
            projectId: activeProject.id,
            providerInstanceId: codex,
            title: "Archived thread",
            archivedAt: "2026-12-20T10:00:00.000Z",
          }),
        ],
      }),
    ];
    archivedThreadsState.error = null;
    archivedThreadsState.isLoading = false;

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const container = screen.container;
    await expect.element(screen.getByText("Archived thread").first()).toBeVisible();

    const rowIds = [...container.querySelectorAll<HTMLElement>("[data-sidebar-row]")].map(
      (row) => row.dataset.sidebarRow ?? "",
    );
    expect(new Set(rowIds).size).toBe(rowIds.length);
    expect(rowIds.some((id) => id.startsWith("shelf:"))).toBe(false);
    expect(rowIds.filter((id) => id.startsWith("provider:"))).toEqual(["provider:local:codex"]);
    expect(rowIds.filter((id) => id.startsWith("folder:"))).toEqual([
      `folder:local:codex:local:${activeProject.workspaceRoot}`,
    ]);
    const indexes = {
      active: rowIds.indexOf("local:active-thread"),
      settledSection: rowIds.indexOf("section:settled"),
      settledThread: rowIds.indexOf("local:settled-thread"),
      archivedSection: rowIds.indexOf("section:archived"),
      archivedThread: rowIds.indexOf("archived:local:archived-thread"),
    };
    expect(Object.values(indexes).every((index) => index >= 0)).toBe(true);
    expect(indexes.active).toBeLessThan(indexes.settledSection);
    expect(indexes.settledSection).toBeLessThan(indexes.settledThread);
    expect(indexes.settledThread).toBeLessThan(indexes.archivedSection);
    expect(indexes.archivedSection).toBeLessThan(indexes.archivedThread);

    expect(
      container.querySelector<HTMLElement>(
        '[data-thread-item="local:settled-thread"] [data-sidebar-row]',
      )?.dataset.sidebarParent,
    ).toBe("section:settled");
    expect(
      container.querySelector<HTMLElement>('[data-testid="sidebar-archived-row"]')?.dataset
        .sidebarParent,
    ).toBe("section:archived");
    expect(
      container.querySelector<HTMLElement>('[data-testid="sidebar-archived-row"]')?.dataset
        .sidebarNesting,
    ).toBe("shelf");

    const search = screen.getByRole("combobox", { name: "Search threads" });
    await userEvent.type(search.element(), "archived-thread");
    await vi.waitFor(() => {
      const status = container.querySelector('[role="status"]');
      expect(status).not.toBeNull();
      expect(status?.textContent ?? "").not.toContain("Searching");
    });
    expect(container.querySelectorAll('[role="option"]')).toHaveLength(0);
    expect(container.querySelector('[data-testid="sidebar-archived-row"]')).toBeNull();
  });

  it("does not show the empty state for archived-only content or while archives initially load", async () => {
    using stack = new DisposableStack();
    const ui = useUiStateStore.getState();
    const drafts = useComposerDraftStore.getState();
    const previousArchived = { ...archivedThreadsState };
    stack.defer(() => {
      useUiStateStore.setState(ui, true);
      useComposerDraftStore.setState(drafts, true);
      archiveThreadsStateRestore(previousArchived);
      vi.mocked(useProjects).mockRestore();
      vi.mocked(useQuietThreadShells).mockRestore();
      vi.mocked(useServerConfigs).mockRestore();
      vi.mocked(useThreadRouteTarget).mockRestore();
      vi.mocked(useHandleNewThread).mockRestore();
    });
    useUiStateStore.setState({ sidebarProjectScopeKeys: [], sidebarExcludedEnvironmentIds: [] });

    const local = EnvironmentId.make("local");
    const activeProject = { ...project("active"), environmentId: local };
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([]);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [
          local,
          {
            scratchWorkspaceRoot: null,
            shellThreadFamilies: false,
          } as unknown as EnvironmentServerConfig,
        ],
      ]),
    );
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: local, projectId: activeProject.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });
    archivedThreadsState.snapshots = [
      archivedSnapshotEntry({
        environmentId: local,
        projects: [archivedProjectSnapshot(activeProject)],
        threads: [
          archivedThreadSnapshot({
            id: "only-archived",
            projectId: activeProject.id,
            title: "Only archived",
            archivedAt: "2026-12-20T10:00:00.000Z",
          }),
        ],
      }),
    ];
    archivedThreadsState.error = null;
    archivedThreadsState.isLoading = false;

    const renderSidebar = () => (
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>
    );
    await using screen = await render(renderSidebar());
    await expect.element(screen.getByTestId("sidebar-archived-section")).toBeVisible();
    expect(screen.container.textContent).not.toContain("No threads yet");

    archivedThreadsState.snapshots = [];
    archivedThreadsState.isLoading = true;
    await screen.rerender(renderSidebar());
    await vi.waitFor(() =>
      expect(screen.container.querySelector('[data-testid="sidebar-archived-section"]')).toBeNull(),
    );
    expect(screen.container.textContent).not.toContain("No threads yet");

    archivedThreadsState.isLoading = false;
    await screen.rerender(renderSidebar());
    await expect.element(screen.getByText("No threads yet")).toBeVisible();
  });

  it("isolates the working tree from the bottom shelves with independent scrolling", async () => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(1280, 700);
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };

    using stack = new DisposableStack();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());
    const ui = useUiStateStore.getState();
    const drafts = useComposerDraftStore.getState();
    const previousArchived = { ...archivedThreadsState };
    const previousSettings = getClientSettings();
    stack.defer(() => {
      useUiStateStore.setState(ui, true);
      useComposerDraftStore.setState(drafts, true);
      archiveThreadsStateRestore(previousArchived);
      __setClientSettingsForTests(previousSettings);
      vi.mocked(useProjects).mockRestore();
      vi.mocked(useQuietThreadShells).mockRestore();
      vi.mocked(useServerConfigs).mockRestore();
      vi.mocked(useThreadRouteTarget).mockRestore();
      vi.mocked(useHandleNewThread).mockRestore();
    });
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: false });
    useUiStateStore.setState({
      sidebarProjectScopeKeys: [],
      sidebarExcludedEnvironmentIds: [],
      projectExpandedById: {},
    });

    const local = EnvironmentId.make("local");
    const activeProject = { ...project("active"), environmentId: local };
    const codex = ProviderInstanceId.make("codex");
    const liveThreads = [
      ...Array.from({ length: 48 }, (_, index) =>
        makeThreadFixture({
          environmentId: local,
          projectId: activeProject.id,
          id: ThreadId.make(`active-${index}`),
          title: `Active thread ${index}`,
          providerInstanceId: codex,
          modelSelection: { instanceId: codex, model: "test-model" },
        }),
      ),
      ...Array.from({ length: 48 }, (_, index) =>
        makeThreadFixture({
          environmentId: local,
          projectId: activeProject.id,
          id: ThreadId.make(`settled-${index}`),
          title: `Settled thread ${index}`,
          providerInstanceId: codex,
          modelSelection: { instanceId: codex, model: "test-model" },
          settledOverride: "settled",
          settledAt: "2026-01-01T00:00:00.000Z",
        }),
      ),
    ];
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(liveThreads);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [
          local,
          {
            scratchWorkspaceRoot: null,
            shellThreadFamilies: false,
          } as unknown as EnvironmentServerConfig,
        ],
      ]),
    );
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: local, projectId: activeProject.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });
    archivedThreadsState.snapshots = [
      archivedSnapshotEntry({
        environmentId: local,
        projects: [archivedProjectSnapshot(activeProject)],
        threads: Array.from({ length: 12 }, (_, index) =>
          archivedThreadSnapshot({
            id: `archived-${index}`,
            projectId: activeProject.id,
            providerInstanceId: codex,
            title: `Archived thread ${index}`,
            archivedAt: `2026-12-20T${String(index + 1).padStart(2, "0")}:00:00.000Z`,
          }),
        ),
      }),
    ];
    archivedThreadsState.error = null;
    archivedThreadsState.isLoading = false;

    await using screen = await render(
      <SidebarProvider style={{ height: 700, minHeight: 0 }}>
        <div className="flex h-full w-full min-w-0 flex-col">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );
    const container = screen.container;
    await expect.element(screen.getByTestId("sidebar-archived-section")).toBeVisible();

    const worktreeRoot = () => container.querySelector<HTMLElement>("[data-sidebar-worktree]")!;
    const shelvesRoot = () => container.querySelector<HTMLElement>("[data-sidebar-shelves]")!;
    const showMoreButton = (root: HTMLElement) =>
      [...root.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
        /^Show \d+ more$/.test(button.textContent?.trim() ?? ""),
      );
    const worktreeMore = showMoreButton(worktreeRoot());
    const shelvesMore = showMoreButton(shelvesRoot());
    expect(worktreeMore).toBeDefined();
    expect(shelvesMore).toBeDefined();
    await act(() => worktreeMore!.click());
    await act(() => shelvesMore!.click());

    const worktree = worktreeRoot();
    const shelves = shelvesRoot();
    const tree = container.querySelector<HTMLElement>("[data-sidebar-tree]")!;
    const worktreeViewport = worktree.querySelector<HTMLElement>(
      '[data-slot="scroll-area-viewport"]',
    )!;
    const shelfViewport = shelves.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
    expect(worktreeViewport).not.toBe(shelfViewport);
    expect(
      container
        .querySelector('[data-sidebar-row="local:active-0"]')
        ?.closest("[data-sidebar-shelves]"),
    ).toBeNull();
    expect(
      container
        .querySelector('[data-sidebar-row="section:settled"]')
        ?.closest("[data-sidebar-shelves]"),
    ).not.toBeNull();
    expect(
      container
        .querySelector('[data-testid="sidebar-archived-section"]')
        ?.closest("[data-sidebar-shelves]"),
    ).not.toBeNull();

    await vi.waitFor(() => {
      expect(worktreeViewport.scrollHeight).toBeGreaterThan(worktreeViewport.clientHeight);
      expect(shelfViewport.scrollHeight).toBeGreaterThan(shelfViewport.clientHeight);
    });
    const treeRect = tree.getBoundingClientRect();
    const shelvesRect = shelves.getBoundingClientRect();
    expect(shelvesRect.height).toBeLessThanOrEqual(
      Math.min(window.innerHeight * 0.45, 22 * 16) + 1,
    );
    expect(Math.abs(shelvesRect.bottom - treeRect.bottom)).toBeLessThanOrEqual(1);
    expect(shelvesRect.top).toBeGreaterThan(treeRect.top);

    const initialShelfTop = shelfViewport.getBoundingClientRect().top;
    worktreeViewport.scrollTop = worktreeViewport.scrollHeight;
    expect(worktreeViewport.scrollTop).toBeGreaterThan(0);
    expect(shelfViewport.scrollTop).toBe(0);
    expect(shelfViewport.getBoundingClientRect().top).toBeCloseTo(initialShelfTop, 1);

    const worktreeScrollTop = worktreeViewport.scrollTop;
    shelfViewport.scrollTop = shelfViewport.scrollHeight;
    expect(shelfViewport.scrollTop).toBeGreaterThan(0);
    expect(worktreeViewport.scrollTop).toBe(worktreeScrollTop);
    expect(shelfViewport.getBoundingClientRect().top).toBeCloseTo(initialShelfTop, 1);
  });
});

function archiveThreadsStateRestore(previous: {
  readonly snapshots: ReadonlyArray<ArchivedSnapshotEntry>;
  readonly error: string | null;
  readonly isLoading: boolean;
}) {
  archivedThreadsState.snapshots = previous.snapshots;
  archivedThreadsState.error = previous.error;
  archivedThreadsState.isLoading = previous.isLoading;
}

async function useDesktopViewport() {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 800);
  return { [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height) };
}

/** Elements that poke out of the card, which would paint over the card next to it. */
function overflowingParts(card: HTMLElement) {
  const box = card.getBoundingClientRect();
  return [...card.querySelectorAll<HTMLElement>("*")].flatMap((node) => {
    const rect = node.getBoundingClientRect();
    const past = Math.max(
      rect.right - box.right,
      box.left - rect.left,
      rect.bottom - box.bottom,
      box.top - rect.top,
    );
    return rect.width > 0 && rect.height > 0 && past > 0.5
      ? [`${Math.round(past)}px ${node.outerHTML.slice(0, 60)}`]
      : [];
  });
}

describe("sidebar thread card layout", () => {
  const states = ["plain", "long", "linked", "working", "pinned"] as const;
  const RUNNING_TERMINALS = ["term-1"];
  // Heights per thread state, in the order above, including the li's py-0.5.
  it.each([
    { name: "default", layout: {}, heights: [58, 58, 58, 58, 58] },
    // Heights are measured back at the 16px default, so the card must scale with its contents.
    {
      name: "default, 20px interface font",
      layout: {},
      fontSize: 20,
      heights: [58, 58, 58, 58, 58],
    },
    {
      name: "everything on one line",
      layout: {
        top: [
          "projectIcon",
          "projectName",
          "title",
          "branch",
          "terminals",
          "pullRequest",
          "issues",
          "agents",
          "spacer",
          "time",
        ],
        middle: [],
        bottom: [],
        hidden: ["environment"],
      },
      heights: [40, 40, 40, 40, 40],
      showsEnvironment: false,
    },
    {
      name: "fixed height",
      layout: {
        top: ["projectIcon", "projectName", "spacer"],
        middle: ["title"],
        bottom: ["branch", "spacer", "agents"],
        // An older layout that kept only one line still means a fixed height.
        keep: ["bottom"],
      },
      heights: [58, 58, 58, 58, 58],
    },
    {
      // A kept line with nothing on it still folds.
      name: "fixed height, title on top, empty middle",
      layout: {
        top: ["projectIcon", "title", "time"],
        middle: [],
        bottom: ["branch", "spacer", "pullRequest", "agents"],
        hidden: ["projectName", "terminals", "issues"],
        keep: ["middle", "bottom"],
      },
      heights: [58, 58, 58, 58, 58],
    },
    {
      name: "fixed height with only the title",
      layout: {
        top: [],
        middle: ["title"],
        bottom: [],
        hidden: [
          "projectIcon",
          "projectName",
          "branch",
          "agents",
          "environment",
          "terminals",
          "subagents",
          "pullRequest",
          "issues",
        ],
        keep: ["middle", "bottom"],
      },
      heights: [40, 40, 40, 40, 40],
      showsEnvironment: false,
    },
    {
      name: "fixed height with only agents under the title",
      layout: {
        top: ["projectIcon", "projectName"],
        middle: ["title"],
        bottom: ["spacer", "agents"],
        hidden: ["branch", "terminals", "pullRequest", "issues", "time"],
        keep: ["middle", "bottom"],
      },
      heights: [58, 58, 58, 58, 58],
    },
    {
      // The time keeps a sparse card's last line, so that line never folds.
      name: "time on the bottom line",
      layout: {
        top: ["projectIcon", "projectName"],
        middle: ["title"],
        bottom: ["branch", "spacer", "time"],
      },
      heights: [58, 58, 58, 58, 58],
      timeLine: "bottom" as const,
      timeInTopSlot: false,
    },
    {
      // Under Fit, only the long title takes a second line; the hint stays at one line.
      name: "title wrapping onto two lines",
      layout: { middle: ["title:wrap"] },
      heights: [78, 78, 78, 78, 78],
      reserved: [78, 78, 78, 78, 78],
    },
    {
      // Same height reserves the second line on every card.
      name: "title wrapping, same height",
      layout: { middle: ["title:wrap"], keep: ["middle", "bottom"] },
      heights: [78, 78, 78, 78, 78],
    },
    {
      // On the top line hover controls narrow the title, so it reserves both lines to not jump.
      name: "title wrapping on the top line",
      layout: {
        top: ["projectIcon", "title:wrap", "time"],
        middle: [],
        bottom: ["environment:wide", "spacer", "pullRequest", "agents"],
        hidden: ["projectName"],
      },
      heights: [78, 78, 78, 78, 78],
    },
    {
      // With the time hidden, a status still shows, at the end of the top line.
      name: "time hidden",
      layout: {
        top: ["projectIcon", "projectName", "spacer"],
        middle: ["title"],
        bottom: ["branch", "spacer", "terminals", "pullRequest", "issues", "agents"],
        hidden: ["time"],
      },
      heights: [58, 58, 58, 58, 58],
    },
    {
      // A time that ends the top line sits in the status slot, even after agents fold into it.
      name: "title on top, agents folding into its line",
      layout: {
        top: ["projectIcon", "title", "time"],
        middle: [],
        bottom: ["branch", "agents"],
        hidden: ["projectName", "terminals", "pullRequest", "issues", "environment"],
      },
      heights: [40, 58, 58, 58, 58],
      showsEnvironment: false,
    },
    {
      name: "compact forms",
      layout: {
        top: ["projectIcon", "projectName", "branch:compact", "spacer", "time"],
        middle: ["title", "environment:compact"],
        bottom: ["terminals", "pullRequest", "issues", "spacer", "agents"],
      },
      heights: [64, 64, 82, 64, 64],
    },
    {
      name: "empty middle, title on the bottom line",
      layout: {
        top: ["projectIcon", "projectName", "spacer", "time"],
        middle: [],
        bottom: ["title", "branch", "pullRequest", "issues", "agents"],
      },
      heights: [58, 58, 58, 58, 58],
    },
    // Threads on two machines show the environment; the long thread lives on the second one.
    {
      name: "two environments, wide environment on the bottom line",
      layout: {
        top: ["projectIcon", "projectName", "spacer", "time"],
        middle: ["title"],
        bottom: ["environment:wide", "branch", "spacer", "pullRequest", "issues", "agents"],
      },
      heights: [58, 58, 58, 58, 58],
      environments: 2,
    },
    {
      name: "two environments, wide environment crowding the title's line",
      layout: {
        top: ["projectIcon", "title", "environment:wide", "spacer", "time"],
        middle: [],
        bottom: ["branch", "spacer", "pullRequest", "agents"],
      },
      heights: [40, 58, 58, 58, 58],
      environments: 2,
    },
  ])("$name: every card fits the height it reserves", async (row) => {
    const { layout, heights } = row;
    const environments = "environments" in row ? row.environments : 1;
    const scale = ("fontSize" in row ? row.fontSize : 16) / 16;
    await using _viewport = await useDesktopViewport();
    using stack = new DisposableStack();
    const root = document.documentElement;
    const previousFontSize = root.style.fontSize;
    root.style.fontSize = `${16 * scale}px`;
    stack.defer(() => {
      root.style.fontSize = previousFontSize;
    });
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarRowLayout: layout });
    const shortProject = project("web");
    const longName = "a-project-name-long-enough-to-crowd-any-line-it-is-placed-on";
    const remoteId = EnvironmentId.make("remote");
    const remoteLabel = "Studio Mac mini in the back office";
    const longProject = {
      ...project("long"),
      title: longName,
      ...(environments === 2 && { environmentId: remoteId }),
    };
    const environmentId = shortProject.environmentId;
    vi.mocked(useEnvironmentIdentities).mockReturnValue([
      { environmentId, label: "This Mac" },
      ...(environments === 2 ? [{ environmentId: remoteId, label: remoteLabel }] : []),
    ]);
    stack.defer(() => vi.mocked(useEnvironmentIdentities).mockRestore());
    const thread = (state: (typeof states)[number]) =>
      makeThreadFixture({
        environmentId: state === "long" ? longProject.environmentId : environmentId,
        id: ThreadId.make(`thread-${state}`),
        projectId: state === "long" ? longProject.id : shortProject.id,
        title:
          state === "long"
            ? "A thread title long enough that it can never fit on one sidebar line at all"
            : `Thread ${state}`,
        branch:
          state === "long"
            ? "feature/a-branch-name-long-enough-to-crowd-the-line-it-sits-on-too"
            : state === "plain"
              ? null
              : "fix/login",
        pinnedAt: state === "pinned" ? "2026-01-01T00:00:00.000Z" : null,
        ...(state === "working" && {
          runtime: {
            status: "running" as const,
            activeRunId: null,
            providerInstanceId: ProviderInstanceId.make("codex"),
            providerName: "Codex",
            lastError: null,
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        }),
        ...(state === "linked" && {
          pullRequests: [
            {
              host: "github.com",
              repository: "pingdotgg/t3code",
              number: 4242,
              url: "https://github.com/pingdotgg/t3code/pull/4242",
              source: "manual" as const,
              linkedAt: "2026-01-01T00:00:00.000Z",
              snapshot: null,
              stack: null,
            },
          ],
          issues: [
            {
              tracker: IssueTrackerKind.make("linear"),
              host: "linear.app",
              scope: "example",
              key: "ABCDE-1234",
              projectId: shortProject.id,
              url: "https://linear.app/example/issue/ABCDE-1234",
              source: "manual" as const,
              linkedAt: "2026-01-01T00:00:00.000Z",
              displayKey: "ABCDE-1234",
              title: "Login redirect loops",
            },
          ],
        }),
      });
    vi.mocked(useThreadRunningTerminalIds).mockImplementation(({ threadId }) =>
      threadId === ThreadId.make("thread-linked") ? RUNNING_TERMINALS : [],
    );
    stack.defer(() => vi.mocked(useThreadRunningTerminalIds).mockRestore());
    // A server config is what lets rows show linked pull requests and issues.
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(new Set([environmentId, remoteId]));
    vi.mocked(useProjects).mockReturnValue([shortProject, longProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(states.map(thread));
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId, projectId: shortProject.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });
    await using screen = await render(
      <SidebarProvider>
        {/* The app sidebar's width, so crowded lines have to fit it. */}
        <div className="flex w-64 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );
    for (const state of states) {
      await expect.element(screen.getByText(thread(state).title).first()).toBeVisible();
    }
    if (!("hidden" in layout && layout.hidden.includes("pullRequest"))) {
      await expect.element(screen.getByRole("link", { name: /PR #4242/ })).toBeInTheDocument();
    }
    for (const [index, state] of states.entries()) {
      const item = screen.container.querySelector<HTMLElement>(
        `[data-thread-item$="thread-${state}"]`,
      )!;
      const card = item.querySelector<HTMLElement>("[data-testid=sidebar-row-card] > div")!;
      const reserved =
        Number.parseFloat(getComputedStyle(item).containIntrinsicSize.replace("auto ", "")) / scale;
      expect(Math.round(item.getBoundingClientRect().height / scale), state).toBe(heights[index]);
      expect(reserved + 4, `${state} reserved`).toBe(
        ("reserved" in row ? row.reserved : heights)[index],
      );
      expect(overflowingParts(card), state).toEqual([]);
      const issueKey = card.querySelector<HTMLElement>(
        '[aria-label^="Issue ABCDE-1234"] span > span',
      );
      if (issueKey) {
        const button = issueKey.closest("button")!;
        const siblings = [...button.parentElement!.children].filter((child) => child !== button);
        // Past its old 64px cap (78px with the icon) the key takes only room the line's other
        // text leaves over.
        const grown = button.getBoundingClientRect().width / scale - 78;
        const clippedText = siblings.filter(
          (child) =>
            child.classList.contains("basis-0") &&
            [child, ...child.querySelectorAll("*")].some(
              (node) => node.scrollWidth > node.clientWidth,
            ),
        );
        if (clippedText.length > 0)
          expect(grown, `${state}: issue key took a label's room`).toBeLessThan(1.5);
        // And it is clipped only when it got at least the spacers' share of that room.
        if (issueKey.scrollWidth > issueKey.clientWidth) {
          const freeRoom = siblings
            .filter((child) => child.classList.contains("flex-1"))
            .reduce((sum, child) => sum + child.getBoundingClientRect().width / scale, 0);
          expect(freeRoom, `${state}: issue key clipped beside free room`).toBeLessThanOrEqual(
            Math.max(grown, 0) + 1,
          );
        }
      }
      const timeInTopSlot = "timeInTopSlot" in row ? row.timeInTopSlot : true;
      const topContent = card.querySelector<HTMLElement>(
        ":scope > div:first-child > div:first-child",
      )!;
      if (timeInTopSlot) {
        expect(
          topContent.querySelector('[class~="shrink-[0.01]"]'),
          `${state}: time outside the status slot`,
        ).toBeNull();
      } else {
        expect(
          topContent.querySelector('[class~="shrink-[0.01]"]'),
          `${state}: top line time`,
        ).toBeNull();
        expect(
          card.querySelector(':scope > div:last-child [class~="shrink-[0.01]"]'),
          `${state}: inline time on the bottom line`,
        ).not.toBeNull();
      }
      if (state === "working") {
        // The status takes the time's place: on its line, or the top line when the time is hidden.
        const timeLine = "timeLine" in row ? row.timeLine : "top";
        const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
        let working: Node | null = null;
        while (working === null && walker.nextNode()) {
          if (walker.currentNode.textContent === "Working") working = walker.currentNode;
        }
        const lines = [...card.children];
        const statusLine = lines.findIndex((line) => line.contains(working));
        expect(statusLine, "working: line holding the status").toBe(
          timeLine === "top" ? 0 : lines.length - 1,
        );
      }
      // The environment shows wherever the layout places it, as on main, even with one machine.
      const placesEnvironment = "showsEnvironment" in row ? row.showsEnvironment : true;
      const environmentLabel = state === "long" && environments === 2 ? remoteLabel : "This Mac";
      const showsEnvironment =
        card.querySelector(`[aria-label="${environmentLabel}"]`) !== null ||
        card.textContent?.includes(environmentLabel) === true;
      expect(showsEnvironment, `${state}: environment shown`).toBe(placesEnvironment);
      const title = screen.getByText(thread(state).title, { exact: true }).first().element();
      expect(title.getBoundingClientRect().width, state).toBeGreaterThan(0);
      // Hover swaps the status label for the row's controls.
      await userEvent.hover(card);
      expect(overflowingParts(card), `${state} hovered`).toEqual([]);
    }
  });

  it("shows the running subagents badge on a Working thread with no pending background tasks", async () => {
    await using _viewport = await useDesktopViewport();
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    const proj = project("t3code");
    const workingWithSubagents = makeThreadFixture({
      environmentId: proj.environmentId,
      id: ThreadId.make("thread-working-subagents"),
      projectId: proj.id,
      title: "J: Three-Tier Telemetry Privacy Audit",
      runtime: {
        status: "running",
        activeRunId: RunId.make("run-active"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: "codex",
        lastError: null,
        updatedAt: "2026-06-20T00:05:00.000Z",
      },
      latestRun: {
        runId: RunId.make("run-active"),
        status: "running",
        requestedAt: "2026-06-20T00:00:00.000Z",
        startedAt: "2026-06-20T00:00:00.000Z",
        completedAt: null,
        assistantMessageId: null,
      },
      pendingBackgroundTasks: [],
      runningSubagentCount: 4,
    });
    const workingWithoutSubagents = makeThreadFixture({
      environmentId: proj.environmentId,
      id: ThreadId.make("thread-working-solo"),
      projectId: proj.id,
      title: "Solo working thread",
      runtime: {
        status: "running",
        activeRunId: RunId.make("run-solo"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: "codex",
        lastError: null,
        updatedAt: "2026-06-20T00:05:00.000Z",
      },
      latestRun: {
        runId: RunId.make("run-solo"),
        status: "running",
        requestedAt: "2026-06-20T00:00:00.000Z",
        startedAt: "2026-06-20T00:00:00.000Z",
        completedAt: null,
        assistantMessageId: null,
      },
      pendingBackgroundTasks: [],
    });

    vi.mocked(useProjects).mockReturnValue([proj]);
    vi.mocked(useQuietThreadShells).mockReturnValue([
      workingWithSubagents,
      workingWithoutSubagents,
    ]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: proj.environmentId, projectId: proj.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });

    await using screen = await render(
      <SidebarProvider>
        <div className="flex w-64 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );

    await expect.element(screen.getByText(workingWithSubagents.title)).toBeVisible();
    await expect.element(screen.getByText(workingWithoutSubagents.title)).toBeVisible();

    const withBadgeRow = screen.container.querySelector<HTMLElement>(
      '[data-thread-item$="thread-working-subagents"]',
    )!;
    const withoutBadgeRow = screen.container.querySelector<HTMLElement>(
      '[data-thread-item$="thread-working-solo"]',
    )!;

    const badge = withBadgeRow.querySelector('[role="img"][aria-label="4 subagents running"]');
    expect(badge).not.toBeNull();
    expect(badge?.textContent).toBe("4");
    expect(withoutBadgeRow.querySelector('[role="img"][aria-label*="subagent"]')).toBeNull();
  });
});

describe("sidebar thread group collapse", () => {
  // regression: #51884 toggling a group in Snoozed collapsed the same group in Active above it
  it("expands a group in Snoozed without collapsing it in Active", async () => {
    using stack = new DisposableStack();
    const previous = window.localStorage.getItem("t3code:sidebar:collapsed-groups");
    stack.defer(() =>
      previous === null
        ? window.localStorage.removeItem("t3code:sidebar:collapsed-groups")
        : window.localStorage.setItem("t3code:sidebar:collapsed-groups", previous),
    );
    window.localStorage.removeItem("t3code:sidebar:collapsed-groups");

    const proj = project("t3code");
    const group = { id: "shared-group", name: "Shared Group" };
    const thread = (id: string, snoozed: boolean) =>
      makeThreadFixture({
        environmentId: proj.environmentId,
        id: ThreadId.make(id),
        projectId: proj.id,
        title: id,
        group,
        ...(snoozed
          ? { snoozedAt: "2026-01-01T00:00:00.000Z", snoozedUntil: "2099-01-01T00:00:00.000Z" }
          : {}),
      });

    vi.mocked(useProjects).mockReturnValue([proj]);
    vi.mocked(useQuietThreadShells).mockReturnValue([
      thread("active-1", false),
      thread("active-2", false),
      thread("snoozed-1", true),
      thread("snoozed-2", true),
    ]);
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(new Set([proj.environmentId]));
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: proj.environmentId, projectId: proj.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });

    await using screen = await render(
      <SidebarProvider>
        <div className="flex w-64 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );

    const heading = (section: string) =>
      screen.container.querySelector<HTMLButtonElement>(
        `button[data-sidebar-row$=":group:${section}:shared-group"]`,
      )!;
    await expect.element(heading("snoozed")).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(heading("snoozed"));
    await expect.element(heading("snoozed")).toHaveAttribute("aria-expanded", "true");
    expect(heading("active").getAttribute("aria-expanded")).toBe("true");
  });
});

describe("sidebar thread group rows", () => {
  // regression: #62559 grouped rows drew the project icon after the layout hid it
  it("hides the project icon on a grouped row when the layout hides it", async () => {
    const previousSettings = getClientSettings();
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      sidebarRowLayout: { hidden: ["projectIcon"] },
    });
    await using _restore = {
      [Symbol.asyncDispose]: async () => __setClientSettingsForTests(previousSettings),
    };
    const activeProject = project("active");
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([
      makeThreadFixture({
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
        id: ThreadId.make("grouped-thread"),
        title: "Grouped thread",
        group: { id: "icon-group", name: "Icon group" },
      }),
    ]);
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(
      new Set([activeProject.environmentId]),
    );
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const groupedRow = () =>
      screen.container.querySelector<HTMLElement>('[data-testid="sidebar-row-outline"]');
    await expect.poll(groupedRow).not.toBeNull();

    expect(groupedRow()!.querySelector('[data-slot="project-monogram"]')).toBeNull();
  });
});

describe("sidebar thread hover card", () => {
  it("lays a right-to-left machine name out right to left", async () => {
    using stack = new DisposableStack();
    const activeProject = project("active");
    const machineName = "حاسوب المكتب الرئيسي في الطابق الثاني";
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([threadShell(activeProject.id, 0)]);
    vi.mocked(useEnvironmentIdentities).mockReturnValue([
      { environmentId: activeProject.environmentId, label: machineName },
    ]);
    stack.defer(() => vi.mocked(useEnvironmentIdentities).mockRestore());
    await using screen = await render(
      <SharedTooltipProvider>
        <SidebarProvider>
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </SidebarProvider>
      </SharedTooltipProvider>,
    );

    await userEvent.hover(screen.getByText("Thread 0").first());

    const cardLine = () =>
      Array.from(document.querySelectorAll('[data-slot="tooltip-popup"] .truncate')).find(
        (element) => element.textContent === machineName,
      );
    await expect.poll(() => cardLine()?.getAttribute("dir")).toBe("rtl");
  });
});

describe("sidebar thread project name", () => {
  // regression: #57096 a thread in a repository's subfolder project showed the repository's name
  it("names a subfolder project, not its repository group, on the thread row", async () => {
    const repositoryIdentity = {
      canonicalKey: "github.com/example-org/demo-repo",
      locator: {
        source: "git-remote" as const,
        remoteName: "origin",
        remoteUrl: "https://github.com/example-org/demo-repo.git",
      },
      provider: SourceControlProviderKind.make("github"),
      owner: "example-org",
      name: "demo-repo",
      displayName: "example-org/demo-repo",
      rootPath: "/projects/demo-repo",
    };
    const root = {
      ...project("demo-repo"),
      workspaceRoot: "/projects/demo-repo",
      repositoryIdentity,
    };
    const storefront = {
      ...project("storefront"),
      workspaceRoot: "/projects/demo-repo/apps/storefront",
      repositoryIdentity,
    };
    vi.mocked(useProjects).mockReturnValue([root, storefront]);
    vi.mocked(useQuietThreadShells).mockReturnValue([threadShell(storefront.id, 0)]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );

    await expect.element(screen.getByText("Thread 0").first()).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Thread 0, storefront" }))
      .toBeInTheDocument();
  });
});

describe("sidebar provider and directory grouping", () => {
  const resetSidebarState = (stack: DisposableStack) => {
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      boringSidebarEnabled: false,
      sidebarProjectSortOrder: "manual",
    });
    const ui = useUiStateStore.getState();
    stack.defer(() => useUiStateStore.setState(ui, true));
    useUiStateStore.setState({ projectExpandedById: {} });
  };
  const resetCollapseStorage = (stack: DisposableStack) => {
    const previous = [
      [
        "t3code:sidebar:collapsed-groups",
        window.localStorage.getItem("t3code:sidebar:collapsed-groups"),
      ],
      [
        "t3code:sidebar:collapsed-providers",
        window.localStorage.getItem("t3code:sidebar:collapsed-providers"),
      ],
    ] as const;
    for (const [key] of previous) window.localStorage.removeItem(key);
    stack.defer(() => {
      for (const [key, value] of previous) {
        if (value === null) window.localStorage.removeItem(key);
        else window.localStorage.setItem(key, value);
      }
    });
  };
  it("groups active threads by provider, then project folder, and omits empty folders", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      boringSidebarEnabled: false,
      sidebarProjectSortOrder: "manual",
    });
    const alpha = project("alpha");
    const beta = project("beta");
    const codex = ProviderInstanceId.make("codex");
    const claude = ProviderInstanceId.make("claude");
    const thread = (id: string, target: Project, instanceId: ProviderInstanceId) =>
      makeThreadFixture({
        environmentId: target.environmentId,
        id: ThreadId.make(id),
        projectId: target.id,
        title: id,
        providerInstanceId: instanceId,
        modelSelection: { instanceId, model: "test-model" },
      });
    vi.mocked(useProjects).mockReturnValue([alpha, beta]);
    vi.mocked(useQuietThreadShells).mockReturnValue([
      thread("a-codex-alpha", alpha, codex),
      thread("b-codex-beta", beta, codex),
      thread("c-claude-alpha", alpha, claude),
    ]);
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(new Set([alpha.environmentId]));
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: alpha.environmentId, projectId: alpha.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });

    await using screen = await render(
      <SidebarProvider>
        <div className="flex w-64 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );

    await expect.element(screen.getByText("a-codex-alpha").first()).toBeVisible();
    const container = screen.container;
    const providerRows = [
      ...container.querySelectorAll<HTMLElement>('[data-testid="sidebar-provider-group"]'),
    ];
    expect(providerRows.map((row) => row.dataset.providerGroup)).toEqual([
      "local:codex",
      "local:claude",
    ]);
    const ordered = [
      ...container.querySelectorAll<HTMLElement>(
        '[data-testid="sidebar-provider-group"] [data-sidebar-row], ' +
          '[data-testid="sidebar-project-folder"] [data-sidebar-row], ' +
          "[data-thread-item] [data-sidebar-row]",
      ),
    ].map((row) => row.dataset.sidebarRow);
    expect(ordered).toHaveLength(8);
    expect(ordered[0]).toBe("provider:local:codex");
    expect(ordered[1]).toMatch(/^folder:local:codex:/);
    expect(ordered[2]).toBe("local:a-codex-alpha");
    expect(ordered[3]).toMatch(/^folder:local:codex:/);
    expect(ordered[4]).toBe("local:b-codex-beta");
    expect(ordered[5]).toBe("provider:local:claude");
    expect(ordered[6]).toMatch(/^folder:local:claude:/);
    expect(ordered[7]).toBe("local:c-claude-alpha");

    const folderButtons = [
      ...container.querySelectorAll<HTMLElement>(
        '[data-testid="sidebar-project-folder"] [data-sidebar-row]',
      ),
    ];
    expect(folderButtons).toHaveLength(3);
    expect(folderButtons.map((row) => row.dataset.projectFolder)).toEqual([
      `local:${alpha.workspaceRoot}`,
      `local:${beta.workspaceRoot}`,
      `local:${alpha.workspaceRoot}`,
    ]);
    expect(folderButtons.map((row) => row.dataset.sidebarParent)).toEqual([
      "provider:local:codex",
      "provider:local:codex",
      "provider:local:claude",
    ]);
    expect(folderButtons.map((row) => row.dataset.folderProvider)).toEqual([
      "local:codex",
      "local:codex",
      "local:claude",
    ]);
    expect(
      folderButtons.some(
        (row) =>
          row.dataset.folderProvider === "local:claude" &&
          row.dataset.projectFolder === `local:${beta.workspaceRoot}`,
      ),
    ).toBe(false);
    expect(folderButtons[0]?.dataset.projectFolder).toBe(folderButtons[2]?.dataset.projectFolder);
    expect(folderButtons[0]?.dataset.sidebarRow).not.toBe(folderButtons[2]?.dataset.sidebarRow);

    const folderItems = [
      ...container.querySelectorAll<HTMLElement>('[data-testid="sidebar-project-folder"]'),
    ];
    expect(providerRows.map((row) => row.dataset.sidebarNesting)).toEqual([undefined, undefined]);
    expect(folderItems.map((item) => item.dataset.sidebarNesting)).toEqual([
      "provider",
      "provider",
      "provider",
    ]);
    expect(folderItems[0]?.className).toContain("mx-3");
    const providerButtonClass = providerRows[0]?.querySelector("button")?.className ?? "";
    const folderButtonClass = folderItems[0]?.querySelector("button")?.className ?? "";
    expect(providerButtonClass).toContain("rounded-xl");
    expect(providerButtonClass).toContain("border-sidebar-border");
    expect(providerButtonClass).toContain("shadow-sm");
    expect(folderButtonClass).toContain("rounded-lg");
    expect(folderButtonClass).toContain("border-sidebar-foreground/10");
    expect(folderButtonClass).toContain("bg-sidebar-control-surface/60");
    expect(folderButtonClass).toContain("shadow-none");
    expect(folderButtonClass).not.toContain("shadow-sm");

    const threadRows = [...container.querySelectorAll<HTMLElement>("[data-thread-item]")];
    expect(threadRows).toHaveLength(3);
    for (const row of threadRows) {
      expect(row.querySelector('[data-testid="sidebar-row-card"]')).not.toBeNull();
    }
    expect(threadRows.map((row) => row.dataset.sidebarNesting)).toEqual([
      "folder",
      "folder",
      "folder",
    ]);
    expect(threadRows[0]?.className).toContain("ps-5");
    expect(threadRows[0]?.className).toContain("after:start-[1.125rem]");
    expect(
      threadRows.map(
        (row) => row.querySelector<HTMLElement>("[data-sidebar-row]")?.dataset.sidebarParent,
      ),
    ).toEqual([
      folderButtons[0]?.dataset.sidebarRow,
      folderButtons[1]?.dataset.sidebarRow,
      folderButtons[2]?.dataset.sidebarRow,
    ]);
    const allRowIds = [...container.querySelectorAll<HTMLElement>("[data-sidebar-row]")].map(
      (row) => row.dataset.sidebarRow,
    );
    expect(new Set(allRowIds).size).toBe(allRowIds.length);
  });

  it("hides duplicate folder identity but keeps subfolder and mismatched icon identity", async () => {
    await using _viewport = await useDesktopViewport();
    using stack = new DisposableStack();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      boringSidebarEnabled: false,
      sidebarProjectSortOrder: "manual",
    });
    const local = EnvironmentId.make("local");
    vi.mocked(useEnvironmentIdentities).mockReturnValue([
      { environmentId: local, label: "This Mac" },
    ]);
    stack.defer(() => vi.mocked(useEnvironmentIdentities).mockRestore());
    const repositoryIdentity = (name: string, rootPath?: string) => ({
      canonicalKey: `github.com/example/${name}`,
      locator: {
        source: "git-remote" as const,
        remoteName: "origin",
        remoteUrl: `https://github.com/example/${name}.git`,
      },
      provider: SourceControlProviderKind.make("github"),
      owner: "example",
      name,
      displayName: name,
      ...(rootPath === undefined ? {} : { rootPath }),
    });
    const demoIdentity = repositoryIdentity("demo-repo", "/projects/demo-repo");
    const demoRoot = {
      ...project("demo-root"),
      environmentId: local,
      title: "demo-repo",
      workspaceRoot: "/projects/demo-repo",
      repositoryIdentity: demoIdentity,
    };
    const storefront = {
      ...project("storefront"),
      environmentId: local,
      title: "storefront",
      workspaceRoot: "/projects/demo-repo/apps/storefront",
      repositoryIdentity: demoIdentity,
    };
    const sameNameSubfolder = {
      ...project("same-name-subfolder"),
      environmentId: local,
      title: "demo-repo",
      workspaceRoot: "/projects/demo-repo/apps/same-name-subfolder",
      repositoryIdentity: demoIdentity,
    };
    const iconIdentity = repositoryIdentity("icon-group");
    const iconFirst = {
      ...project("icon-first"),
      environmentId: local,
      title: "icon-group",
      workspaceRoot: "/projects/icon-first",
      repositoryIdentity: iconIdentity,
      projectIcon: { kind: "monogram" as const, text: "A1", color: "blue" as const },
    };
    const iconSecond = {
      ...project("icon-second"),
      environmentId: local,
      title: "icon-group",
      workspaceRoot: "/projects/icon-second",
      repositoryIdentity: iconIdentity,
      projectIcon: { kind: "monogram" as const, text: "B2", color: "green" as const },
    };
    const iconPlain = {
      ...project("icon-plain"),
      environmentId: local,
      title: "icon-group",
      workspaceRoot: "/projects/icon-plain",
      repositoryIdentity: iconIdentity,
    };
    const faviconIdentity = repositoryIdentity("favicon-group");
    const faviconFirst = {
      ...project("favicon-first"),
      environmentId: local,
      title: "favicon-group",
      workspaceRoot: "/projects/favicon-first",
      repositoryIdentity: faviconIdentity,
      faviconPath: "favicon.png",
    };
    const faviconSecond = {
      ...project("favicon-second"),
      environmentId: local,
      title: "favicon-group",
      workspaceRoot: "/projects/favicon-second",
      repositoryIdentity: faviconIdentity,
      faviconPath: "favicon.png",
    };
    const codex = ProviderInstanceId.make("codex");
    const thread = (id: string, target: Project) =>
      makeThreadFixture({
        environmentId: target.environmentId,
        id: ThreadId.make(id),
        projectId: target.id,
        title: id,
        providerInstanceId: codex,
        modelSelection: { instanceId: codex, model: "test-model" },
      });
    const threads = [
      thread("root-thread", demoRoot),
      thread("storefront-thread", storefront),
      thread("same-name-subfolder-thread", sameNameSubfolder),
      thread("icon-first-thread", iconFirst),
      thread("icon-second-thread", iconSecond),
      thread("icon-plain-thread", iconPlain),
      thread("favicon-first-thread", faviconFirst),
      thread("favicon-second-thread", faviconSecond),
    ];
    vi.mocked(useProjects).mockReturnValue([
      demoRoot,
      storefront,
      sameNameSubfolder,
      iconFirst,
      iconSecond,
      iconPlain,
      faviconFirst,
      faviconSecond,
    ]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(new Set([local]));
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: local, projectId: demoRoot.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });

    await using screen = await render(
      <SidebarProvider>
        <div className="flex w-64 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("root-thread").first()).toBeVisible();
    const item = (id: string) =>
      screen.container.querySelector<HTMLElement>(`[data-thread-item="local:${id}"]`)!;
    const card = (id: string) =>
      item(id).querySelector<HTMLElement>('[data-testid="sidebar-row-card"]')!;
    const showsProjectName = (id: string, name: string) =>
      [...card(id).querySelectorAll("span")].some(
        (span) => span.textContent === name && !span.closest('[aria-hidden="true"]'),
      );
    const rowLabel = (id: string) =>
      item(id).querySelector<HTMLElement>("[data-sidebar-row]")?.getAttribute("aria-label") ?? "";

    expect(showsProjectName("root-thread", "demo-repo")).toBe(false);
    expect(card("root-thread").querySelector('[data-slot="project-monogram"]')).toBeNull();
    expect(rowLabel("root-thread")).toContain("demo-repo");
    expect(Math.round(item("root-thread").getBoundingClientRect().height)).toBe(58);

    expect(showsProjectName("storefront-thread", "storefront")).toBe(true);
    expect(
      card("storefront-thread").querySelector('[data-slot="project-monogram"]'),
    ).not.toBeNull();
    expect(rowLabel("storefront-thread")).toContain("storefront");
    expect(Math.round(item("storefront-thread").getBoundingClientRect().height)).toBe(82);

    expect(showsProjectName("same-name-subfolder-thread", "demo-repo")).toBe(true);
    expect(
      card("same-name-subfolder-thread").querySelector('[data-slot="project-monogram"]'),
    ).not.toBeNull();
    expect(rowLabel("same-name-subfolder-thread")).toContain("demo-repo");

    expect(showsProjectName("icon-first-thread", "icon-group")).toBe(false);
    expect(card("icon-first-thread").querySelector('[data-slot="project-monogram"]')).toBeNull();
    expect(showsProjectName("icon-second-thread", "icon-group")).toBe(true);
    expect(
      card("icon-second-thread")
        .querySelector('[data-slot="project-monogram"]')
        ?.textContent?.trim(),
    ).toBe("B2");
    expect(showsProjectName("icon-plain-thread", "icon-group")).toBe(true);
    expect(
      card("icon-plain-thread").querySelector('[data-slot="project-monogram"]'),
    ).not.toBeNull();

    expect(showsProjectName("favicon-first-thread", "favicon-group")).toBe(false);
    expect(showsProjectName("favicon-second-thread", "favicon-group")).toBe(true);
    expect(
      card("favicon-second-thread").querySelector('[data-slot="project-monogram"], img'),
    ).not.toBeNull();
  });

  it.each([
    { name: "with meta line", layout: {}, outlineHeight: 54, outlineHint: 42 },
    {
      name: "without meta line",
      layout: {
        hidden: [
          "branch:wide",
          "environment:wide",
          "terminals",
          "subagents",
          "pullRequest",
          "issues",
          "agents",
        ],
      },
      outlineHeight: 36,
      outlineHint: 24,
    },
  ])("hides repeated project icons on slim and outline rows $name", async (row) => {
    await using _viewport = await useDesktopViewport();
    using stack = new DisposableStack();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      boringSidebarEnabled: false,
      sidebarProjectSortOrder: "manual",
      sidebarRowLayout: row.layout,
    });
    const local = EnvironmentId.make("local");
    const repositoryIdentity = {
      canonicalKey: "github.com/example/demo-repo",
      locator: {
        source: "git-remote" as const,
        remoteName: "origin",
        remoteUrl: "https://github.com/example/demo-repo.git",
      },
      provider: SourceControlProviderKind.make("github"),
      owner: "example",
      name: "demo-repo",
      displayName: "demo-repo",
      rootPath: "/projects/demo-repo",
    };
    const demoRoot = {
      ...project("demo-root"),
      environmentId: local,
      title: "demo-repo",
      workspaceRoot: "/projects/demo-repo",
      repositoryIdentity,
    };
    const storefront = {
      ...project("storefront"),
      environmentId: local,
      title: "storefront",
      workspaceRoot: "/projects/demo-repo/apps/storefront",
      repositoryIdentity,
    };
    const codex = ProviderInstanceId.make("codex");
    const thread = (
      id: string,
      target: Project,
      overrides: Partial<Parameters<typeof makeThreadFixture>[0]> = {},
    ) =>
      makeThreadFixture({
        environmentId: local,
        id: ThreadId.make(id),
        projectId: target.id,
        title: id,
        providerInstanceId: codex,
        modelSelection: { instanceId: codex, model: "test-model" },
        ...overrides,
      });
    const threads = [
      thread("root-group-1", demoRoot, { group: { id: "root-group", name: "Root group" } }),
      thread("root-group-2", demoRoot, { group: { id: "root-group", name: "Root group" } }),
      thread("storefront-group-1", storefront, {
        group: { id: "storefront-group", name: "Storefront group" },
      }),
      thread("storefront-group-2", storefront, {
        group: { id: "storefront-group", name: "Storefront group" },
      }),
      thread("root-settled", demoRoot, {
        settledOverride: "settled",
        settledAt: "2026-01-01T00:00:00.000Z",
      }),
      thread("storefront-settled", storefront, {
        settledOverride: "settled",
        settledAt: "2026-01-01T00:00:00.000Z",
      }),
    ];
    vi.mocked(useProjects).mockReturnValue([demoRoot, storefront]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(new Set([local]));
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: local, projectId: demoRoot.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });

    await using screen = await render(
      <SidebarProvider>
        <div className="flex w-64 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("root-settled").first()).toBeVisible();
    const item = (id: string) =>
      screen.container.querySelector<HTMLElement>(`[data-thread-item="local:${id}"]`)!;
    const rowLabel = (id: string) =>
      item(id).querySelector<HTMLElement>("[data-sidebar-row]")?.getAttribute("aria-label") ?? "";

    expect(item("root-settled").querySelector('[data-testid="sidebar-row-slim"]')).not.toBeNull();
    expect(item("root-settled").querySelector('[data-slot="project-monogram"]')).not.toBeNull();
    expect(rowLabel("root-settled")).toMatch(/, demo-repo$/);
    expect(Math.round(item("root-settled").getBoundingClientRect().height)).toBe(36);
    expect(
      item("storefront-settled").querySelector('[data-testid="sidebar-row-slim"]'),
    ).not.toBeNull();
    expect(
      item("storefront-settled").querySelector('[data-slot="project-monogram"]'),
    ).not.toBeNull();
    expect(rowLabel("storefront-settled")).toMatch(/, storefront$/);

    const rootOutline = item("root-group-1").querySelector<HTMLElement>(
      '[data-testid="sidebar-row-outline"]',
    )!;
    const storefrontOutline = item("storefront-group-1").querySelector<HTMLElement>(
      '[data-testid="sidebar-row-outline"]',
    )!;
    expect(rootOutline).not.toBeNull();
    expect(rootOutline.closest("li")?.querySelector('[data-slot="project-monogram"]')).toBeNull();
    expect(rowLabel("root-group-1")).toMatch(/, demo-repo$/);
    expect(
      storefrontOutline.closest("li")?.querySelector('[data-slot="project-monogram"]'),
    ).not.toBeNull();
    expect(rowLabel("storefront-group-1")).toMatch(/, storefront$/);
    expect(Math.round(item("root-group-1").getBoundingClientRect().height)).toBe(row.outlineHeight);
    expect(Math.round(item("storefront-group-1").getBoundingClientRect().height)).toBe(
      row.outlineHeight,
    );
    expect(
      Number.parseFloat(getComputedStyle(rootOutline).containIntrinsicSize.replace("auto ", "")),
    ).toBe(row.outlineHint);
    const rootGroupHeading = screen.container.querySelector<HTMLElement>(
      'button[data-sidebar-row$=":group:active:root-group"]',
    )!;
    expect(Math.round(rootGroupHeading.closest("li")!.getBoundingClientRect().height)).toBe(36);
  });

  it("keeps every status under each used provider and omits empty project folders", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      boringSidebarEnabled: false,
      sidebarWorkingShelfEnabled: true,
      sidebarProjectSortOrder: "manual",
    });
    const alpha = project("alpha");
    const beta = project("beta");
    const gamma = project("gamma");
    const codex = ProviderInstanceId.make("codex");
    const claude = ProviderInstanceId.make("claude");
    const thread = (
      id: string,
      target: Project,
      providerInstanceId: ProviderInstanceId,
      overrides: Partial<Parameters<typeof makeThreadFixture>[0]> = {},
    ) =>
      makeThreadFixture({
        environmentId: target.environmentId,
        id: ThreadId.make(id),
        projectId: target.id,
        title: id,
        providerInstanceId,
        modelSelection: { instanceId: providerInstanceId, model: "test-model" },
        ...overrides,
      });
    const threads = [
      thread("pinned-codex", alpha, codex, { pinnedAt: "2026-01-01T00:00:00.000Z" }),
      thread("active-codex", alpha, codex),
      thread("working-codex", alpha, codex, {
        runtime: {
          status: "running",
          activeRunId: null,
          providerInstanceId: codex,
          providerName: "Codex",
          lastError: null,
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      }),
      thread("snoozed-codex", alpha, codex, {
        snoozedAt: "2026-01-01T00:00:00.000Z",
        snoozedUntil: "2099-01-01T00:00:00.000Z",
      }),
      thread("settled-codex", alpha, codex, {
        settledOverride: "settled",
        settledAt: "2026-01-01T00:00:00.000Z",
      }),
      thread("plain-claude", beta, claude),
    ];
    vi.mocked(useProjects).mockReturnValue([alpha, beta, gamma]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(new Set([alpha.environmentId]));
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: alpha.environmentId, projectId: alpha.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });

    await using screen = await render(
      <SidebarProvider>
        <div className="flex w-64 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("pinned-codex").first()).toBeVisible();
    const container = screen.container;
    const workAlphaFolderId = `folder:local:codex:local:${alpha.workspaceRoot}`;
    const workBetaFolderId = `folder:local:claude:local:${beta.workspaceRoot}`;

    const providerRows = [
      ...container.querySelectorAll<HTMLElement>('[data-testid="sidebar-provider-group"]'),
    ];
    expect(
      providerRows.map(
        (row) => row.querySelector<HTMLElement>("[data-sidebar-row]")?.dataset.sidebarRow,
      ),
    ).toEqual(["provider:local:codex", "provider:local:claude"]);
    expect(
      providerRows.map(
        (row) => row.querySelector<HTMLElement>("[data-sidebar-row]")?.dataset.sidebarParent,
      ),
    ).toEqual([undefined, undefined]);

    const folderButtons = [
      ...container.querySelectorAll<HTMLElement>(
        '[data-testid="sidebar-project-folder"] [data-sidebar-row]',
      ),
    ];
    expect(folderButtons.map((row) => row.dataset.sidebarRow)).toEqual([
      workAlphaFolderId,
      workBetaFolderId,
    ]);
    expect(folderButtons.map((row) => row.dataset.sidebarParent)).toEqual([
      "provider:local:codex",
      "provider:local:claude",
    ]);
    expect(folderButtons.map((row) => row.dataset.folderProvider)).toEqual([
      "local:codex",
      "local:claude",
    ]);
    expect(folderButtons.map((row) => row.dataset.projectFolder)).toEqual([
      `local:${alpha.workspaceRoot}`,
      `local:${beta.workspaceRoot}`,
    ]);
    expect(container.querySelector('[data-sidebar-row^="shelf:"]')).toBeNull();

    const folderButton = (rowId: string) =>
      container.querySelector<HTMLElement>(
        `[data-testid="sidebar-project-folder"] [data-sidebar-row="${CSS.escape(rowId)}"]`,
      );
    const followingThreads = (button: HTMLElement | null) => {
      const items: HTMLElement[] = [];
      let node = button?.closest("li")?.nextElementSibling;
      while (node instanceof HTMLElement && node.matches("[data-thread-item]")) {
        items.push(node);
        node = node.nextElementSibling;
      }
      return items;
    };

    const codexAlpha = followingThreads(folderButton(workAlphaFolderId));
    expect(codexAlpha.map((row) => row.dataset.sidebarSection)).toEqual([
      "pinned",
      "active",
      "working",
      "snoozed",
    ]);
    expect(codexAlpha.map((row) => row.dataset.threadItem)).toEqual([
      "local:pinned-codex",
      "local:active-codex",
      "local:working-codex",
      "local:snoozed-codex",
    ]);
    expect(folderButton(`folder:local:codex:local:${beta.workspaceRoot}`)).toBeNull();
    expect(folderButton(`folder:local:codex:local:${gamma.workspaceRoot}`)).toBeNull();
    expect(folderButton(`folder:local:claude:local:${alpha.workspaceRoot}`)).toBeNull();
    expect(folderButton(`folder:local:claude:local:${gamma.workspaceRoot}`)).toBeNull();
    expect(
      followingThreads(folderButton(workBetaFolderId)).map((row) => row.dataset.threadItem),
    ).toEqual(["local:plain-claude"]);

    const settledThread = container.querySelector<HTMLElement>(
      '[data-thread-item="local:settled-codex"]',
    );
    expect(settledThread?.dataset.sidebarSection).toBe("settled");
    const settledRow = settledThread?.querySelector<HTMLElement>("[data-sidebar-row]");
    expect(settledRow?.dataset.sidebarParent).toBe("section:settled");
    expect(settledThread?.dataset.sidebarNesting).toBe("shelf");

    const folderIds = new Set(folderButtons.map((row) => row.dataset.sidebarRow));
    const threadRows = [...container.querySelectorAll<HTMLElement>("[data-thread-item]")];
    expect(threadRows).toHaveLength(6);
    for (const row of threadRows) {
      const nested = row.querySelector<HTMLElement>("[data-sidebar-row]")!;
      if (row.dataset.sidebarSection === "settled") {
        expect(nested.dataset.sidebarParent).toBe("section:settled");
      } else {
        expect(folderIds.has(nested.dataset.sidebarParent!)).toBe(true);
      }
    }
    const allRowIds = [...container.querySelectorAll<HTMLElement>("[data-sidebar-row]")].map(
      (row) => row.dataset.sidebarRow,
    );
    expect(new Set(allRowIds).size).toBe(allRowIds.length);
    expect(allRowIds).toContain("section:settled");
  });

  it("hides empty project directories for every environment when no threads exist", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      boringSidebarEnabled: false,
      sidebarProjectSortOrder: "manual",
    });
    const local = project("web");
    const remoteId = EnvironmentId.make("remote");
    const remote = {
      ...project("api"),
      environmentId: remoteId,
      title: "api",
      workspaceRoot: "/projects/api",
    };
    vi.mocked(useEnvironmentIdentities).mockReturnValue([
      { environmentId: local.environmentId, label: "Laptop" },
      { environmentId: remoteId, label: "Studio" },
    ]);
    stack.defer(() => vi.mocked(useEnvironmentIdentities).mockRestore());
    vi.mocked(useProjects).mockReturnValue([local, remote]);
    vi.mocked(useQuietThreadShells).mockReturnValue([]);
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(new Set());
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: local.environmentId, projectId: local.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const container = screen.container;
    expect(container.querySelectorAll('[data-testid="sidebar-provider-group"]')).toHaveLength(0);
    expect(container.querySelectorAll('[data-testid="sidebar-project-folder"]')).toHaveLength(0);
    expect(container.querySelector("[data-thread-item]")).toBeNull();
    expect(container.textContent).not.toContain("No project");
    expect(container.textContent).not.toContain("api");
  });

  it("hides remote empty project folders beside local provider folders", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      boringSidebarEnabled: false,
      sidebarProjectSortOrder: "manual",
    });
    const local = project("web");
    const remoteId = EnvironmentId.make("remote");
    const remote = {
      ...project("api"),
      environmentId: remoteId,
      title: "api",
      workspaceRoot: "/projects/api",
    };
    const localThread = threadShell(local.id, 0);
    vi.mocked(useEnvironmentIdentities).mockReturnValue([
      { environmentId: local.environmentId, label: "Laptop" },
      { environmentId: remoteId, label: "Studio" },
    ]);
    stack.defer(() => vi.mocked(useEnvironmentIdentities).mockRestore());
    vi.mocked(useProjects).mockReturnValue([local, remote]);
    vi.mocked(useQuietThreadShells).mockReturnValue([localThread]);
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(new Set());
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: local.environmentId, projectId: local.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("Thread 0").first()).toBeVisible();
    const container = screen.container;
    expect(
      [...container.querySelectorAll<HTMLElement>('[data-testid="sidebar-provider-group"]')].map(
        (row) => row.dataset.providerGroup,
      ),
    ).toEqual(["local:codex"]);
    const folderButtons = [
      ...container.querySelectorAll<HTMLElement>(
        '[data-testid="sidebar-project-folder"] [data-sidebar-row]',
      ),
    ];
    expect(folderButtons).toHaveLength(1);
    expect(folderButtons[0]?.dataset.sidebarRow).toBe(
      `folder:local:codex:local:${local.workspaceRoot}`,
    );
    expect(folderButtons[0]?.dataset.sidebarParent).toBe("provider:local:codex");
    expect(folderButtons[0]?.dataset.folderProvider).toBe("local:codex");
    expect(container.querySelector('[data-folder-environment="remote"]')).toBeNull();
    expect(container.querySelector("[data-sidebar-worktree]")?.textContent).not.toContain("Studio");
    const threadRow = container.querySelector<HTMLElement>('[data-thread-item="local:thread-0"]')!;
    expect(threadRow.querySelector<HTMLElement>("[data-sidebar-row]")?.dataset.sidebarParent).toBe(
      folderButtons[0]?.dataset.sidebarRow,
    );
  });

  it("renders only directories with threads across 10 used providers and unmounts collapsed subtrees", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      boringSidebarEnabled: false,
      sidebarProjectSortOrder: "manual",
    });
    const projects = Array.from({ length: 50 }, (_, index) =>
      project(`dir-${String(index).padStart(2, "0")}`),
    );
    const threads = Array.from({ length: 10 }, (_, index) => {
      const providerInstanceId = ProviderInstanceId.make(`provider-${index}`);
      return makeThreadFixture({
        environmentId: projects[index]!.environmentId,
        id: ThreadId.make(`thread-provider-${index}`),
        projectId: projects[index]!.id,
        title: `Provider ${index}`,
        providerInstanceId,
        modelSelection: { instanceId: providerInstanceId, model: "test-model" },
      });
    });
    vi.mocked(useProjects).mockReturnValue(projects);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(new Set());
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: projects[0]!.environmentId, projectId: projects[0]!.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });

    await using screen = await render(
      <SidebarProvider>
        <div className="flex h-[640px] w-72 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );
    const container = screen.container;
    await expect
      .poll(() => container.querySelectorAll('[data-testid="sidebar-project-folder"]').length)
      .toBe(10);
    const rowIds = [...container.querySelectorAll<HTMLElement>("[data-sidebar-row]")].map(
      (row) => row.dataset.sidebarRow,
    );
    expect(rowIds).toHaveLength(30);
    expect(new Set(rowIds).size).toBe(rowIds.length);
    expect(container.textContent).not.toContain("dir-10");

    const provider0 = container.querySelector<HTMLButtonElement>(
      '[data-sidebar-row="provider:local:provider-0"]',
    )!;
    await act(() => provider0.click());
    expect(container.querySelectorAll('[data-testid="sidebar-project-folder"]')).toHaveLength(9);
    expect(
      [
        ...container.querySelectorAll<HTMLElement>(
          '[data-sidebar-row^="folder:local:provider-0:"]',
        ),
      ].filter((row) => row.closest('[aria-hidden="true"]') === null),
    ).toHaveLength(0);

    const provider1Thread = container.querySelector<HTMLElement>(
      '[data-thread-item="local:thread-provider-1"]',
    )!;
    const provider1FolderId =
      provider1Thread.querySelector<HTMLElement>("[data-sidebar-row]")!.dataset.sidebarParent!;
    const provider1Folder = container.querySelector<HTMLButtonElement>(
      `button[data-sidebar-row="${CSS.escape(provider1FolderId)}"]`,
    )!;
    await act(() => provider1Folder.click());
    expect(container.querySelector('[data-thread-item="local:thread-provider-1"]')).toBeNull();
    expect(container.querySelectorAll('[data-testid="sidebar-project-folder"]')).toHaveLength(9);
  });

  it("binds directory copy path and project settings to its environment member", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      boringSidebarEnabled: false,
      sidebarProjectSortOrder: "manual",
    });
    const local = project("web");
    vi.mocked(useProjects).mockReturnValue([local]);
    vi.mocked(useQuietThreadShells).mockReturnValue([threadShell(local.id, 0)]);
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(new Set());
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: local.environmentId, projectId: local.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });
    const showContextMenu = vi.fn().mockResolvedValue("copy-path");
    using _api = vi.mocked(readLocalApi).mockReturnValue({
      contextMenu: { show: showContextMenu, close: vi.fn() },
    } as never);
    using _copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    const readProjectSettingsKey = vi.mocked(getSidebarProjectSettingsKey);
    readProjectSettingsKey.mockClear();

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const container = screen.container;
    await expect
      .poll(() => container.querySelectorAll('[data-testid="sidebar-project-folder"]').length)
      .toBe(1);
    const folder = container.querySelector<HTMLButtonElement>(
      `button[data-sidebar-row="folder:local:codex:local:${local.workspaceRoot}"]`,
    )!;
    const openMenu = () =>
      act(() => {
        folder.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: 10,
            clientY: 20,
          }),
        );
      });

    await openMenu();
    await vi.waitFor(() => expect(_copy).toHaveBeenCalledWith(local.workspaceRoot));
    expect(showContextMenu).toHaveBeenCalledOnce();
    expect(showContextMenu.mock.calls[0]?.[0]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "copy-path" }),
        expect.objectContaining({ id: "project-settings" }),
      ]),
    );

    showContextMenu.mockResolvedValueOnce("project-settings");
    await openMenu();
    await vi.waitFor(() =>
      expect(readProjectSettingsKey.mock.lastCall?.[3]).toEqual(
        scopeProjectRef(local.environmentId, local.id),
      ),
    );
    expect(showContextMenu).toHaveBeenCalledTimes(2);
    expect(readProjectSettingsKey.mock.lastCall?.[3]).toEqual(
      scopeProjectRef(local.environmentId, local.id),
    );
  });

  it("only opens the move dialog when a thread is dropped on its own provider's folder", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      boringSidebarEnabled: false,
      sidebarProjectSortOrder: "manual",
    });
    const alpha = project("alpha");
    const beta = project("beta");
    const codex = ProviderInstanceId.make("codex");
    const claude = ProviderInstanceId.make("claude");
    const mover = makeThreadFixture({
      environmentId: alpha.environmentId,
      id: ThreadId.make("mover"),
      projectId: alpha.id,
      title: "mover",
      providerInstanceId: codex,
      modelSelection: { instanceId: codex, model: "test-model" },
    });
    const claudeBetaThread = makeThreadFixture({
      environmentId: beta.environmentId,
      id: ThreadId.make("claude-beta"),
      projectId: beta.id,
      title: "claude-beta",
      providerInstanceId: claude,
      modelSelection: { instanceId: claude, model: "test-model" },
    });
    using _connected = vi.mocked(useConnectedEnvironmentIds).mockReturnValue([alpha.environmentId]);
    using _scope = vi.mocked(useEnvironmentScope).mockReturnValue(true);
    using _canMove = vi.mocked(canMoveThreadWorkspace).mockReturnValue(true);
    using _openWorkspace = vi.mocked(openThreadWorkspaceDialog).mockImplementation(() => {});
    const codexBetaResident = makeThreadFixture({
      environmentId: beta.environmentId,
      id: ThreadId.make("codex-beta-resident"),
      projectId: beta.id,
      title: "codex-beta-resident",
      providerInstanceId: codex,
      modelSelection: { instanceId: codex, model: "test-model" },
    });
    vi.mocked(useProjects).mockReturnValue([alpha, beta]);
    vi.mocked(useQuietThreadShells).mockReturnValue([mover, claudeBetaThread, codexBetaResident]);
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(new Set([alpha.environmentId]));
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: alpha.environmentId, projectId: alpha.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });

    await using screen = await render(
      <SidebarProvider>
        <div className="flex w-72 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );
    const container = screen.container;
    const folderButton = (providerKey: string, target: Project) =>
      container.querySelector<HTMLElement>(
        `button[data-sidebar-row="folder:${providerKey}:local:${target.workspaceRoot}"]`,
      )!;
    await expect.poll(() => container.querySelectorAll("[data-thread-item]").length).toBe(3);
    const claudeBeta = folderButton("local:claude", beta);
    const codexBeta = folderButton("local:codex", beta);
    expect(claudeBeta.dataset.folderProvider).toBe("local:claude");
    expect(codexBeta.dataset.folderProvider).toBe("local:codex");
    const list = container.querySelector<HTMLElement>('ul[role="presentation"]')!;
    const listRect = list.getBoundingClientRect();
    const elementFromPoint = vi.spyOn(document, "elementFromPoint");
    stack.defer(() => elementFromPoint.mockRestore());
    const pointer = (type: string, x: number, y: number, buttons: number) =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        isPrimary: true,
        pointerId: 1,
        pointerType: "mouse",
        button: 0,
        buttons,
        clientX: x,
        clientY: y,
      });
    const dragTo = async (target: HTMLElement) => {
      const source = container.querySelector<HTMLElement>('[data-thread-item="local:mover"]')!;
      const sourceRect = source.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const start = {
        x: sourceRect.left + sourceRect.width / 2,
        y: sourceRect.top + sourceRect.height / 2,
      };
      const end = {
        x: listRect.left + listRect.width / 2,
        y: targetRect.top + targetRect.height / 2,
      };
      elementFromPoint.mockReturnValue(target);
      await act(() => {
        source.dispatchEvent(pointer("pointerdown", start.x, start.y, 1));
        document.dispatchEvent(pointer("pointermove", end.x, end.y, 1));
      });
      await act(() => {
        document.dispatchEvent(pointer("pointermove", end.x, end.y, 1));
      });
      const highlighted = target.hasAttribute("data-thread-move-over");
      await act(() => {
        document.dispatchEvent(pointer("pointerup", end.x, end.y, 0));
      });
      return highlighted;
    };

    expect(await dragTo(claudeBeta)).toBe(false);
    expect(claudeBeta.hasAttribute("data-thread-move-over")).toBe(false);
    expect(codexBeta.hasAttribute("data-thread-move-over")).toBe(false);
    expect(_openWorkspace).not.toHaveBeenCalled();

    expect(await dragTo(codexBeta)).toBe(true);
    expect(_openWorkspace).toHaveBeenCalledExactlyOnceWith(
      scopeThreadRef(alpha.environmentId, mover.id),
      "project",
      beta.id,
    );
  });

  it("hides descendants through group, folder, and provider collapse", async () => {
    await using _viewport = await useDesktopViewport();
    using stack = new DisposableStack();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());
    resetSidebarState(stack);
    resetCollapseStorage(stack);
    const proj = project("alpha");
    vi.mocked(useEnvironmentIdentities).mockReturnValue([
      { environmentId: proj.environmentId, label: "This Mac" },
    ]);
    stack.defer(() => vi.mocked(useEnvironmentIdentities).mockRestore());
    const codex = ProviderInstanceId.make("codex");
    const group = { id: "shared-group", name: "Shared Group" };
    const threads = Array.from({ length: 8 }, (_, index) =>
      makeThreadFixture({
        environmentId: proj.environmentId,
        id: ThreadId.make(`group-${index}`),
        projectId: proj.id,
        title: `group-${index}`,
        providerInstanceId: codex,
        modelSelection: { instanceId: codex, model: "test-model" },
        activeOrderKey: `order-${index}`,
        group,
      }),
    );
    const routeThread = threads[7]!;
    vi.mocked(useProjects).mockReturnValue([proj]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(new Set([proj.environmentId]));
    vi.mocked(useThreadRouteTarget).mockReturnValue({
      kind: "server",
      threadRef: scopeThreadRef(proj.environmentId, routeThread.id),
    });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: proj.environmentId, projectId: proj.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: scopeThreadRef(proj.environmentId, routeThread.id),
    });
    const routeReveal = { observedKey: null, pendingKey: null };

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={routeReveal} />
      </SidebarProvider>,
    );
    const container = screen.container;
    const providerRowId = "provider:local:codex";
    const folderRowId = `folder:local:codex:local:${proj.workspaceRoot}`;
    const groupRowId = `${folderRowId}:group:active:shared-group`;
    const liveButton = (rowId: string) =>
      [
        ...container.querySelectorAll<HTMLButtonElement>(`button[data-sidebar-row="${rowId}"]`),
      ].find((button) => button.closest('[aria-hidden="true"]') === null);
    const threadItem = (id: string) =>
      container.querySelector<HTMLElement>(`[data-thread-item="local:${id}"]`);
    const threadRow = (id: string) =>
      threadItem(id)?.querySelector<HTMLElement>("[data-sidebar-row]");
    const visibleThreads = () => container.querySelectorAll("[data-thread-item]");
    const rowParent = (item: HTMLElement | null) =>
      item?.querySelector<HTMLElement>("[data-sidebar-row]")?.dataset.sidebarParent;
    const providerButton = () => liveButton(providerRowId)!;
    const folderButton = () => liveButton(folderRowId)!;
    const groupButton = () => liveButton(groupRowId)!;
    const showMoreButton = () => liveButton(`${folderRowId}:more`);

    await expect.poll(() => threadItem("group-7") !== null).toBe(true);
    await vi.waitFor(() => expect(routeReveal.pendingKey).toBeNull());
    expect(visibleThreads()).toHaveLength(7);
    expect(threadItem("group-6")).toBeNull();
    expect(rowParent(threadItem("group-7"))).toBe(groupRowId);
    expect(threadRow("group-7")?.getAttribute("aria-current")).toBe("page");
    expect(groupButton().dataset.sidebarParent).toBe(folderRowId);
    expect(threadItem("group-7")?.dataset.sidebarNesting).toBe("folder");
    expect(threadItem("group-0")?.dataset.sidebarNesting).toBe("folder");
    expect(showMoreButton()?.textContent).toContain("Show 1 more");

    await userEvent.click(showMoreButton()!);
    await vi.waitFor(() => expect(visibleThreads()).toHaveLength(8));
    expect(threadItem("group-6")?.dataset.sidebarNesting).toBe("folder");
    expect(showMoreButton()?.textContent).toContain("Show less");

    await userEvent.click(groupButton());
    await vi.waitFor(() => expect(groupButton().getAttribute("aria-expanded")).toBe("false"));
    expect(groupButton().dataset.sidebarParent).toBe(folderRowId);
    expect(visibleThreads()).toHaveLength(0);

    await userEvent.click(groupButton());
    await vi.waitFor(() => expect(groupButton().getAttribute("aria-expanded")).toBe("true"));
    expect(visibleThreads()).toHaveLength(8);
    expect(threadItem("group-6")).not.toBeNull();
    expect(threadRow("group-7")?.getAttribute("aria-current")).toBe("page");

    await userEvent.click(groupButton());
    await vi.waitFor(() => expect(groupButton().getAttribute("aria-expanded")).toBe("false"));
    expect(visibleThreads()).toHaveLength(0);

    await userEvent.click(folderButton());
    await vi.waitFor(() => expect(folderButton().getAttribute("aria-expanded")).toBe("false"));
    expect(liveButton(groupRowId)).toBeUndefined();
    expect(visibleThreads()).toHaveLength(0);
    expect(folderButton().querySelector<HTMLElement>('[aria-label="8"]')?.textContent).toBe("8");

    await userEvent.click(providerButton());
    await vi.waitFor(() => expect(providerButton().getAttribute("aria-expanded")).toBe("false"));
    expect(container.querySelector('[data-testid="sidebar-project-folder"]')).toBeNull();
    expect(liveButton(folderRowId)).toBeUndefined();
    expect(liveButton(groupRowId)).toBeUndefined();
    expect(visibleThreads()).toHaveLength(0);
    expect(providerButton().querySelector<HTMLElement>('[aria-label="8"]')?.textContent).toBe("8");
    expect(routeReveal.pendingKey).toBeNull();

    await userEvent.click(providerButton());
    await vi.waitFor(() => expect(providerButton().getAttribute("aria-expanded")).toBe("true"));
    expect(folderButton().getAttribute("aria-expanded")).toBe("false");
    expect(liveButton(groupRowId)).toBeUndefined();
    expect(visibleThreads()).toHaveLength(0);

    await userEvent.click(folderButton());
    await vi.waitFor(() => expect(folderButton().getAttribute("aria-expanded")).toBe("true"));
    expect(groupButton().getAttribute("aria-expanded")).toBe("false");
    expect(visibleThreads()).toHaveLength(0);

    await userEvent.click(groupButton());
    await vi.waitFor(() => expect(groupButton().getAttribute("aria-expanded")).toBe("true"));
    expect(visibleThreads()).toHaveLength(8);
    expect(threadItem("group-6")).not.toBeNull();
    expect(rowParent(threadItem("group-7"))).toBe(groupRowId);
    expect(threadRow("group-7")?.getAttribute("aria-current")).toBe("page");
    expect(showMoreButton()?.textContent).toContain("Show less");
    expect(routeReveal.pendingKey).toBeNull();
  });

  describe("collapsed thread navigation", () => {
    const createThreadRouter = (initialEntry: string) => {
      const root = createRootRoute({
        component: () => (
          <SidebarProvider>
            <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
          </SidebarProvider>
        ),
      });
      return createRouter({
        routeTree: root.addChildren([
          createRoute({ getParentRoute: () => root, path: "/" }),
          createRoute({ getParentRoute: () => root, path: "/$environmentId/$threadId" }),
        ]),
        history: createMemoryHistory({ initialEntries: [initialEntry] }),
        disableGlobalCatchBoundary: true,
      });
    };

    const renderWithRouter = (router: ReturnType<typeof createThreadRouter>) =>
      render(
        <I18nProvider>
          <RouterProvider router={router} />
        </I18nProvider>,
        { router: false },
      );

    const activeThread = (
      proj: Project,
      id: string,
      providerInstanceId: ProviderInstanceId,
      order: string,
      groupId: string,
    ) =>
      makeThreadFixture({
        environmentId: proj.environmentId,
        id: ThreadId.make(id),
        projectId: proj.id,
        title: id,
        providerInstanceId,
        modelSelection: { instanceId: providerInstanceId, model: "test-model" },
        activeOrderKey: order,
        group: { id: groupId, name: groupId },
      });

    it("keeps keyboard traversal and numbered jumps on visible rows after group collapse", async () => {
      using stack = new DisposableStack();
      resetCollapseStorage(stack);
      resetSidebarState(stack);

      const proj = project("alpha");
      const codex = ProviderInstanceId.make("codex");
      const current = activeThread(proj, "current", codex, "order-0", "group-a");
      const next = activeThread(proj, "next", codex, "order-1", "group-b");
      const currentRef = scopeThreadRef(proj.environmentId, current.id);
      const handleNewThread = vi.fn().mockResolvedValue(null);
      vi.mocked(useProjects).mockReturnValue([proj]);
      vi.mocked(useQuietThreadShells).mockReturnValue([current, next]);
      vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(new Set([proj.environmentId]));
      vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: currentRef });
      vi.mocked(useHandleNewThread).mockReturnValue({
        activeDraftThread: null,
        activeThread: null,
        defaultProjectRef: { environmentId: proj.environmentId, projectId: proj.id },
        defaultProjectFallbackReady: true,
        handleNewThread,
        routeDraftId: null,
        routeThreadRef: currentRef,
      });

      const router = createThreadRouter("/local/current");
      await using screen = await renderWithRouter(router);
      const container = screen.container;
      const threadItem = (id: string) =>
        container.querySelector<HTMLElement>(`[data-thread-item="local:${id}"]`);
      const groupButton = (id: string) =>
        container.querySelector<HTMLButtonElement>(
          `button[data-sidebar-row$=":group:active:${id}"]`,
        )!;
      await expect
        .poll(() => threadItem("current") !== null && threadItem("next") !== null)
        .toBe(true);

      await userEvent.click(groupButton("group-a"));
      await vi.waitFor(() =>
        expect(groupButton("group-a").getAttribute("aria-expanded")).toBe("false"),
      );
      expect(threadItem("current")).toBeNull();
      expect(threadItem("next")).not.toBeNull();

      const modifier = isMacPlatform(navigator.platform) ? "Meta" : "Control";
      await userEvent.keyboard(`{${modifier}>}1{/${modifier}}`);
      await vi.waitFor(() => expect(router.state.location.pathname).toBe("/local/next"));

      await act(() =>
        router.navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId: proj.environmentId, threadId: current.id },
        }),
      );
      await vi.waitFor(() => expect(router.state.location.pathname).toBe("/local/current"));
      await userEvent.keyboard(`{${modifier}>}{Shift>}{BracketLeft}{/Shift}{/${modifier}}`);
      await vi.waitFor(() => expect(router.state.location.pathname).toBe("/local/next"));

      await act(() =>
        router.navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId: proj.environmentId, threadId: current.id },
        }),
      );
      await userEvent.click(groupButton("group-a"));
      await vi.waitFor(() =>
        expect(groupButton("group-a").getAttribute("aria-expanded")).toBe("true"),
      );
      expect(threadItem("current")).not.toBeNull();
      expect(threadItem("next")).not.toBeNull();

      await userEvent.keyboard(`{${modifier}>}2{/${modifier}}`);
      await vi.waitFor(() => expect(router.state.location.pathname).toBe("/local/next"));
      await userEvent.keyboard(`{${modifier}>}1{/${modifier}}`);
      await vi.waitFor(() => expect(router.state.location.pathname).toBe("/local/current"));
      expect(handleNewThread).not.toHaveBeenCalled();
    });

    it.each(["group", "folder", "provider"] as const)(
      "advances to the next visible thread after %s collapse hides the open thread",
      async (collapse) => {
        using stack = new DisposableStack();
        resetCollapseStorage(stack);
        resetSidebarState(stack);

        const alpha = project("alpha");
        const beta = project("beta");
        const codex = ProviderInstanceId.make("codex");
        const claude = ProviderInstanceId.make("claude");
        const current = activeThread(alpha, "current", codex, "order-0", "group-a");
        const next = activeThread(beta, "next", claude, "order-1", "group-b");
        const currentRef = scopeThreadRef(alpha.environmentId, current.id);
        const handleNewThread = vi.fn().mockResolvedValue(null);
        vi.mocked(useProjects).mockReturnValue([alpha, beta]);
        vi.mocked(useQuietThreadShells).mockReturnValue([current, next]);
        vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(new Set([alpha.environmentId]));
        vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: currentRef });
        vi.mocked(useHandleNewThread).mockReturnValue({
          activeDraftThread: null,
          activeThread: null,
          defaultProjectRef: { environmentId: alpha.environmentId, projectId: alpha.id },
          defaultProjectFallbackReady: true,
          handleNewThread,
          routeDraftId: null,
          routeThreadRef: currentRef,
        });
        vi.mocked(readThreadShell).mockImplementation((ref) => {
          if (ref.environmentId === current.environmentId && ref.threadId === current.id) {
            return current;
          }
          if (ref.environmentId === next.environmentId && ref.threadId === next.id) {
            return next;
          }
          return null;
        });
        stack.defer(() => vi.mocked(readThreadShell).mockReset());

        const router = createThreadRouter("/local/current");
        await using screen = await renderWithRouter(router);
        const container = screen.container;
        const threadItem = (id: string) =>
          container.querySelector<HTMLElement>(`[data-thread-item="local:${id}"]`);
        await expect
          .poll(() => threadItem("current") !== null && threadItem("next") !== null)
          .toBe(true);
        expect(
          [...container.querySelectorAll<HTMLElement>("[data-thread-item]")].map(
            (item) => item.dataset.threadItem,
          ),
        ).toEqual(["local:current", "local:next"]);

        const collapseButton = () => {
          if (collapse === "group") {
            return container.querySelector<HTMLButtonElement>(
              'button[data-sidebar-row$=":group:active:group-a"]',
            )!;
          }
          if (collapse === "folder") {
            return container.querySelector<HTMLButtonElement>(
              `button[data-sidebar-row="folder:local:codex:local:${alpha.workspaceRoot}"]`,
            )!;
          }
          return container.querySelector<HTMLButtonElement>(
            'button[data-sidebar-row="provider:local:codex"]',
          )!;
        };
        await userEvent.click(collapseButton());
        await vi.waitFor(() =>
          expect(collapseButton().getAttribute("aria-expanded")).toBe("false"),
        );
        expect(threadItem("current")).toBeNull();
        expect(threadItem("next")).not.toBeNull();

        const advance = planAdvanceToNextThread(currentRef);
        expect(advance).not.toBeNull();
        await act(() => {
          advance!();
        });
        await vi.waitFor(() => expect(router.state.location.pathname).toBe("/local/next"));
        expect(handleNewThread).not.toHaveBeenCalled();
      },
    );

    it("falls back to a new thread in the hidden current project when no visible candidate remains", async () => {
      using stack = new DisposableStack();
      resetCollapseStorage(stack);
      resetSidebarState(stack);

      const alpha = project("alpha");
      const codex = ProviderInstanceId.make("codex");
      const current = activeThread(alpha, "current", codex, "order-0", "group-a");
      const currentRef = scopeThreadRef(alpha.environmentId, current.id);
      const handleNewThread = vi.fn().mockResolvedValue(null);
      vi.mocked(useProjects).mockReturnValue([alpha]);
      vi.mocked(useQuietThreadShells).mockReturnValue([current]);
      vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(new Set([alpha.environmentId]));
      vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: currentRef });
      vi.mocked(useHandleNewThread).mockReturnValue({
        activeDraftThread: null,
        activeThread: null,
        defaultProjectRef: { environmentId: alpha.environmentId, projectId: alpha.id },
        defaultProjectFallbackReady: true,
        handleNewThread,
        routeDraftId: null,
        routeThreadRef: currentRef,
      });

      const router = createThreadRouter("/local/current");
      await using screen = await renderWithRouter(router);
      const container = screen.container;
      const threadItem = () =>
        container.querySelector<HTMLElement>('[data-thread-item="local:current"]');
      const providerButton = () =>
        container.querySelector<HTMLButtonElement>(
          'button[data-sidebar-row="provider:local:codex"]',
        )!;
      await expect.poll(() => threadItem() !== null).toBe(true);
      await userEvent.click(providerButton());
      await vi.waitFor(() => expect(providerButton().getAttribute("aria-expanded")).toBe("false"));
      expect(threadItem()).toBeNull();

      const advance = planAdvanceToNextThread(currentRef);
      expect(advance).not.toBeNull();
      await act(() => {
        advance!();
      });
      expect(handleNewThread).toHaveBeenCalledExactlyOnceWith({
        environmentId: alpha.environmentId,
        projectId: alpha.id,
      });
      expect(router.state.location.pathname).toBe("/local/current");
    });

    it("wraps to the remaining visible thread when settling the collapsed last thread", async () => {
      using stack = new DisposableStack();
      resetCollapseStorage(stack);
      resetSidebarState(stack);

      const alpha = project("alpha");
      const beta = project("beta");
      const codex = ProviderInstanceId.make("codex");
      const current = activeThread(beta, "current", codex, "order-1", "group-b");
      const next = activeThread(alpha, "next", codex, "order-0", "group-a");
      const currentRef = scopeThreadRef(alpha.environmentId, current.id);
      const settle = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
      vi.mocked(useProjects).mockReturnValue([alpha, beta]);
      vi.mocked(useQuietThreadShells).mockReturnValue([current, next]);
      vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(new Set([alpha.environmentId]));
      vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: currentRef });
      vi.mocked(useHandleNewThread).mockReturnValue({
        activeDraftThread: null,
        activeThread: null,
        defaultProjectRef: { environmentId: alpha.environmentId, projectId: alpha.id },
        defaultProjectFallbackReady: true,
        handleNewThread: vi.fn().mockResolvedValue(null),
        routeDraftId: null,
        routeThreadRef: currentRef,
      });
      vi.mocked(readEnvironmentServerConfigLoaded).mockReturnValue(true);
      vi.mocked(useOrchestrationCommand).mockReturnValue(settle);
      vi.mocked(readThreadShell).mockImplementation((ref) => {
        const thread =
          ref.environmentId === current.environmentId && ref.threadId === current.id
            ? current
            : ref.environmentId === next.environmentId && ref.threadId === next.id
              ? next
              : null;
        if (thread === null) return null;
        return thread === current && settle.mock.calls.length > 0
          ? { ...current, settledOverride: "settled" as const, settledAt: current.createdAt }
          : thread;
      });
      stack.defer(() => {
        vi.mocked(readEnvironmentServerConfigLoaded).mockReset();
        vi.mocked(readThreadShell).mockReset();
        vi.mocked(useOrchestrationCommand).mockReset();
      });

      const router = createThreadRouter("/local/current");
      await using screen = await renderWithRouter(router);
      const container = screen.container;
      const threadItem = (id: string) =>
        container.querySelector<HTMLElement>(`[data-thread-item="local:${id}"]`);
      const folderButton = () =>
        container.querySelector<HTMLButtonElement>(
          `button[data-sidebar-row="folder:local:codex:local:${beta.workspaceRoot}"]`,
        )!;
      await expect
        .poll(() => threadItem("current") !== null && threadItem("next") !== null)
        .toBe(true);
      expect(
        [...container.querySelectorAll<HTMLElement>("[data-thread-item]")].map(
          (item) => item.dataset.threadItem,
        ),
      ).toEqual(["local:next", "local:current"]);

      await userEvent.click(folderButton());
      await vi.waitFor(() => expect(folderButton().getAttribute("aria-expanded")).toBe("false"));
      expect(threadItem("current")).toBeNull();
      expect(threadItem("next")).not.toBeNull();
      await vi.waitFor(() => expect(planAdvanceToNextThread(currentRef)).not.toBeNull());

      expect(settleAndAdvance(currentRef)).toBe(true);
      await vi.waitFor(() => expect(router.state.location.pathname).toBe("/local/next"));
      expect(settle).toHaveBeenCalledExactlyOnceWith({
        environmentId: current.environmentId,
        input: { threadId: current.id },
      });
    });

    it("keeps a pending route reveal until the collapsed current thread mounts", async () => {
      using stack = new DisposableStack();
      resetCollapseStorage(stack);
      resetSidebarState(stack);
      window.localStorage.setItem(
        "t3code:sidebar:collapsed-providers",
        JSON.stringify(["local:codex"]),
      );
      const scrollIntoView = vi
        .spyOn(HTMLElement.prototype, "scrollIntoView")
        .mockImplementation(() => {});
      stack.defer(() => scrollIntoView.mockRestore());

      const alpha = project("alpha");
      const codex = ProviderInstanceId.make("codex");
      const current = activeThread(alpha, "current", codex, "order-0", "group-a");
      const currentRef = scopeThreadRef(alpha.environmentId, current.id);
      vi.mocked(useProjects).mockReturnValue([alpha]);
      vi.mocked(useQuietThreadShells).mockReturnValue([current]);
      vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(new Set([alpha.environmentId]));
      vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: currentRef });
      vi.mocked(useHandleNewThread).mockReturnValue({
        activeDraftThread: null,
        activeThread: null,
        defaultProjectRef: { environmentId: alpha.environmentId, projectId: alpha.id },
        defaultProjectFallbackReady: true,
        handleNewThread: vi.fn().mockResolvedValue(null),
        routeDraftId: null,
        routeThreadRef: currentRef,
      });
      const routeReveal = { observedKey: null, pendingKey: null };

      await using screen = await render(
        <SidebarProvider>
          <Sidebar routeReveal={routeReveal} />
        </SidebarProvider>,
      );
      const container = screen.container;
      const threadItem = () =>
        container.querySelector<HTMLElement>('[data-thread-item="local:current"]');
      const providerButton = () =>
        container.querySelector<HTMLButtonElement>(
          'button[data-sidebar-row="provider:local:codex"]',
        )!;
      await expect.poll(() => providerButton().getAttribute("aria-expanded")).toBe("false");
      expect(threadItem()).toBeNull();
      expect(routeReveal.pendingKey).toBe("local:current");

      await userEvent.click(providerButton());
      await vi.waitFor(() => expect(threadItem() !== null).toBe(true));
      await vi.waitFor(() => expect(routeReveal.pendingKey).toBeNull());
      expect(scrollIntoView).toHaveBeenCalled();

      scrollIntoView.mockClear();
      await userEvent.click(providerButton());
      await vi.waitFor(() => expect(providerButton().getAttribute("aria-expanded")).toBe("false"));
      expect(threadItem()).toBeNull();
      await userEvent.click(providerButton());
      await vi.waitFor(() => expect(threadItem() !== null).toBe(true));
      await act(async () => {});
      expect(routeReveal.pendingKey).toBeNull();
      expect(scrollIntoView).not.toHaveBeenCalled();
    });
  });

  it("keeps provider-level thread groups nested under their provider without a folder guide line", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      boringSidebarEnabled: false,
      sidebarProjectSortOrder: "manual",
    });
    const codex = ProviderInstanceId.make("codex");
    const orphanThread = makeThreadFixture({
      environmentId: EnvironmentId.make("local"),
      id: ThreadId.make("orphan-thread"),
      projectId: ProjectId.make("missing-project"),
      title: "Orphan thread in a group",
      providerInstanceId: codex,
      modelSelection: { instanceId: codex, model: "test-model" },
      activeOrderKey: "orphan-order-0",
      group: { id: "orphan-group", name: "Orphan Group" },
    });
    vi.mocked(useProjects).mockReturnValue([]);
    vi.mocked(useQuietThreadShells).mockReturnValue([orphanThread]);
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(new Set());
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: {
        environmentId: orphanThread.environmentId,
        projectId: orphanThread.projectId,
      },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const container = screen.container;
    await expect.poll(() => container.querySelector("[data-thread-item]") !== null).toBe(true);
    const groupButton = container.querySelector<HTMLButtonElement>(
      'button[data-sidebar-row="provider:local:codex:group:active:orphan-group"]',
    )!;
    const groupItem = groupButton.closest<HTMLElement>("li")!;
    const threadItem = container.querySelector<HTMLElement>(
      '[data-thread-item="local:orphan-thread"]',
    )!;
    expect(container.querySelectorAll('[data-testid="sidebar-provider-group"]')).toHaveLength(1);
    expect(groupItem.dataset.sidebarNesting).toBe("provider");
    expect(groupItem.className).toContain("ps-2.5");
    expect(groupItem.className).not.toContain("after:start-[1.125rem]");
    expect(threadItem.dataset.sidebarNesting).toBe("provider");
    expect(threadItem.className).toContain("ps-5");
    expect(threadItem.className).not.toContain("after:start-[1.125rem]");
  });

  it("lays out provider, folder, and thread rows as nested layers without horizontal overflow", async () => {
    using stack = new DisposableStack();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      boringSidebarEnabled: false,
      sidebarProjectSortOrder: "manual",
    });
    const remoteId = EnvironmentId.make("remote");
    const longProject = {
      ...project("layered-project"),
      title: "超长项目目录名称 with an intentionally long suffix",
      workspaceRoot: "C:\\Projects\\超长项目目录名称 with an intentionally long suffix",
    };
    const remoteProject = {
      ...project("remote-directory"),
      environmentId: remoteId,
      title: "Remote directory",
      workspaceRoot: "/projects/remote-directory",
    };
    const codex = ProviderInstanceId.make("codex");
    const thread = makeThreadFixture({
      environmentId: longProject.environmentId,
      id: ThreadId.make("layered-thread"),
      projectId: longProject.id,
      title:
        "超长线程标题 that should truncate without pushing status or controls out of the sidebar",
      providerInstanceId: codex,
      modelSelection: { instanceId: codex, model: "test-model" },
    });
    vi.mocked(useEnvironmentIdentities).mockReturnValue([
      { environmentId: longProject.environmentId, label: "Laptop" },
      { environmentId: remoteId, label: "Remote Studio" },
    ]);
    stack.defer(() => vi.mocked(useEnvironmentIdentities).mockRestore());
    vi.mocked(useProjects).mockReturnValue([longProject, remoteProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([thread]);
    vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(new Set([longProject.environmentId]));
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: longProject.environmentId, projectId: longProject.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });
    const layout = (width: "w-52" | "w-64") => (
      <SidebarProvider>
        <div data-testid="sidebar-frame" className={`${width} min-w-0 overflow-hidden`}>
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>
    );
    const spanWithText = (root: HTMLElement, text: string) =>
      [...root.querySelectorAll("span")].find((span) => span.textContent === text)!;

    await using screen = await render(layout("w-52"));
    const container = screen.container;
    await expect
      .poll(() => container.querySelector('[data-thread-item="local:layered-thread"]') !== null)
      .toBe(true);
    const providerButton = () =>
      container.querySelector<HTMLElement>('button[data-sidebar-row="provider:local:codex"]')!;
    const folderButton = () =>
      container.querySelector<HTMLElement>('button[data-folder-provider="local:codex"]')!;
    const threadItem = () =>
      container.querySelector<HTMLElement>('[data-thread-item="local:layered-thread"]')!;
    const threadSurface = () =>
      threadItem().querySelector<HTMLElement>('[data-testid="sidebar-row-card"]')!;

    expect(providerButton().getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    expect(folderButton().getBoundingClientRect().height).toBeGreaterThanOrEqual(36);
    expect(providerButton().getBoundingClientRect().left).toBeLessThan(
      folderButton().getBoundingClientRect().left,
    );
    expect(threadSurface().getBoundingClientRect().left).toBeGreaterThan(
      folderButton().getBoundingClientRect().left,
    );
    expect(threadItem().dataset.sidebarNesting).toBe("folder");
    const guide = getComputedStyle(threadItem(), "::after");
    expect(guide.width).toBe("1px");
    expect(guide.content).not.toBe("none");
    expect(guide.pointerEvents).toBe("none");
    expect(providerButton().scrollWidth).toBeLessThanOrEqual(providerButton().clientWidth);
    expect(folderButton().scrollWidth).toBeLessThanOrEqual(folderButton().clientWidth);
    expect(threadItem().scrollWidth).toBeLessThanOrEqual(threadItem().clientWidth);
    expect(getComputedStyle(spanWithText(providerButton(), "Laptop")).display).toBe("none");

    await screen.rerender(layout("w-64"));
    expect(getComputedStyle(spanWithText(providerButton(), "Laptop")).display).not.toBe("none");
    expect(providerButton().scrollWidth).toBeLessThanOrEqual(providerButton().clientWidth);
    expect(folderButton().scrollWidth).toBeLessThanOrEqual(folderButton().clientWidth);
    expect(threadItem().scrollWidth).toBeLessThanOrEqual(threadItem().clientWidth);
  });

  it("keeps provider and folder headers within narrow and default sidebars and swaps collapsed counts for the new-thread action", async () => {
    using stack = new DisposableStack();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());

    const codex = ProviderInstanceId.make("codex");
    const longProject = {
      ...project("long-directory"),
      title: "超长项目目录名称 with an intentionally long suffix",
      workspaceRoot: "C:\\Projects\\超长项目目录名称 with an intentionally long suffix",
    };
    const group: SidebarProjectSnapshot = {
      ...longProject,
      projectKey: `local:${longProject.workspaceRoot}`,
      displayName: longProject.title,
      groupedProjectCount: 1,
      environmentPresence: "local-only",
      allRemoteMembersAreDesktopLocal: false,
      allRemoteMembersAreWsl: false,
      memberProjects: [],
      memberProjectRefs: [scopeProjectRef(longProject.environmentId, longProject.id)],
      remoteEnvironmentLabels: [],
      pinned: true,
      archived: false,
    };
    const hiddenThreads = Array.from({ length: 1000 }, (_, index) =>
      makeThreadFixture({
        environmentId: longProject.environmentId,
        id: ThreadId.make(`hidden-${index}`),
        projectId: longProject.id,
        title: `Hidden thread ${index}`,
        providerInstanceId: codex,
        modelSelection: { instanceId: codex, model: "test-model" },
        ...(index === 0
          ? {
              runtime: {
                status: "running",
                activeRunId: null,
                providerInstanceId: codex,
                providerName: "Codex",
                lastError: null,
                updatedAt: "2026-01-01T00:00:00.000Z",
              },
            }
          : {}),
      }),
    );
    const folderRowId = "folder:local:codex:local:long-directory";
    const renderHeaders = (width: "w-52" | "w-64", hiddenCount: number) => (
      <SharedTooltipProvider>
        <div data-testid="header-frame" className={`${width} p-2`}>
          <ul className="flex flex-col gap-px">
            <SidebarProviderGroupHeader
              providerKey="local:codex"
              displayName="Long provider display name for layout"
              environmentLabel="Remote Studio"
              accentColor="#336699"
              count={hiddenCount}
              collapsed={false}
              onToggle={vi.fn()}
            />
            <SidebarProjectFolderHeader
              group={group}
              providerKey="local:codex"
              environmentId={longProject.environmentId}
              projectId={longProject.id}
              environmentLabel="Remote Studio Environment"
              canNewThread
              rowId={folderRowId}
              collapsed
              hiddenThreads={hiddenThreads.slice(0, hiddenCount)}
              onDragProject={undefined}
              draggedProject={undefined}
              onDropProject={vi.fn()}
              onToggle={vi.fn()}
              onNewThread={vi.fn()}
              onContextMenu={vi.fn()}
            />
          </ul>
        </div>
      </SharedTooltipProvider>
    );
    const spanWithText = (root: HTMLElement, text: string) =>
      [...root.querySelectorAll("span")].find((span) => span.textContent === text)!;

    await using screen = await render(renderHeaders("w-52", 1000));
    const container = screen.container;
    const frame = () => container.querySelector<HTMLElement>('[data-testid="header-frame"]')!;
    const providerButton = () =>
      frame().querySelector<HTMLElement>('button[data-sidebar-row="provider:local:codex"]')!;
    const folderButton = () => frame().querySelector<HTMLElement>("button[data-project-folder]")!;

    expect(providerButton().getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    expect(folderButton().getBoundingClientRect().height).toBeGreaterThanOrEqual(36);
    expect(providerButton().scrollWidth).toBeLessThanOrEqual(providerButton().clientWidth);
    expect(folderButton().scrollWidth).toBeLessThanOrEqual(folderButton().clientWidth);
    expect(providerButton().style.getPropertyValue("--sidebar-provider-accent")).toBe("#336699");
    expect(getComputedStyle(spanWithText(providerButton(), "Remote Studio")).display).toBe("none");
    expect(
      getComputedStyle(spanWithText(folderButton(), "Remote Studio Environment")).display,
    ).toBe("none");

    const providerCount = providerButton().querySelector<HTMLElement>('[aria-label="1000"]')!;
    const folderCount = folderButton().querySelector<HTMLElement>('[aria-label="1000"]')!;
    expect(providerCount.textContent).toBe("999+");
    expect(folderCount.textContent).toBe("999+");
    expect(folderCount.className).toContain("pointer-coarse:hidden");
    expect(
      [...folderButton().closest("li")!.querySelectorAll("span")].some((span) =>
        span.classList.contains("pointer-coarse:opacity-100"),
      ),
    ).toBe(true);

    if (!window.matchMedia("(pointer: coarse)").matches) {
      await userEvent.hover(folderButton());
      await vi.waitFor(() => expect(getComputedStyle(folderCount).display).toBe("none"));
      const action = frame().querySelector<HTMLElement>(
        `[data-sidebar-action-for="${folderRowId}"]`,
      )!;
      const actionHost = action.parentElement!;
      await vi.waitFor(() => expect(getComputedStyle(actionHost).opacity).toBe("1"));
      const actionIcon = action.querySelector("svg")!;
      const chevron = folderButton().lastElementChild!;
      expect(actionIcon.getBoundingClientRect().right).toBeLessThanOrEqual(
        chevron.getBoundingClientRect().left,
      );
      expect(folderButton().scrollWidth).toBeLessThanOrEqual(folderButton().clientWidth);

      await userEvent.unhover(folderButton());
      await vi.waitFor(() => expect(getComputedStyle(folderCount).display).not.toBe("none"));
      await act(() => action.focus());
      await vi.waitFor(() => expect(getComputedStyle(folderCount).display).toBe("none"));
      expect(getComputedStyle(actionHost).opacity).toBe("1");
      await act(() => action.blur());
    }

    await screen.rerender(renderHeaders("w-64", 999));
    expect(providerButton().scrollWidth).toBeLessThanOrEqual(providerButton().clientWidth);
    expect(folderButton().scrollWidth).toBeLessThanOrEqual(folderButton().clientWidth);
    expect(getComputedStyle(spanWithText(providerButton(), "Remote Studio")).display).not.toBe(
      "none",
    );
    expect(
      getComputedStyle(spanWithText(folderButton(), "Remote Studio Environment")).display,
    ).not.toBe("none");
    const providerCount999 = providerButton().querySelector<HTMLElement>('[aria-label="999"]')!;
    const folderCount999 = folderButton().querySelector<HTMLElement>('[aria-label="999"]')!;
    expect(providerCount999.textContent).toBe("999");
    expect(folderCount999.textContent).toBe("999");
  });
});

it("places the scheduled tasks shortcut in the sidebar footer utility bar and opens scheduled tasks", async () => {
  using stack = new DisposableStack();
  const previousSettings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(previousSettings));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    boringSidebarEnabled: false,
  });
  const activeProject = project("active");
  vi.mocked(useProjects).mockReturnValue([activeProject]);
  vi.mocked(useQuietThreadShells).mockReturnValue([]);
  vi.mocked(useHandleNewThread).mockReturnValue({
    activeDraftThread: null,
    activeThread: null,
    defaultProjectRef: {
      environmentId: activeProject.environmentId,
      projectId: activeProject.id,
    },
    defaultProjectFallbackReady: true,
    handleNewThread: vi.fn(),
    routeDraftId: null,
    routeThreadRef: null,
  });

  await using screen = await render(
    <SidebarProvider>
      <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
    </SidebarProvider>,
  );

  expect(screen.getByRole("link", { name: /Scheduled tasks/ }).query()).toBeNull();
  const button = screen.getByRole("button", { name: "Scheduled tasks" });
  await expect.element(button).toBeVisible();
  const buttonElement = button.element() as HTMLButtonElement;
  expect(buttonElement.closest('[data-slot="sidebar-footer"]')).not.toBeNull();

  await userEvent.click(button);
  await vi.waitFor(() =>
    expect(screen.router!.state.location.pathname).toBe("/settings/scheduled-tasks"),
  );
});

it("renders sidebar task step progress bars and shows step details on hover", async () => {
  await using screen = await render(
    <SharedTooltipProvider>
      <style>{appCss}</style>
      <SidebarThreadStepProgress
        steps={[
          { text: "Inspect code", status: "completed" },
          { text: "Implement progress bar", status: "running" },
          { text: "Verify build", status: "failed" },
          { text: "Ship release", status: "pending" },
        ]}
      />
    </SharedTooltipProvider>,
  );

  const list = screen.getByRole("list", { name: "Task steps" });
  await expect.element(list).toBeVisible();
  const items = [...screen.container.querySelectorAll<HTMLElement>('[role="listitem"]')];
  expect(items.map((item) => item.dataset.stepStatus)).toEqual([
    "completed",
    "running",
    "failed",
    "pending",
  ]);

  await userEvent.hover(items[1]!);
  await vi.waitFor(() => {
    const popupText = [...document.querySelectorAll<HTMLElement>('[data-slot="tooltip-popup"]')]
      .map((element) => element.textContent ?? "")
      .join(" ");
    expect(popupText).toContain("Step 2/4 · Running");
    expect(popupText).toContain("Implement progress bar");
  });

  await using emptyScreen = await render(
    <SharedTooltipProvider>
      <SidebarThreadStepProgress steps={[]} />
    </SharedTooltipProvider>,
  );
  expect(
    emptyScreen.container.querySelector('[data-testid="sidebar-thread-step-progress"]'),
  ).toBeNull();
});
