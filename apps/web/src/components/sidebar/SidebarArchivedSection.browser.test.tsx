import type { ArchivedSnapshotEntry } from "@t3tools/client-runtime/state/threads";
import type { ProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ArchivedShellSnapshot,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import { AsyncResult } from "effect/reactivity";
import { mSource } from "gt-react";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, render, stubGlobal } from "../../../test/render";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { useUiStateStore } from "../../uiStateStore";
import { toastManager } from "../ui/toast";
import type { SidebarProviderEntry } from "./SidebarThreadRow";
import { SidebarArchivedSection } from "./SidebarArchivedSection";
import { buildSidebarArchivedTree, type SidebarArchivedTree } from "./SidebarArchivedSection.logic";

const state = vi.hoisted(() => ({
  unarchiveThread: vi.fn(),
  confirmAndDeleteThread: vi.fn(),
  contextMenuShow: vi.fn(),
  refresh: vi.fn(),
  localApi: null as {
    contextMenu: { show: (...args: unknown[]) => Promise<string | null> };
  } | null,
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- browser component test isolates thread action hooks
vi.mock("../../hooks/useThreadActions", () => ({
  useThreadActions: () => ({
    unarchiveThread: state.unarchiveThread,
    confirmAndDeleteThread: state.confirmAndDeleteThread,
  }),
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- browser component test isolates desktop context menu bridge
vi.mock("../../localApi", () => ({
  readLocalApi: () => state.localApi,
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- browser component test stubs decorative icon component
vi.mock("../chat/ProviderInstanceIcon", () => ({ ProviderInstanceIcon: () => null }));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- browser component test stubs decorative favicon component
vi.mock("../ProjectFavicon", () => ({ ProjectFavicon: () => null }));

const local = EnvironmentId.make("local");
const alphaId = ProjectId.make("alpha");
const codex = ProviderInstanceId.make("codex");
const dsh = ProviderInstanceId.make("dsh");

const groupingSettings: ProjectGroupingSettings = {
  sidebarProjectGroupingMode: "repository",
  sidebarProjectGroupingOverrides: {},
};

function rawProject(
  id: ProjectId,
  title: string,
): OrchestrationV2ArchivedShellSnapshot["projects"][number] {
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
  projectId?: ProjectId;
  instanceId: ProviderInstanceId;
  title: string;
  archivedAt?: string;
  createdAt?: string;
}): OrchestrationV2ThreadShell {
  return {
    ...makeThreadProjectionFixture().thread,
    id: ThreadId.make(input.id),
    projectId: input.projectId ?? alphaId,
    title: input.title,
    providerInstanceId: input.instanceId,
    modelSelection: { instanceId: input.instanceId, model: "test-model" },
    status: "idle",
    latestRunId: null,
    activeRunId: null,
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: DateTime.makeUnsafe(input.createdAt ?? "2026-01-01T00:00:00.000Z"),
    archivedAt: DateTime.makeUnsafe(input.archivedAt ?? "2026-12-20T10:00:00.000Z"),
  };
}

function snapshotEntry(
  projects: OrchestrationV2ArchivedShellSnapshot["projects"],
  threads: OrchestrationV2ArchivedShellSnapshot["threads"],
): ArchivedSnapshotEntry {
  return {
    environmentId: local,
    snapshot: {
      projects,
      threads,
    } as unknown as OrchestrationV2ArchivedShellSnapshot,
  };
}

function buildTree(input: {
  readonly snapshots: ReadonlyArray<ArchivedSnapshotEntry>;
  readonly providerOrder?: readonly string[];
  readonly environmentLabels?: ReadonlyMap<EnvironmentId, string>;
  readonly excludedEnvironmentIds?: ReadonlySet<EnvironmentId>;
}): SidebarArchivedTree {
  return buildSidebarArchivedTree({
    snapshots: input.snapshots,
    liveProjects: [],
    projectGroups: [],
    projectScopeKeys: [],
    excludedEnvironmentIds: input.excludedEnvironmentIds ?? new Set(),
    groupingSettings,
    primaryEnvironmentId: local,
    environmentLabelById: input.environmentLabels ?? new Map([[local, "Local"]]),
    providerOrder: input.providerOrder ?? [],
    resolve: mSource,
  });
}

function providerEntry(instanceId: ProviderInstanceId, displayName: string): SidebarProviderEntry {
  return {
    instanceId,
    driverKind: ProviderDriverKind.make("codex"),
    enabled: true,
    displayName,
    accentColor: undefined,
    acpRegistryAgentId: undefined,
    acpRegistryIconUrl: undefined,
    models: [],
  };
}

function providerEntries(): ReadonlyMap<string, ReadonlyMap<string, SidebarProviderEntry>> {
  return new Map<string, ReadonlyMap<string, SidebarProviderEntry>>([
    [
      local,
      new Map([
        [codex, providerEntry(codex, "Codex")],
        [dsh, providerEntry(dsh, "DeepSeek")],
      ]),
    ],
  ]);
}

function SectionHarness(props: {
  readonly tree: SidebarArchivedTree;
  readonly error?: string | null;
  readonly isLoading?: boolean;
  readonly onRefresh?: () => void;
  readonly providerEntries?: ReadonlyMap<string, ReadonlyMap<string, SidebarProviderEntry>>;
  readonly environmentLabels?: ReadonlyMap<EnvironmentId, string>;
}) {
  const [collapsed, setCollapsed] = useState<readonly string[]>([]);
  const environmentLabels = props.environmentLabels ?? new Map([[local, "Local"]]);
  return (
    <SidebarArchivedSection
      tree={props.tree}
      error={props.error ?? null}
      isLoading={props.isLoading ?? false}
      onRefresh={props.onRefresh ?? state.refresh}
      collapsedProviderKeys={collapsed}
      onToggleProviderGroup={(key) =>
        setCollapsed((current) =>
          current.includes(key) ? current.filter((entry) => entry !== key) : [...current, key],
        )
      }
      providerEntriesByEnvironment={props.providerEntries ?? providerEntries()}
      environmentLabelById={environmentLabels}
      onProjectContextMenu={() => {}}
    />
  );
}

function resetState() {
  state.unarchiveThread.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.confirmAndDeleteThread.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.contextMenuShow.mockReset();
  state.refresh.mockReset();
  state.localApi = { contextMenu: { show: state.contextMenuShow } };
}

describe("SidebarArchivedSection", () => {
  it("does not render without archived content or an error", async () => {
    resetState();
    const tree = buildTree({ snapshots: [] });
    await using screen = await render(<SectionHarness tree={tree} />);
    expect(screen.container.querySelector('[data-testid="sidebar-archived-section"]')).toBeNull();
  });

  it("renders provider, folder and thread layers and collapses them independently", async () => {
    resetState();
    using stack = new DisposableStack();
    const initialUi = useUiStateStore.getState();
    stack.defer(() => useUiStateStore.setState(initialUi, true));
    useUiStateStore.setState({ projectExpandedById: {} });

    const projects = [rawProject(alphaId, "T3 Code")];
    const tree = buildTree({
      snapshots: [
        snapshotEntry(projects, [
          rawArchivedThread({
            id: "older-codex",
            instanceId: codex,
            title: "Older Codex",
            archivedAt: "2026-12-20T09:00:00.000Z",
          }),
          rawArchivedThread({
            id: "newer-codex",
            instanceId: codex,
            title: "Newer Codex",
            archivedAt: "2026-12-20T11:00:00.000Z",
          }),
          rawArchivedThread({
            id: "dsh-thread",
            instanceId: dsh,
            title: "DeepSeek thread",
            archivedAt: "2026-12-20T10:00:00.000Z",
          }),
        ]),
      ],
      providerOrder: [`${local}:codex`, `${local}:dsh`],
    });

    await using screen = await render(<SectionHarness tree={tree} />);
    const container = screen.container;
    await expect.element(screen.getByTestId("sidebar-archived-section")).toBeVisible();
    expect(
      container.querySelector('[data-testid="sidebar-archived-section"]')?.textContent,
    ).toContain("Archived");
    expect(
      container.querySelector('[data-testid="sidebar-archived-section"]')?.textContent,
    ).toContain("3");

    const allRows = [...container.querySelectorAll<HTMLElement>("[data-sidebar-row]")].map(
      (row) => row.dataset.sidebarRow,
    );
    expect(new Set(allRows).size).toBe(allRows.length);
    expect(allRows.indexOf("provider:archived:local:codex")).toBeLessThan(
      allRows.indexOf("provider:archived:local:dsh"),
    );
    expect(
      container.querySelectorAll<HTMLElement>('[data-testid="sidebar-archived-row"]'),
    ).toHaveLength(3);

    const codexFolder = container.querySelector<HTMLElement>(
      '[data-sidebar-row="folder:archived:local:codex:local:/projects/alpha"]',
    );
    expect(codexFolder?.dataset.sidebarParent).toBe("provider:archived:local:codex");
    const codexRows = [
      ...container.querySelectorAll<HTMLElement>(
        '[data-testid="sidebar-archived-row"][data-sidebar-parent="folder:archived:local:codex:local:/projects/alpha"]',
      ),
    ];
    expect(codexRows.map((row) => row.dataset.sidebarRow)).toEqual([
      "archived:local:newer-codex",
      "archived:local:older-codex",
    ]);

    const sectionButton = container.querySelector<HTMLButtonElement>(
      '[data-testid="sidebar-archived-section"]',
    )!;
    await userEvent.click(sectionButton);
    expect(container.querySelectorAll('[data-testid="sidebar-archived-row"]')).toHaveLength(0);
    await userEvent.click(sectionButton);
    await expect
      .poll(() => container.querySelectorAll('[data-testid="sidebar-archived-row"]').length)
      .toBe(3);

    const codexProviderButton = container.querySelector<HTMLButtonElement>(
      '[data-sidebar-row="provider:archived:local:codex"]',
    )!;
    await userEvent.click(codexProviderButton);
    expect(
      container.querySelector(
        '[data-testid="sidebar-archived-row"][data-sidebar-row="archived:local:newer-codex"]',
      ),
    ).toBeNull();
    expect(
      container.querySelector(
        '[data-testid="sidebar-archived-row"][data-sidebar-row="archived:local:dsh-thread"]',
      ),
    ).not.toBeNull();
    await userEvent.click(codexProviderButton);

    const folderButton = container.querySelector<HTMLButtonElement>(
      '[data-sidebar-row="folder:archived:local:codex:local:/projects/alpha"]',
    )!;
    await userEvent.click(folderButton);
    expect(
      container.querySelector(
        '[data-testid="sidebar-archived-row"][data-sidebar-row="archived:local:newer-codex"]',
      ),
    ).toBeNull();
    await userEvent.click(folderButton);
    await expect
      .poll(() => container.querySelectorAll('[data-testid="sidebar-archived-row"]').length)
      .toBe(3);
  });

  it("unarchives on click and routes context menu unarchive/delete through thread actions", async () => {
    resetState();
    const target = scopeThreadRef(local, ThreadId.make("thread-action"));
    const projects = [rawProject(alphaId, "T3 Code")];
    const tree = buildTree({
      snapshots: [
        snapshotEntry(projects, [
          rawArchivedThread({ id: "thread-action", instanceId: codex, title: "Action thread" }),
        ]),
      ],
    });
    await using screen = await render(<SectionHarness tree={tree} />);
    const container = screen.container;

    const row = () => screen.getByRole("button", { name: "Action thread" });
    await userEvent.click(row());
    await vi.waitFor(() =>
      expect(state.unarchiveThread).toHaveBeenCalledExactlyOnceWith(target, { navigate: true }),
    );

    state.unarchiveThread.mockClear();
    state.contextMenuShow.mockResolvedValueOnce("unarchive");
    await act(() => {
      row()
        .element()
        .dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: 20,
            clientY: 30,
            button: 2,
          }),
        );
    });
    await vi.waitFor(() =>
      expect(state.unarchiveThread).toHaveBeenCalledExactlyOnceWith(target, { navigate: true }),
    );
    expect(state.contextMenuShow).toHaveBeenCalledWith(
      [
        { id: "unarchive", label: "Unarchive" },
        { id: "delete", label: "Delete", destructive: true },
      ],
      { x: 20, y: 30 },
      expect.any(String),
    );

    state.unarchiveThread.mockClear();
    state.contextMenuShow.mockResolvedValueOnce("delete");
    await act(() => {
      row()
        .element()
        .dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: 40,
            clientY: 50,
            button: 2,
          }),
        );
    });
    await vi.waitFor(() =>
      expect(state.confirmAndDeleteThread).toHaveBeenCalledExactlyOnceWith(target, "Action thread"),
    );
    expect(state.unarchiveThread).not.toHaveBeenCalled();

    state.localApi = null;
    state.contextMenuShow.mockClear();
    state.unarchiveThread.mockClear();
    state.confirmAndDeleteThread.mockClear();
    await act(() => {
      row()
        .element()
        .dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: 10,
            clientY: 10,
            button: 2,
          }),
        );
    });
    expect(state.contextMenuShow).not.toHaveBeenCalled();
    expect(state.unarchiveThread).not.toHaveBeenCalled();
    expect(state.confirmAndDeleteThread).not.toHaveBeenCalled();
    expect(
      container.querySelector('[data-sidebar-row="provider:archived:local:codex"]'),
    ).not.toBeNull();
  });

  it("prevents duplicate actions, clears pending state after failure, and reports the error", async () => {
    resetState();
    using stack = new DisposableStack();
    const addToast = vi.spyOn(toastManager, "add").mockReturnValue("test-toast" as never);
    stack.defer(() => addToast.mockRestore());

    let resolveAction!: (value: unknown) => void;
    const pending = new Promise((resolve) => {
      resolveAction = resolve;
    });
    state.unarchiveThread.mockReturnValueOnce(pending);

    const projects = [rawProject(alphaId, "T3 Code")];
    const tree = buildTree({
      snapshots: [
        snapshotEntry(projects, [
          rawArchivedThread({ id: "thread-failure", instanceId: codex, title: "Failure thread" }),
        ]),
      ],
    });
    await using screen = await render(<SectionHarness tree={tree} />);
    const row = screen.container.querySelector<HTMLElement>(
      '[data-testid="sidebar-archived-row"]',
    )!;

    await act(() => {
      row.click();
      row.click();
    });
    expect(state.unarchiveThread).toHaveBeenCalledTimes(1);
    expect(row.getAttribute("aria-busy")).toBe("true");
    expect(row.getAttribute("aria-disabled")).toBe("true");

    await act(async () => {
      resolveAction(AsyncResult.failure(Cause.fail(new Error("Archive failed"))));
      await pending;
    });
    await vi.waitFor(() => expect(row.getAttribute("aria-busy")).toBeNull());
    expect(row.getAttribute("aria-disabled")).toBeNull();
    expect(addToast).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
        title: "Failed to unarchive thread",
      }),
    );

    state.unarchiveThread.mockResolvedValueOnce(AsyncResult.success(undefined));
    await userEvent.click(row);
    await vi.waitFor(() => expect(state.unarchiveThread).toHaveBeenCalledTimes(2));
  });

  it("mounts archived rows in 50-row chunks and mounts a chunk only near the viewport", async () => {
    resetState();
    class FakeIntersectionObserver {
      static instances: FakeIntersectionObserver[] = [];
      readonly targets: Element[] = [];
      readonly callback: IntersectionObserverCallback;

      constructor(callback: IntersectionObserverCallback) {
        this.callback = callback;
        FakeIntersectionObserver.instances.push(this);
      }

      observe(target: Element) {
        this.targets.push(target);
      }

      unobserve(target: Element) {
        const index = this.targets.indexOf(target);
        if (index >= 0) this.targets.splice(index, 1);
      }

      disconnect() {
        this.targets.length = 0;
      }

      takeRecords() {
        return [];
      }

      trigger(target: Element, isIntersecting: boolean) {
        this.callback(
          [
            {
              target,
              isIntersecting,
              boundingClientRect: { height: 2000 } as DOMRectReadOnly,
            } as IntersectionObserverEntry,
          ],
          this as unknown as IntersectionObserver,
        );
      }
    }

    using _io = stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    const projects = [rawProject(alphaId, "T3 Code")];
    const threads = Array.from({ length: 120 }, (_, index) =>
      rawArchivedThread({
        id: `bulk-${String(index).padStart(3, "0")}`,
        instanceId: codex,
        title: `Bulk thread ${index}`,
        archivedAt: `2026-12-20T10:${String(index % 60).padStart(2, "0")}:00.000Z`,
      }),
    );
    const tree = buildTree({ snapshots: [snapshotEntry(projects, threads)] });
    await using screen = await render(<SectionHarness tree={tree} />);
    const rows = () =>
      screen.container.querySelectorAll('[data-testid="sidebar-archived-row"]').length;
    expect(rows()).toBe(50);
    const observer = FakeIntersectionObserver.instances[0]!;
    expect(observer.targets).toHaveLength(3);

    await act(() => observer.trigger(observer.targets[1]!, true));
    expect(rows()).toBe(100);
    await act(() => observer.trigger(observer.targets[1]!, false));
    expect(rows()).toBe(50);
  });

  it("keeps the section visible while a failed archive load retries, then hides an empty result", async () => {
    resetState();
    const tree = buildTree({ snapshots: [] });
    const renderSection = (error: string | null, isLoading: boolean) => (
      <SectionHarness tree={tree} error={error} isLoading={isLoading} onRefresh={state.refresh} />
    );

    await using screen = await render(renderSection("Failed to load archived threads.", false));
    const container = screen.container;
    await expect.element(screen.getByTestId("sidebar-archived-section")).toBeVisible();
    const retry = screen.getByRole("button", { name: "Could not load archived threads. Retry" });
    await userEvent.click(retry);
    expect(state.refresh).toHaveBeenCalledOnce();

    await screen.rerender(renderSection("Failed to load archived threads.", true));
    await expect.element(screen.getByRole("status")).toHaveTextContent("Loading");
    expect(
      container.querySelector<HTMLButtonElement>('[data-sidebar-row="archived:error"]')?.disabled,
    ).toBe(true);

    await screen.rerender(renderSection(null, false));
    await vi.waitFor(() =>
      expect(container.querySelector('[data-testid="sidebar-archived-section"]')).toBeNull(),
    );
  });

  it("falls back to the provider row when archived project or provider metadata is missing", async () => {
    resetState();
    const tree = buildTree({
      snapshots: [
        snapshotEntry(
          [],
          [
            rawArchivedThread({
              id: "missing-project",
              projectId: ProjectId.make("missing-project"),
              instanceId: dsh,
              title: "Fallback thread",
            }),
          ],
        ),
      ],
    });
    await using screen = await render(<SectionHarness tree={tree} providerEntries={new Map()} />);
    const row = screen.container.querySelector<HTMLElement>(
      '[data-testid="sidebar-archived-row"]',
    )!;
    expect(row.dataset.sidebarParent).toBe("provider:archived:local:dsh");
    expect(row.dataset.sidebarNesting).toBe("provider");
    expect(screen.container.querySelector('[data-testid="sidebar-project-folder"]')).toBeNull();
    expect(
      screen.container.querySelector('[data-sidebar-row="provider:archived:local:dsh"]')
        ?.textContent,
    ).toContain("dsh");
  });
});
