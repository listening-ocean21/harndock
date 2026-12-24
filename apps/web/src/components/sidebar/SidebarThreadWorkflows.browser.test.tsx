import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import {
  at,
  makeWorkflowAgent,
  makeWorkflowCoordinator,
  makeWorkflowProjection,
  makeWorkflowSummary,
  workflowEnvironmentId,
  workflowThreadId,
} from "../../../test/workflowFixtures";
import { useRightPanelStore } from "../../rightPanelStore";
import { useWorkflowDetailsStore } from "../../state/workflowDetailsStore";
import { SidebarThreadWorkflows, SidebarWorkflowInlineToggle } from "./SidebarThreadWorkflows";

const state = vi.hoisted(() => ({
  query: {
    data: null as unknown,
    error: null as string | null,
    isPending: false,
    isSuccess: false,
    refresh: vi.fn(),
  },
  queryCalls: 0,
  nowMinute: "2026-12-22T10:00",
  nowSecond: Date.parse("2026-12-22T10:00:00.000Z"),
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- browser component test isolates environment query hook
vi.mock(import("../../state/query"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentQuery: (() => {
    state.queryCalls += 1;
    return state.query;
  }) as never,
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- browser component test pins relative minute clock
vi.mock("../../hooks/useNowMinute", () => ({ useNowMinute: () => state.nowMinute }));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- browser component test pins relative second clock
vi.mock("../../hooks/useNowSecond", () => ({
  useNowSecond: ((live = true) => (live ? state.nowSecond : 0)) as never,
}));

const threadRef = scopeThreadRef(workflowEnvironmentId, workflowThreadId);
const threadKey = scopedThreadKey(threadRef);

function workflowFixture() {
  const buildChildThreadId = ThreadId.make("build-child");
  const agentChildThreadId = ThreadId.make("agent-child");
  const build = makeWorkflowCoordinator(
    "coord:build",
    {
      name: "Build",
      phases: [{ index: 0, title: "Plan" }],
      agents: [
        makeWorkflowAgent(0, "completed", {
          label: "Plan agent",
          phaseIndex: 0,
          phaseTitle: "Plan",
          cached: true,
          childThreadId: agentChildThreadId,
          startedAt: 1_000,
          completedAt: 3_000,
        }),
        makeWorkflowAgent(1, "completed", {
          label: "Check agent",
          phaseIndex: 0,
          phaseTitle: "Plan",
          startedAt: 1_000,
          completedAt: 2_000,
        }),
        makeWorkflowAgent(2, "failed", {
          label: "Unphased agent",
          stopped: true,
          startedAt: 1_000,
          completedAt: 2_500,
        }),
      ],
    },
    {
      status: "completed",
      childThreadId: buildChildThreadId,
      startedAt: at(1_000),
      completedAt: at(4_000),
      updatedAt: at("2026-12-22T10:00:00.000Z"),
    },
  );
  const review = makeWorkflowCoordinator(
    "coord:review",
    {
      name: "Review",
      phases: [],
      agents: [makeWorkflowAgent(0, "queued", { label: "Queued agent" })],
    },
    {
      status: "running",
      updatedAt: at("2026-12-22T09:55:00.000Z"),
    },
  );
  return {
    build,
    review,
    buildChildThreadId,
    agentChildThreadId,
    projection: makeWorkflowProjection([build, review]),
  };
}

function setup(projection = workflowFixture().projection) {
  state.query = {
    data: projection,
    error: null,
    isPending: false,
    isSuccess: true,
    refresh: vi.fn(),
  };
  state.queryCalls = 0;
  useWorkflowDetailsStore.setState(useWorkflowDetailsStore.getInitialState(), true);
  useRightPanelStore.setState(useRightPanelStore.getInitialState(), true);
}

async function renderTree(onThreadActivate = vi.fn()) {
  return render(
    <SidebarThreadWorkflows
      threadRef={threadRef}
      summary={makeWorkflowSummary({
        workflowCount: 2,
        activeWorkflowCount: 1,
        completedWorkflowCount: 1,
        agentCount: 4,
        activeAgentCount: 1,
        completedAgentCount: 2,
        stoppedAgentCount: 1,
      })}
      onThreadActivate={onThreadActivate}
    />,
    { router: "/local/thread-workflow" },
  );
}

describe("SidebarThreadWorkflows", () => {
  it("renders the summary without reading workflow records until expanded", async () => {
    setup();
    await using screen = await render(
      <SidebarThreadWorkflows
        threadRef={threadRef}
        summary={makeWorkflowSummary({
          workflowCount: 2,
          activeWorkflowCount: 1,
          completedWorkflowCount: 1,
          agentCount: 4,
          activeAgentCount: 1,
          completedAgentCount: 2,
          stoppedAgentCount: 1,
        })}
        onThreadActivate={vi.fn()}
      />,
      { router: "/local/thread-workflow" },
    );

    const trigger = screen.getByRole("button", { name: "Workflow 2/4 Active 10m ago" });
    await expect.element(trigger).toBeVisible();
    await expect.element(screen.getByText("2/4", { exact: true })).toBeVisible();
    expect(trigger.element().getAttribute("aria-expanded")).toBe("false");
    expect(trigger.element().getAttribute("aria-controls")).toBeNull();
    expect(trigger.element().hasAttribute("aria-label")).toBe(false);
    await expect.element(screen.getByText("Build", { exact: true })).not.toBeInTheDocument();
    expect(state.queryCalls).toBe(0);

    await trigger.click();

    await expect.element(trigger).toBeVisible();
    expect(trigger.element().getAttribute("aria-expanded")).toBe("true");
    const treeControls = trigger.element().getAttribute("aria-controls");
    expect(treeControls).not.toBeNull();
    expect(document.getElementById(treeControls!)).not.toBeNull();
    await expect.element(screen.getByText("Build", { exact: true })).toBeVisible();
    expect(state.queryCalls).toBeGreaterThan(0);

    const runToggle = screen.getByRole("button", { name: "Collapse Build" });
    const runControls = runToggle.element().getAttribute("aria-controls");
    expect(runControls).not.toBeNull();
    expect(document.getElementById(runControls!)).not.toBeNull();
    await runToggle.click();
    const collapsedRun = screen.getByRole("button", { name: "Expand Build" });
    await expect.element(collapsedRun).toBeVisible();
    expect(collapsedRun.element().getAttribute("aria-controls")).toBeNull();
    await collapsedRun.click();
    await expect.element(screen.getByRole("button", { name: "Collapse Build" })).toBeVisible();
  });

  it("keeps stale workflow data visible and offers retry when a refresh fails", async () => {
    const fixture = workflowFixture();
    setup(fixture.projection);
    const summary = makeWorkflowSummary({
      workflowCount: 2,
      activeWorkflowCount: 1,
      completedWorkflowCount: 1,
      agentCount: 4,
      activeAgentCount: 1,
      completedAgentCount: 2,
      stoppedAgentCount: 1,
    });
    const onThreadActivate = vi.fn();
    await using screen = await render(
      <SidebarThreadWorkflows
        threadRef={threadRef}
        summary={summary}
        onThreadActivate={onThreadActivate}
      />,
      { router: "/local/thread-workflow" },
    );
    await screen.getByRole("button", { name: "Workflow 2/4 Active 10m ago" }).click();
    await expect.element(screen.getByText("Build", { exact: true })).toBeVisible();

    const refresh = vi.fn();
    state.query = {
      data: fixture.projection,
      error: "offline",
      isPending: false,
      isSuccess: false,
      refresh,
    };
    await screen.rerender(
      <SidebarThreadWorkflows
        threadRef={threadRef}
        summary={{ ...summary, revision: 2 }}
        onThreadActivate={onThreadActivate}
      />,
    );

    await expect
      .element(screen.getByText("Could not refresh workflow", { exact: true }))
      .toBeVisible();
    await expect.element(screen.getByText("Build", { exact: true })).toBeVisible();
    await screen.getByRole("button", { name: "Retry" }).click();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("shows phases, unphased agents, cached markers, and only available child links", async () => {
    setup();
    await using screen = await renderTree();

    await screen.getByRole("button", { name: /Workflow\s*2\/4/ }).click();

    await expect.element(screen.getByRole("button", { name: "Collapse Build" })).toBeVisible();
    await expect.element(screen.getByText("Review", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("2/2", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("2 ended", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Unphased", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Cached", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Stopped", { exact: true })).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Open workflow child thread Build" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Open child thread Plan agent" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Open workflow child thread Review" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Open child thread Check agent" }))
      .not.toBeInTheDocument();
  });

  it("selects a run or agent and opens the thread details panel", async () => {
    setup();
    const fixture = workflowFixture();
    setup(fixture.projection);
    const onThreadActivate = vi.fn();
    await using screen = await renderTree(onThreadActivate);

    await screen.getByRole("button", { name: /Workflow\s*2\/4/ }).click();
    await expect.element(screen.getByRole("button", { name: "Collapse Build" })).toBeVisible();

    await screen.getByRole("button", { name: /^Review/ }).click();
    expect(useWorkflowDetailsStore.getState().byThread[threadKey]?.selection).toEqual({
      environmentId: workflowEnvironmentId,
      threadId: workflowThreadId,
      coordinatorId: fixture.review.id,
    });
    expect(useRightPanelStore.getState().threadPanelVisibilityByThreadKey[threadKey]).toEqual({
      inlineOpen: true,
      popoverOpen: true,
    });
    expect(onThreadActivate).toHaveBeenCalledWith(threadRef);

    await screen.getByRole("button", { name: /^Plan agent/ }).click();
    expect(useWorkflowDetailsStore.getState().byThread[threadKey]?.selection).toEqual({
      environmentId: workflowEnvironmentId,
      threadId: workflowThreadId,
      coordinatorId: fixture.build.id,
      agentIndex: 0,
    });
    expect(onThreadActivate).toHaveBeenCalledTimes(2);
    expect(useRightPanelStore.getState().threadPanelVisibilityByThreadKey[threadKey]).toEqual({
      inlineOpen: true,
      popoverOpen: true,
    });
  });

  it("navigates to workflow and agent child threads", async () => {
    setup();
    const fixture = workflowFixture();
    setup(fixture.projection);
    const onThreadActivate = vi.fn();
    await using screen = await renderTree(onThreadActivate);

    await screen.getByRole("button", { name: /Workflow\s*2\/4/ }).click();
    await screen.getByRole("button", { name: "Open workflow child thread Build" }).click();
    await vi.waitFor(() =>
      expect(screen.router?.state.location.pathname).toBe(`/local/${fixture.buildChildThreadId}`),
    );

    await screen.getByRole("button", { name: "Open child thread Plan agent" }).click();

    await vi.waitFor(() =>
      expect(screen.router?.state.location.pathname).toBe(`/local/${fixture.agentChildThreadId}`),
    );
    expect(onThreadActivate).not.toHaveBeenCalled();
  });

  it("collapses the tree on Escape and returns focus to its trigger", async () => {
    setup();
    await using screen = await renderTree();

    const trigger = screen.getByRole("button", { name: /Workflow\s*2\/4/ });
    await trigger.click();
    const runToggle = screen.getByRole("button", { name: "Collapse Build" });
    await expect.element(runToggle).toBeVisible();
    runToggle.element().focus();

    await userEvent.keyboard("{Escape}");

    await expect.element(trigger).toBeVisible();
    expect(trigger.element().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger.element());
  });

  it("resets tree expansion on unmount while preserving selection", async () => {
    setup();
    const fixture = workflowFixture();
    setup(fixture.projection);
    const summary = makeWorkflowSummary({
      workflowCount: 2,
      activeWorkflowCount: 1,
      completedWorkflowCount: 1,
      agentCount: 4,
      activeAgentCount: 1,
      completedAgentCount: 2,
      stoppedAgentCount: 1,
    });
    const onThreadActivate = vi.fn();

    await using first = await render(
      <SidebarThreadWorkflows
        threadRef={threadRef}
        summary={summary}
        onThreadActivate={onThreadActivate}
      />,
      { router: "/local/thread-workflow" },
    );
    await first.getByRole("button", { name: /Workflow\s*2\/4/ }).click();
    await first.getByRole("button", { name: /^Review/ }).click();
    expect(useWorkflowDetailsStore.getState().byThread[threadKey]?.treeExpanded).toBe(true);
    expect(useWorkflowDetailsStore.getState().byThread[threadKey]?.selection?.coordinatorId).toBe(
      fixture.review.id,
    );

    await first.unmount();
    expect(useWorkflowDetailsStore.getState().byThread[threadKey]?.treeExpanded).toBe(false);
    expect(
      useWorkflowDetailsStore.getState().byThread[threadKey]?.expandedCoordinatorIds,
    ).toBeNull();
    expect(useWorkflowDetailsStore.getState().byThread[threadKey]?.selection?.coordinatorId).toBe(
      fixture.review.id,
    );

    await using second = await render(
      <SidebarThreadWorkflows
        threadRef={threadRef}
        summary={undefined}
        onThreadActivate={onThreadActivate}
      />,
      { router: "/local/thread-workflow" },
    );
    await second.rerender(
      <SidebarThreadWorkflows
        threadRef={threadRef}
        summary={summary}
        onThreadActivate={onThreadActivate}
      />,
    );
    const trigger = second.getByRole("button", { name: /Workflow\s*2\/4/ });
    await expect.element(trigger).toBeVisible();
    expect(trigger.element().getAttribute("aria-expanded")).toBe("false");
    expect(useWorkflowDetailsStore.getState().byThread[threadKey]?.selection?.coordinatorId).toBe(
      fixture.review.id,
    );
  });

  it("returns focus to the tree trigger when the focused run disappears", async () => {
    setup();
    const fixture = workflowFixture();
    setup(fixture.projection);
    const summary = makeWorkflowSummary({
      workflowCount: 2,
      activeWorkflowCount: 1,
      completedWorkflowCount: 1,
      agentCount: 4,
      activeAgentCount: 1,
      completedAgentCount: 2,
      stoppedAgentCount: 1,
    });
    const onThreadActivate = vi.fn();
    await using screen = await render(
      <SidebarThreadWorkflows
        threadRef={threadRef}
        summary={summary}
        onThreadActivate={onThreadActivate}
      />,
      { router: "/local/thread-workflow" },
    );
    const trigger = screen.getByRole("button", { name: "Workflow 2/4 Active 10m ago" });
    await trigger.click();
    const runToggle = screen.getByRole("button", { name: "Collapse Build" });
    runToggle.element().focus();
    expect(document.activeElement).toBe(runToggle.element());

    state.query = {
      data: makeWorkflowProjection([fixture.review]),
      error: null,
      isPending: false,
      isSuccess: true,
      refresh: vi.fn(),
    };
    await screen.rerender(
      <SidebarThreadWorkflows
        threadRef={threadRef}
        summary={{ ...summary, revision: 2 }}
        onThreadActivate={onThreadActivate}
      />,
    );

    await expect
      .element(screen.getByRole("button", { name: "Collapse Build" }))
      .not.toBeInTheDocument();
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger.element()));
  });

  it("returns focus to the parent row when the workflow tree disappears", async () => {
    setup();
    const summary = makeWorkflowSummary({
      workflowCount: 2,
      activeWorkflowCount: 1,
      completedWorkflowCount: 1,
      agentCount: 4,
      activeAgentCount: 1,
      completedAgentCount: 2,
      stoppedAgentCount: 1,
    });
    const onThreadActivate = vi.fn();
    function Tree({ visible }: { readonly visible: boolean }) {
      return (
        <div data-thread-item>
          <button type="button" data-sidebar-row>
            Parent row
          </button>
          <SidebarThreadWorkflows
            threadRef={threadRef}
            summary={visible ? summary : undefined}
            onThreadActivate={onThreadActivate}
          />
        </div>
      );
    }
    await using screen = await render(<Tree visible />, { router: "/local/thread-workflow" });
    await screen.getByRole("button", { name: "Workflow 2/4 Active 10m ago" }).click();
    const runToggle = screen.getByRole("button", { name: "Collapse Build" });
    runToggle.element().focus();
    expect(document.activeElement).toBe(runToggle.element());

    await screen.rerender(<Tree visible={false} />);

    await vi.waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Parent row" }).element(),
      ),
    );
  });

  it("isolates workflow tree events from its sidebar row", async () => {
    setup();
    const parentEvents = {
      pointerDown: vi.fn(),
      mouseDown: vi.fn(),
      click: vi.fn(),
      doubleClick: vi.fn(),
      contextMenu: vi.fn(),
      auxClick: vi.fn(),
      keyDown: vi.fn(),
    };
    await using screen = await render(
      <div
        data-thread-item
        onPointerDown={parentEvents.pointerDown}
        onMouseDown={parentEvents.mouseDown}
        onClick={parentEvents.click}
        onDoubleClick={parentEvents.doubleClick}
        onContextMenu={parentEvents.contextMenu}
        onAuxClick={parentEvents.auxClick}
        onKeyDown={parentEvents.keyDown}
      >
        <SidebarThreadWorkflows
          threadRef={threadRef}
          summary={makeWorkflowSummary({
            workflowCount: 2,
            activeWorkflowCount: 1,
            completedWorkflowCount: 1,
            agentCount: 4,
            activeAgentCount: 1,
            completedAgentCount: 2,
            stoppedAgentCount: 1,
          })}
          onThreadActivate={vi.fn()}
        />
      </div>,
      { router: "/local/thread-workflow" },
    );

    const trigger = screen.getByRole("button", { name: /Workflow\s*2\/4/ });
    await trigger.click();
    const runToggle = screen.getByRole("button", { name: "Collapse Build" });
    runToggle.element().focus();
    await userEvent.keyboard("{Enter}");
    trigger
      .element()
      .dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, button: 1, cancelable: true }),
      );
    for (const type of ["mousedown", "dblclick", "contextmenu", "auxclick"]) {
      trigger
        .element()
        .dispatchEvent(new MouseEvent(type, { bubbles: true, button: 1, cancelable: true }));
    }

    expect(parentEvents.pointerDown).not.toHaveBeenCalled();
    expect(parentEvents.mouseDown).not.toHaveBeenCalled();
    expect(parentEvents.click).not.toHaveBeenCalled();
    expect(parentEvents.doubleClick).not.toHaveBeenCalled();
    expect(parentEvents.contextMenu).not.toHaveBeenCalled();
    expect(parentEvents.auxClick).not.toHaveBeenCalled();
    expect(parentEvents.keyDown).not.toHaveBeenCalled();
  });

  it("renders zero extra rows when collapsed in inlineTrigger mode and toggles in one click", async () => {
    const fixture = workflowFixture();
    setup(fixture.projection);
    const summary = makeWorkflowSummary({
      workflowCount: 2,
      activeWorkflowCount: 0,
      completedWorkflowCount: 2,
      agentCount: 3,
      activeAgentCount: 0,
      completedAgentCount: 3,
      stoppedAgentCount: 0,
    });
    await using screen = await render(
      <div>
        <SidebarWorkflowInlineToggle threadRef={threadRef} summary={summary} />
        <SidebarThreadWorkflows
          inlineTrigger
          threadRef={threadRef}
          summary={summary}
          onThreadActivate={vi.fn()}
        />
      </div>,
      { router: "/local/thread-workflow" },
    );

    const toggle = screen.getByTestId("sidebar-workflow-inline-toggle");
    await expect.element(toggle).toBeVisible();
    expect(toggle.element().getAttribute("aria-expanded")).toBe("false");
    expect(screen.container.querySelector("[data-sidebar-workflow-tree]")).toBeNull();
    expect(state.queryCalls).toBe(0);

    await toggle.click();

    expect(toggle.element().getAttribute("aria-expanded")).toBe("true");
    expect(screen.container.querySelector("[data-sidebar-workflow-tree]")).not.toBeNull();
    await expect.element(screen.getByText("Build", { exact: true })).toBeVisible();

    await toggle.click();

    expect(toggle.element().getAttribute("aria-expanded")).toBe("false");
    expect(screen.container.querySelector("[data-sidebar-workflow-tree]")).toBeNull();
  });
});
