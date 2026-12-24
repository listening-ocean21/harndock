import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { NodeId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import {
  at,
  makeWorkflowAgent,
  makeWorkflowCoordinator,
  makeWorkflowProjection,
  workflowEnvironmentId,
  workflowThreadId,
} from "../../../test/workflowFixtures";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useWorkflowDetailsStore } from "../../state/workflowDetailsStore";
import { ThreadDetailsWorkflowPanel } from "./ThreadDetailsWorkflowPanel";

const state = vi.hoisted(() => ({
  query: {
    data: null as unknown,
    error: null as string | null,
    isPending: false,
    isSuccess: false,
    refresh: vi.fn(),
  },
  nowSecond: 5_000,
  nowSecondArgs: [] as boolean[],
  canOperateWorkflow: true,
  permissionAtoms: [] as unknown[],
  stopCalls: [] as unknown[],
  stopFails: false,
  stopDeferred: null as Promise<{ readonly _tag: "Success" | "Failure" }> | null,
  toasts: [] as unknown[],
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- browser component test isolates environment query hook
vi.mock(import("../../state/query"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentQuery: (() => state.query) as never,
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- browser component test isolates atom command dispatch
vi.mock(import("../../state/use-atom-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAtomCommand: (() => async (value: unknown) => {
    state.stopCalls.push(value);
    const deferred = state.stopDeferred;
    state.stopDeferred = null;
    if (deferred !== null) return await deferred;
    return { _tag: state.stopFails ? "Failure" : "Success" };
  }) as never,
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- browser component test isolates environment scope hook
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: (() => true) as never,
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- browser component test isolates thread shell lookup
vi.mock(import("../../state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  useQuietThreadShell: (() => null) as never,
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- browser component test isolates primary settings hook
vi.mock(import("../../hooks/useSettings"), async (importOriginal) => ({
  ...(await importOriginal()),
  usePrimarySettings: ((
    selector?: (settings: { readonly timestampFormat: "locale" }) => unknown,
  ) => {
    const settings = { timestampFormat: "locale" } as const;
    return selector ? selector(settings) : settings;
  }) as never,
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- browser component test pins relative second clock
vi.mock("../../hooks/useNowSecond", () => ({
  useNowSecond: ((live = true) => {
    state.nowSecondArgs.push(live);
    return live ? state.nowSecond : 0;
  }) as never,
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- browser component test isolates permission atom reads
vi.mock(import("@effect/atom-react"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAtomValue: ((atom: unknown) => {
    state.permissionAtoms.push(atom);
    return state.canOperateWorkflow;
  }) as never,
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- browser component test captures toast notifications
vi.mock("../ui/toast", () => ({
  toastManager: { add: (value: unknown) => state.toasts.push(value) },
}));

const threadRef = scopeThreadRef(workflowEnvironmentId, workflowThreadId);
const threadKey = scopedThreadKey(threadRef);

function setup(projection: unknown) {
  state.query = {
    data: projection,
    error: null,
    isPending: false,
    isSuccess: true,
    refresh: vi.fn(),
  };
  state.nowSecond = 5_000;
  state.nowSecondArgs = [];
  state.canOperateWorkflow = true;
  state.permissionAtoms = [];
  state.stopCalls = [];
  state.stopFails = false;
  state.stopDeferred = null;
  state.toasts = [];
  useWorkflowDetailsStore.setState(useWorkflowDetailsStore.getInitialState(), true);
}

function renderPanel() {
  return render(
    <ThreadDetailsWorkflowPanel
      environmentId={workflowEnvironmentId}
      threadId={workflowThreadId}
    />,
    { router: `/local/${workflowThreadId}` },
  );
}

describe("ThreadDetailsWorkflowPanel", () => {
  it("shows zero-valued workflow and agent metrics instead of hiding them", async () => {
    const agent = makeWorkflowAgent(0, "completed", {
      label: "Zero agent",
      phaseIndex: 0,
      phaseTitle: "Plan",
      cached: true,
      model: "gpt-5",
      effort: "high",
      speed: "fast",
      attempt: 0,
      totalTokens: 0,
      toolCalls: 0,
      durationMs: 0,
      queuedAt: 0,
      startedAt: 0,
      completedAt: 0,
      prompt: "Inspect the workflow",
      result: "All clear",
    });
    const coordinator = makeWorkflowCoordinator(
      "coord:zero",
      {
        name: "Zero workflow",
        phases: [{ index: 0, title: "Plan" }],
        agents: [agent],
        totalTokens: 0,
        toolCalls: 0,
        durationMs: 0,
      },
      {
        status: "completed",
        startedAt: at(1_000),
        completedAt: at(2_000),
      },
    );
    setup(makeWorkflowProjection([coordinator]));
    useWorkflowDetailsStore.getState().setSelection(workflowEnvironmentId, workflowThreadId, {
      coordinatorId: coordinator.id,
      agentIndex: 0,
    });

    await using screen = await renderPanel();

    await expect.element(screen.getByText("Task preview", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Inspect the workflow", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("All clear", { exact: true })).toBeVisible();
    const agentRow = screen.container.querySelector<HTMLButtonElement>(
      'button[aria-pressed="true"]',
    );
    expect(agentRow?.textContent).toContain("Zero agent");
    expect(agentRow?.textContent).toContain("gpt-5");
    expect(screen.container.querySelector('[aria-label^="Open workflow child thread"]')).toBeNull();
    expect(screen.container.querySelector('[aria-label^="Open agent child thread"]')).toBeNull();
    expect(screen.container.querySelector('[aria-label^="Stop workflow"]')).toBeNull();
    const panel = screen.container.querySelector<HTMLElement>("[data-thread-workflow-panel]");
    const detail = screen.container.querySelector<HTMLElement>("[data-workflow-agent-detail]");
    expect(panel).not.toBeNull();
    expect(detail).not.toBeNull();

    const facts = new Map(
      [...detail!.querySelectorAll("dt")].map((term) => [
        term.textContent,
        term.nextElementSibling?.textContent,
      ]),
    );
    expect(facts.get("Attempt")).toBe("0");
    expect(facts.get("Cached")).toBe("true");
    expect(detail!.textContent).not.toContain("Cached Cached");
    expect(facts.get("Tokens")).toBe("0");
    expect(facts.get("Tool calls")).toBe("0");
    expect(facts.get("Recorded duration")).toBe("0ms");
    expect(facts.get("Model")).toBe("gpt-5");

    const panelText = panel!.textContent?.replace(/\s+/g, " ") ?? "";
    expect(panelText).toContain("Recorded duration 0ms");
    expect(panelText.match(/Recorded duration/g)).toHaveLength(2);
    expect(panelText).toContain("Tokens 0");
    expect(panelText).toContain("Tool calls 0");
  });

  it("ticks only an active coordinator and shows agent model and elapsed in the list", async () => {
    const agent = makeWorkflowAgent(0, "running", {
      label: "Active agent",
      phaseIndex: 0,
      phaseTitle: "Plan",
      model: "gpt-5",
      startedAt: 1_000,
    });
    const coordinator = makeWorkflowCoordinator(
      "coord:active",
      {
        name: "Active flow",
        phases: [{ index: 0, title: "Plan" }],
        agents: [agent],
      },
      {
        status: "running",
        startedAt: at(1_000),
      },
    );
    setup(makeWorkflowProjection([coordinator]));
    useWorkflowDetailsStore.getState().setSelection(workflowEnvironmentId, workflowThreadId, {
      coordinatorId: coordinator.id,
    });
    await using screen = await renderPanel();

    await expect.element(screen.getByRole("heading", { name: "Active flow" })).toBeVisible();
    const agentRow = () =>
      [...screen.container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find(
        (button) => button.textContent?.includes("Active agent"),
      );
    await vi.waitFor(() => {
      expect(agentRow()?.textContent).toContain("gpt-5");
      expect(agentRow()?.textContent).toContain("4s");
    });
    expect(state.nowSecondArgs.some((live) => live === true)).toBe(true);

    state.nowSecond = 6_500;
    await screen.rerender(
      <ThreadDetailsWorkflowPanel
        environmentId={workflowEnvironmentId}
        threadId={workflowThreadId}
      />,
    );
    await vi.waitFor(() => expect(agentRow()?.textContent).toContain("5.5s"));
  });

  it("stops the selected workflow for the current environment and coordinator and reports failures", async () => {
    const claude = ProviderDriverKind.make("claudeAgent");
    const first = makeWorkflowCoordinator(
      "coord:stop",
      { name: "Deploy A", phases: [], agents: [] },
      {
        status: "running",
        origin: "provider_native",
        driver: claude,
        nativeTaskRef: { driver: claude, nativeId: "native-task-deploy-a", strength: "strong" },
        startedAt: at(1_000),
      },
    );
    const second = makeWorkflowCoordinator(
      "coord:stop-b",
      { name: "Deploy B", phases: [], agents: [] },
      {
        status: "running",
        origin: "provider_native",
        driver: claude,
        nativeTaskRef: { driver: claude, nativeId: "native-task-deploy-b", strength: "strong" },
        startedAt: at(2_000),
      },
    );
    setup(makeWorkflowProjection([first, second]));
    useWorkflowDetailsStore.getState().setSelection(workflowEnvironmentId, workflowThreadId, {
      coordinatorId: first.id,
    });
    await using screen = await renderPanel();

    const stopFirst = screen.getByRole("button", { name: "Stop workflow Deploy A" });
    await expect.element(stopFirst).toBeVisible();
    let resolveStop!: (result: { readonly _tag: "Success" }) => void;
    state.stopDeferred = new Promise((resolve) => {
      resolveStop = resolve;
    });
    await stopFirst.click();
    await vi.waitFor(() =>
      expect(state.stopCalls).toEqual([
        {
          environmentId: workflowEnvironmentId,
          input: { threadId: workflowThreadId, subagentId: first.id },
        },
      ]),
    );
    await expect.element(stopFirst).toBeDisabled();
    (stopFirst.element() as HTMLElement).click();
    await Promise.resolve();
    expect(state.stopCalls).toHaveLength(1);
    resolveStop({ _tag: "Success" });
    await expect.element(stopFirst).toBeEnabled();

    await screen.getByRole("button", { name: /^Deploy B/ }).click();
    await expect.element(screen.getByRole("heading", { name: "Deploy B" })).toBeVisible();
    const stopSecond = screen.getByRole("button", { name: "Stop workflow Deploy B" });
    await expect.element(stopSecond).toBeVisible();
    await stopSecond.click();
    await vi.waitFor(() =>
      expect(state.stopCalls).toEqual([
        {
          environmentId: workflowEnvironmentId,
          input: { threadId: workflowThreadId, subagentId: first.id },
        },
        {
          environmentId: workflowEnvironmentId,
          input: { threadId: workflowThreadId, subagentId: second.id },
        },
      ]),
    );
    const expectedPermissionAtom =
      orchestrationEnvironment.stopWorkflow.permissionAtom(workflowEnvironmentId);
    expect(state.permissionAtoms.length).toBeGreaterThan(0);
    expect(state.permissionAtoms).toContain(expectedPermissionAtom);

    await expect.element(stopSecond).toBeEnabled();
    state.stopFails = true;
    await stopSecond.click();
    await vi.waitFor(() =>
      expect(state.toasts).toEqual([{ type: "error", title: "Could not stop workflow" }]),
    );

    state.canOperateWorkflow = false;
    await screen.rerender(
      <ThreadDetailsWorkflowPanel
        environmentId={workflowEnvironmentId}
        threadId={workflowThreadId}
      />,
    );
    await expect
      .element(screen.getByRole("button", { name: "Stop workflow Deploy A" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Stop workflow Deploy B" }))
      .not.toBeInTheDocument();
  });

  it("keeps the current selection while loading fails and retries the read", async () => {
    const selectedCoordinatorId = NodeId.make("coord:kept");
    useWorkflowDetailsStore.getState().setSelection(workflowEnvironmentId, workflowThreadId, {
      coordinatorId: selectedCoordinatorId,
      agentIndex: 2,
    });
    state.query = {
      data: null,
      error: null,
      isPending: true,
      isSuccess: false,
      refresh: vi.fn(),
    };
    await using screen = await renderPanel();

    await expect.element(screen.getByText("Loading workflow…", { exact: true })).toBeVisible();
    expect(useWorkflowDetailsStore.getState().byThread[threadKey]?.selection).toEqual({
      environmentId: workflowEnvironmentId,
      threadId: workflowThreadId,
      coordinatorId: selectedCoordinatorId,
      agentIndex: 2,
    });

    const refresh = vi.fn();
    state.query = {
      data: null,
      error: "Offline",
      isPending: false,
      isSuccess: false,
      refresh,
    };
    await screen.rerender(
      <ThreadDetailsWorkflowPanel
        environmentId={workflowEnvironmentId}
        threadId={workflowThreadId}
      />,
    );

    await expect
      .element(screen.getByText("Could not load workflow", { exact: true }))
      .toBeVisible();
    expect(useWorkflowDetailsStore.getState().byThread[threadKey]?.selection).toEqual({
      environmentId: workflowEnvironmentId,
      threadId: workflowThreadId,
      coordinatorId: selectedCoordinatorId,
      agentIndex: 2,
    });

    await screen.getByRole("button", { name: "Retry", exact: true }).click();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("keeps pending selections and falls back only after a successful refresh confirms removal", async () => {
    const older = makeWorkflowCoordinator(
      "coord:older",
      {
        name: "Older flow",
        phases: [{ index: 0, title: "Plan" }],
        agents: [
          makeWorkflowAgent(0, "completed", {
            label: "Older agent",
            phaseIndex: 0,
            phaseTitle: "Plan",
            model: "gpt-4",
          }),
        ],
      },
      {
        status: "completed",
        startedAt: at(1_000),
        completedAt: at(2_000),
        updatedAt: at(2_000),
      },
    );
    const newer = makeWorkflowCoordinator(
      "coord:newer",
      { name: "Newer flow", phases: [], agents: [] },
      {
        status: "completed",
        startedAt: at(2_000),
        completedAt: at(3_000),
        updatedAt: at(3_000),
      },
    );
    setup(makeWorkflowProjection([older, newer]));
    await using screen = await renderPanel();

    await vi.waitFor(() =>
      expect(useWorkflowDetailsStore.getState().byThread[threadKey]?.selection).toEqual({
        environmentId: workflowEnvironmentId,
        threadId: workflowThreadId,
        coordinatorId: newer.id,
      }),
    );
    const runGroup = screen.container.querySelector<HTMLElement>(
      '[role="group"][aria-label="Workflow runs"]',
    );
    expect(runGroup).not.toBeNull();
    const runButtons = [...runGroup!.querySelectorAll<HTMLButtonElement>("button")];
    expect(runButtons).toHaveLength(2);
    expect(runButtons[0]!.textContent).toContain("Newer flow");
    expect(runButtons[0]!.getAttribute("aria-pressed")).toBe("true");
    expect(runButtons[1]!.textContent).toContain("Older flow");
    expect(runButtons[1]!.getAttribute("aria-pressed")).toBe("false");

    await runButtons[1]!.click();
    await vi.waitFor(() =>
      expect(useWorkflowDetailsStore.getState().byThread[threadKey]?.selection).toEqual({
        environmentId: workflowEnvironmentId,
        threadId: workflowThreadId,
        coordinatorId: older.id,
      }),
    );
    const agentButton = () =>
      [...screen.container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find(
        (button) => button.textContent?.includes("Older agent"),
      );
    expect(agentButton()).toBeDefined();
    await agentButton()!.click();
    await vi.waitFor(() =>
      expect(useWorkflowDetailsStore.getState().byThread[threadKey]?.selection).toEqual({
        environmentId: workflowEnvironmentId,
        threadId: workflowThreadId,
        coordinatorId: older.id,
        agentIndex: 0,
      }),
    );
    await expect.element(screen.getByText("Task preview", { exact: true })).toBeVisible();

    const olderWithoutAgents = makeWorkflowCoordinator(
      "coord:older",
      {
        name: "Older flow",
        phases: [{ index: 0, title: "Plan" }],
        agents: [],
      },
      {
        status: "completed",
        startedAt: at(1_000),
        completedAt: at(2_000),
        updatedAt: at(2_000),
      },
    );
    state.query = {
      data: makeWorkflowProjection([olderWithoutAgents, newer]),
      error: null,
      isPending: true,
      isSuccess: false,
      refresh: vi.fn(),
    };
    await screen.rerender(
      <ThreadDetailsWorkflowPanel
        environmentId={workflowEnvironmentId}
        threadId={workflowThreadId}
      />,
    );
    await vi.waitFor(() =>
      expect(useWorkflowDetailsStore.getState().byThread[threadKey]?.selection).toEqual({
        environmentId: workflowEnvironmentId,
        threadId: workflowThreadId,
        coordinatorId: older.id,
        agentIndex: 0,
      }),
    );

    state.query = {
      data: makeWorkflowProjection([olderWithoutAgents, newer]),
      error: null,
      isPending: false,
      isSuccess: true,
      refresh: vi.fn(),
    };
    await screen.rerender(
      <ThreadDetailsWorkflowPanel
        environmentId={workflowEnvironmentId}
        threadId={workflowThreadId}
      />,
    );
    await vi.waitFor(() =>
      expect(useWorkflowDetailsStore.getState().byThread[threadKey]?.selection).toEqual({
        environmentId: workflowEnvironmentId,
        threadId: workflowThreadId,
        coordinatorId: older.id,
      }),
    );

    state.query = {
      data: makeWorkflowProjection([newer]),
      error: null,
      isPending: true,
      isSuccess: false,
      refresh: vi.fn(),
    };
    await screen.rerender(
      <ThreadDetailsWorkflowPanel
        environmentId={workflowEnvironmentId}
        threadId={workflowThreadId}
      />,
    );
    await vi.waitFor(() =>
      expect(useWorkflowDetailsStore.getState().byThread[threadKey]?.selection).toEqual({
        environmentId: workflowEnvironmentId,
        threadId: workflowThreadId,
        coordinatorId: older.id,
      }),
    );

    state.query = {
      data: makeWorkflowProjection([newer]),
      error: null,
      isPending: false,
      isSuccess: true,
      refresh: vi.fn(),
    };
    await screen.rerender(
      <ThreadDetailsWorkflowPanel
        environmentId={workflowEnvironmentId}
        threadId={workflowThreadId}
      />,
    );
    await vi.waitFor(() =>
      expect(useWorkflowDetailsStore.getState().byThread[threadKey]?.selection).toEqual({
        environmentId: workflowEnvironmentId,
        threadId: workflowThreadId,
        coordinatorId: newer.id,
      }),
    );
    await expect.element(screen.getByRole("heading", { name: "Newer flow" })).toBeVisible();
  });

  it("clears selection after an empty successful read", async () => {
    setup(makeWorkflowProjection([]));
    useWorkflowDetailsStore.getState().setSelection(workflowEnvironmentId, workflowThreadId, {
      coordinatorId: NodeId.make("coord:gone"),
      agentIndex: 2,
    });
    await using screen = await renderPanel();

    await expect.element(screen.getByText("No workflow details", { exact: true })).toBeVisible();
    await vi.waitFor(() =>
      expect(useWorkflowDetailsStore.getState().byThread[threadKey]?.selection).toBeNull(),
    );
  });

  it("shows a refresh failure over stale empty data without invalidating selection", async () => {
    setup(makeWorkflowProjection([]));
    const selectedCoordinatorId = NodeId.make("coord:stale");
    const refresh = vi.fn();
    state.query = {
      data: makeWorkflowProjection([]),
      error: "Offline",
      isPending: false,
      isSuccess: false,
      refresh,
    };
    useWorkflowDetailsStore.getState().setSelection(workflowEnvironmentId, workflowThreadId, {
      coordinatorId: selectedCoordinatorId,
      agentIndex: 2,
    });
    await using screen = await renderPanel();

    await expect
      .element(screen.getByText("Could not refresh workflow", { exact: true }))
      .toBeVisible();
    await expect.element(screen.getByText("No workflow details", { exact: true })).toBeVisible();
    expect(useWorkflowDetailsStore.getState().byThread[threadKey]?.selection).toEqual({
      environmentId: workflowEnvironmentId,
      threadId: workflowThreadId,
      coordinatorId: selectedCoordinatorId,
      agentIndex: 2,
    });
    await screen.getByRole("button", { name: "Retry", exact: true }).click();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("keeps a terminal workflow inactive and freezes its timing with residual active members", async () => {
    const coordinator = makeWorkflowCoordinator(
      "coord:finished",
      {
        name: "Finished",
        phases: [{ index: 0, title: "Plan" }],
        agents: [
          makeWorkflowAgent(0, "running", {
            label: "Residual runner",
            phaseIndex: 0,
            phaseTitle: "Plan",
            startedAt: 1_700,
          }),
          makeWorkflowAgent(1, "queued", {
            label: "Residual queued",
            phaseIndex: 0,
            phaseTitle: "Plan",
            queuedAt: 1_900,
          }),
        ],
      },
      {
        status: "completed",
        startedAt: at(1_000),
        completedAt: at(1_600),
        updatedAt: at(1_800),
      },
    );
    setup(makeWorkflowProjection([coordinator]));
    await using screen = await renderPanel();

    await expect.element(screen.getByText("600ms", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Completed", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Running", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Queued", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Active", { exact: true })).not.toBeInTheDocument();
    expect(state.nowSecondArgs.length).toBeGreaterThan(0);
    expect(state.nowSecondArgs.every((live) => live === false)).toBe(true);

    state.nowSecond = 9_000;
    await screen.rerender(
      <ThreadDetailsWorkflowPanel
        environmentId={workflowEnvironmentId}
        threadId={workflowThreadId}
      />,
    );

    await expect.element(screen.getByText("600ms", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("8.0s", { exact: true })).not.toBeInTheDocument();
    expect(state.nowSecondArgs.every((live) => live === false)).toBe(true);
  });

  it("navigates to the workflow and selected agent child threads", async () => {
    const workflowChild = ThreadId.make("workflow-child");
    const agentChild = ThreadId.make("agent-child");
    const agent = makeWorkflowAgent(0, "completed", {
      label: "Plan agent",
      phaseIndex: 0,
      phaseTitle: "Plan",
      childThreadId: agentChild,
    });
    const coordinator = makeWorkflowCoordinator(
      "coord:children",
      {
        name: "Child flow",
        phases: [{ index: 0, title: "Plan" }],
        agents: [agent],
      },
      {
        status: "completed",
        childThreadId: workflowChild,
        startedAt: at(1_000),
        completedAt: at(2_000),
      },
    );
    setup(makeWorkflowProjection([coordinator]));
    useWorkflowDetailsStore.getState().setSelection(workflowEnvironmentId, workflowThreadId, {
      coordinatorId: coordinator.id,
      agentIndex: 0,
    });
    await using screen = await renderPanel();

    await screen.getByRole("button", { name: "Open workflow child thread Child flow" }).click();
    await vi.waitFor(() =>
      expect(screen.router?.state.location.pathname).toBe(`/local/${workflowChild}`),
    );

    await screen.getByRole("button", { name: "Open agent child thread Plan agent" }).click();
    await vi.waitFor(() =>
      expect(screen.router?.state.location.pathname).toBe(`/local/${agentChild}`),
    );
  });

  it("keeps long workflow details in a bounded scrollable panel", async () => {
    const agents = Array.from({ length: 20 }, (_, index) =>
      makeWorkflowAgent(index, "completed", {
        label: `Agent ${index + 1}`,
        model: "gpt-5",
        startedAt: 1_000,
        completedAt: 2_000,
      }),
    );
    const coordinator = makeWorkflowCoordinator(
      "coord:scroll",
      {
        name: "Long workflow",
        phases: [{ index: 0, title: "Execution" }],
        agents,
      },
      {
        status: "running",
        startedAt: at(1_000),
      },
    );
    setup(makeWorkflowProjection([coordinator]));
    useWorkflowDetailsStore.getState().setSelection(workflowEnvironmentId, workflowThreadId, {
      coordinatorId: coordinator.id,
    });
    await using screen = await renderPanel();

    const panel = screen.container.querySelector<HTMLElement>("[data-thread-workflow-panel]");
    expect(panel).not.toBeNull();
    expect(panel!.className).toContain("max-h-96");
    expect(panel!.className).toContain("overflow-y-auto");
    await expect.element(screen.getByRole("heading", { name: "Long workflow" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: /Agent 20/ })).toBeVisible();
  });
});
