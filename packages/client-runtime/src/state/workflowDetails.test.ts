import { describe, expect, it } from "vite-plus/test";
import { NodeId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Subagent,
  OrchestrationV2SubagentWorkflow,
  OrchestrationV2ThreadProjection,
  OrchestrationV2WorkflowAgent,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";

import {
  deriveWorkflowRunCounts,
  deriveWorkflowRuns,
  resolveWorkflowSelection,
  workflowAgentDisplayState,
  workflowAgentElapsed,
  workflowCoordinatorIsActive,
  workflowPhaseElapsed,
  workflowProgressPercent,
  workflowRunDisplayStatus,
  workflowRunElapsed,
  workflowSelectionInputFromResolved,
  workflowSummaryDisplayStatus,
  workflowSummaryEndedAgentCount,
} from "./workflowDetails.ts";

const threadId = ThreadId.make("thread:workflow-view");
const at = (ms: number) => DateTime.makeUnsafe(ms);

function agent(
  index: number,
  state: OrchestrationV2WorkflowAgent["state"],
  overrides: Partial<OrchestrationV2WorkflowAgent> = {},
): OrchestrationV2WorkflowAgent {
  return {
    index,
    label: `Agent ${index}`,
    state,
    ...overrides,
  };
}

function coordinator(
  id: string,
  overrides: Partial<OrchestrationV2Subagent> = {},
  workflow: OrchestrationV2SubagentWorkflow = { phases: [], agents: [] },
): OrchestrationV2Subagent {
  return {
    id: NodeId.make(id),
    threadId,
    runId: null,
    parentNodeId: NodeId.make("node:root"),
    origin: "app_owned",
    createdBy: "agent",
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerThreadId: null,
    childThreadId: null,
    nativeTaskRef: null,
    prompt: "Run the workflow",
    title: null,
    model: null,
    status: "running",
    result: null,
    startedAt: at(1_000),
    completedAt: null,
    updatedAt: at(2_000),
    workflow,
    ...overrides,
  };
}

function projection(
  subagents: ReadonlyArray<OrchestrationV2Subagent>,
  runs: ReadonlyArray<{ readonly id: string; readonly status: string }> = [],
): Pick<OrchestrationV2ThreadProjection, "runs" | "subagents"> {
  return { runs, subagents } as unknown as Pick<
    OrchestrationV2ThreadProjection,
    "runs" | "subagents"
  >;
}

describe("workflow display derivation", () => {
  it("derives coordinator activity and status only from the coordinator", () => {
    expect(workflowCoordinatorIsActive({ status: "running", parked: undefined })).toBe(true);
    expect(workflowCoordinatorIsActive({ status: "waiting" })).toBe(true);
    expect(workflowCoordinatorIsActive({ status: "idle", parked: true })).toBe(true);
    expect(workflowCoordinatorIsActive({ status: "idle" })).toBe(false);
    expect(workflowCoordinatorIsActive({ status: "completed" })).toBe(false);
    expect(workflowRunDisplayStatus({ status: "pending" })).toBe("active");
    expect(workflowRunDisplayStatus({ status: "failed" })).toBe("failed");
    expect(workflowRunDisplayStatus({ status: "cancelled" })).toBe("stopped");
    expect(workflowRunDisplayStatus({ status: "interrupted" })).toBe("stopped");
    expect(workflowRunDisplayStatus({ status: "completed" })).toBe("completed");
    expect(workflowRunDisplayStatus({ status: "idle" })).toBe("neutral");
  });

  it("counts member states and separates success from ended work", () => {
    const counts = deriveWorkflowRunCounts([
      agent(0, "queued"),
      agent(1, "running"),
      agent(2, "completed", { cached: true }),
      agent(3, "failed", { stopped: true }),
      agent(4, "failed"),
    ]);

    expect(counts).toEqual({
      agentCount: 5,
      activeAgentCount: 2,
      completedAgentCount: 1,
      failedAgentCount: 1,
      stoppedAgentCount: 1,
      endedAgentCount: 3,
    });
    expect(workflowSummaryEndedAgentCount(counts)).toBe(3);
    expect(workflowAgentDisplayState(agent(0, "failed", { stopped: true }))).toBe("stopped");
    expect(workflowAgentDisplayState(agent(0, "failed", { stopped: false }))).toBe("failed");
    expect(workflowProgressPercent(1, 4)).toBe(25);
    expect(workflowProgressPercent(2, 0)).toBe(0);
    expect(workflowProgressPercent(5, 4)).toBe(100);
  });

  it("uses run activity before failure, stop, and completion for summary status", () => {
    const base = {
      workflowCount: 4,
      activeWorkflowCount: 0,
      completedWorkflowCount: 2,
      failedWorkflowCount: 1,
      stoppedWorkflowCount: 1,
    };
    expect(workflowSummaryDisplayStatus({ ...base, activeWorkflowCount: 1 })).toBe("active");
    expect(workflowSummaryDisplayStatus(base)).toBe("failed");
    expect(
      workflowSummaryDisplayStatus({
        workflowCount: 2,
        activeWorkflowCount: 0,
        completedWorkflowCount: 1,
        failedWorkflowCount: 0,
        stoppedWorkflowCount: 1,
      }),
    ).toBe("stopped");
    expect(
      workflowSummaryDisplayStatus({
        workflowCount: 2,
        activeWorkflowCount: 0,
        completedWorkflowCount: 2,
        failedWorkflowCount: 0,
        stoppedWorkflowCount: 0,
      }),
    ).toBe("completed");
    expect(
      workflowSummaryDisplayStatus({
        workflowCount: 1,
        activeWorkflowCount: 0,
        completedWorkflowCount: 0,
        failedWorkflowCount: 0,
        stoppedWorkflowCount: 0,
      }),
    ).toBe("neutral");
  });

  it("merges phases, preserves phase success and ended counts, and keeps unphased agents", () => {
    const workflow: OrchestrationV2SubagentWorkflow = {
      name: "Ship it",
      phases: [
        { index: 0, title: "Plan" },
        { index: 1, title: "Build" },
        { index: 3, title: "Unused" },
      ],
      agents: [
        agent(0, "completed", {
          cached: true,
          phaseIndex: 0,
          startedAt: 1_200,
          completedAt: 1_400,
        }),
        agent(1, "failed", {
          stopped: true,
          phaseIndex: 0,
          startedAt: 1_100,
          completedAt: 1_300,
        }),
        agent(6, "running", { phaseIndex: 0, startedAt: 1_350 }),
        agent(2, "running", { phaseIndex: 1, queuedAt: 1_450, startedAt: 1_500 }),
        agent(3, "completed", {
          phaseIndex: 2,
          phaseTitle: "Verify",
          startedAt: 1_600,
          completedAt: 1_700,
        }),
        agent(4, "queued", { phaseTitle: "Review", queuedAt: 1_750 }),
        agent(5, "queued", { queuedAt: 2_500 }),
      ],
    };
    const runs = deriveWorkflowRuns(
      projection([coordinator("coord:newer", { startedAt: at(1_000) }, workflow)]),
    );
    const run = runs[0]!;

    expect(runs).toHaveLength(1);
    expect(run.name).toBe("Ship it");
    expect(run.latestActivityAtMs).toBe(2_500);
    expect(run.counts).toEqual({
      agentCount: 7,
      activeAgentCount: 4,
      completedAgentCount: 2,
      failedAgentCount: 0,
      stoppedAgentCount: 1,
      endedAgentCount: 3,
    });
    expect(run.phases.map((phase) => [phase.key, phase.title, phase.agents.length])).toEqual([
      ["index:0", "Plan", 3],
      ["index:1", "Build", 1],
      ["index:3", "Unused", 0],
      ["index:2", "Verify", 1],
      ["title:Review", "Review", 1],
    ]);
    expect(run.phases[0]).toMatchObject({
      counts: { completedAgentCount: 1, endedAgentCount: 2, stoppedAgentCount: 1 },
      startedAtMs: 1_100,
      endedAtMs: 1_400,
      active: true,
    });
    expect(run.unphasedAgents.map((item) => item.index)).toEqual([5]);
    expect(workflowPhaseElapsed(run.phases[0]!, run, 4_000)).toEqual({ ms: 2_900, live: true });
    expect(workflowPhaseElapsed(run.phases[3]!, run, 4_000)).toEqual({ ms: 100, live: false });
    expect(workflowPhaseElapsed(run.phases[4]!, run, 4_000)).toEqual({ ms: null, live: false });
  });

  it("sorts runs newest first and falls back through workflow name, title, and prompt", () => {
    const runs = deriveWorkflowRuns(
      projection([
        coordinator(
          "coord:title",
          { updatedAt: at(2_000), title: "Title fallback", prompt: "Prompt title" },
          { phases: [], agents: [] },
        ),
        coordinator(
          "coord:prompt",
          { updatedAt: at(3_000), title: null, prompt: "Prompt fallback" },
          { phases: [], agents: [] },
        ),
        coordinator(
          "coord:name",
          { updatedAt: at(1_000) },
          { name: "Named workflow", phases: [], agents: [] },
        ),
      ]),
    );

    expect(runs.map((run) => [run.coordinator.id, run.name])).toEqual([
      ["coord:prompt", "Prompt fallback"],
      ["coord:title", "Title fallback"],
      ["coord:name", "Named workflow"],
    ]);
  });

  it("sorts runs by member activity when it is newer than the coordinator", () => {
    const runs = deriveWorkflowRuns(
      projection([
        coordinator(
          "coord:members",
          { updatedAt: at(1_800) },
          {
            phases: [],
            agents: [agent(0, "completed", { completedAt: 1_900 })],
          },
        ),
        coordinator("coord:coordinator", { updatedAt: at(1_850) }, { phases: [], agents: [] }),
      ]),
    );

    expect(runs.map((run) => run.coordinator.id)).toEqual(["coord:members", "coord:coordinator"]);
  });

  it("excludes rolled-back coordinators but retains runless coordinators", () => {
    const rolledBackRun = RunId.make("run:rolled-back");
    const runs = deriveWorkflowRuns(
      projection(
        [
          coordinator("coord:rolled-back", { runId: rolledBackRun }),
          coordinator("coord:runless", { runId: null }),
        ],
        [{ id: rolledBackRun, status: "rolled_back" }],
      ),
    );

    expect(runs.map((run) => run.coordinator.id)).toEqual(["coord:runless"]);
  });
});

describe("workflow elapsed time and selection", () => {
  it("keeps terminal residual active members visible without live timing", () => {
    const workflow: OrchestrationV2SubagentWorkflow = {
      phases: [{ index: 0, title: "Residual" }],
      agents: [
        agent(0, "running", { phaseIndex: 0, startedAt: 1_700 }),
        agent(1, "queued", { queuedAt: 1_900 }),
      ],
    };
    const [run] = deriveWorkflowRuns(
      projection([
        coordinator(
          "coord:done",
          {
            status: "completed",
            startedAt: at(1_000),
            completedAt: at(1_600),
            updatedAt: at(1_800),
          },
          workflow,
        ),
      ]),
    );
    const terminalRun = run!;

    expect(terminalRun.active).toBe(false);
    expect(terminalRun.status).toBe("completed");
    expect(terminalRun.counts.activeAgentCount).toBe(2);
    expect(terminalRun.phases[0]?.active).toBe(false);
    expect(workflowRunElapsed(terminalRun, 5_000)).toEqual({ ms: 600, live: false });
    expect(workflowRunElapsed(terminalRun, 9_000)).toEqual({ ms: 600, live: false });
    expect(workflowAgentElapsed(workflow.agents[0]!, terminalRun, 5_000)).toEqual({
      ms: 200,
      live: false,
    });
    expect(workflowAgentElapsed(workflow.agents[0]!, terminalRun, 9_000)).toEqual({
      ms: 200,
      live: false,
    });
    expect(workflowPhaseElapsed(terminalRun.phases[0]!, terminalRun, 5_000)).toEqual({
      ms: 200,
      live: false,
    });
    expect(
      workflowRunElapsed(
        { ...terminalRun, workflow: { ...terminalRun.workflow, durationMs: 450 } },
        9_000,
      ),
    ).toEqual({ ms: 450, live: false });
    expect(
      workflowAgentElapsed({ ...workflow.agents[0]!, durationMs: 320 }, terminalRun, 9_000),
    ).toEqual({ ms: 320, live: false });
  });

  it("keeps live timing for an active coordinator and running agent over recorded durations", () => {
    const runningAgent = agent(0, "running", { phaseIndex: 0, startedAt: 1_400 });
    const workflow: OrchestrationV2SubagentWorkflow = {
      phases: [{ index: 0, title: "Active" }],
      agents: [runningAgent],
    };
    const [run] = deriveWorkflowRuns(
      projection([coordinator("coord:active", { startedAt: at(1_000) }, workflow)]),
    );
    const activeRun = run!;

    expect(workflowRunElapsed(activeRun, 5_000)).toEqual({ ms: 4_000, live: true });
    expect(workflowAgentElapsed(runningAgent, activeRun, 5_000)).toEqual({
      ms: 3_600,
      live: true,
    });
    expect(workflowPhaseElapsed(activeRun.phases[0]!, activeRun, 5_000)).toEqual({
      ms: 3_600,
      live: true,
    });
    expect(
      workflowRunElapsed(
        { ...activeRun, workflow: { ...activeRun.workflow, durationMs: 0 } },
        9_000,
      ),
    ).toEqual({ ms: 8_000, live: true });
    expect(
      workflowRunElapsed(
        { ...activeRun, workflow: { ...activeRun.workflow, durationMs: 500 } },
        9_000,
      ),
    ).toEqual({ ms: 8_000, live: true });
    expect(workflowAgentElapsed({ ...runningAgent, durationMs: 0 }, activeRun, 9_000)).toEqual({
      ms: 7_600,
      live: true,
    });
    expect(workflowAgentElapsed({ ...runningAgent, durationMs: 500 }, activeRun, 9_000)).toEqual({
      ms: 7_600,
      live: true,
    });
  });

  it("resolves explicit selections and only reports a change for stale selections", () => {
    const runs = deriveWorkflowRuns(
      projection([
        coordinator("coord:first", { updatedAt: at(3_000) }),
        coordinator("coord:second", { updatedAt: at(2_000) }),
      ]),
    );
    const first = runs[0]!;
    const second = runs[1]!;
    const firstAgent = agent(0, "queued");
    const withAgent = deriveWorkflowRuns(
      projection([
        coordinator("coord:first", { updatedAt: at(3_000) }, { phases: [], agents: [firstAgent] }),
        coordinator("coord:second", { updatedAt: at(2_000) }),
      ]),
    );

    expect(resolveWorkflowSelection(runs, null)).toMatchObject({
      run: { coordinator: { id: first.coordinator.id } },
      agent: null,
      changed: true,
    });
    expect(resolveWorkflowSelection(runs, { coordinatorId: second.coordinator.id })).toMatchObject({
      run: { coordinator: { id: second.coordinator.id } },
      agent: null,
      changed: false,
    });
    expect(
      resolveWorkflowSelection(runs, { coordinatorId: NodeId.make("coord:missing") }),
    ).toMatchObject({ run: { coordinator: { id: first.coordinator.id } }, changed: true });
    expect(
      resolveWorkflowSelection(withAgent, {
        coordinatorId: first.coordinator.id,
        agentIndex: 0,
      }),
    ).toMatchObject({ agent: firstAgent, agentIndex: 0, changed: false });
    expect(
      resolveWorkflowSelection(withAgent, {
        coordinatorId: first.coordinator.id,
        agentIndex: 99,
      }),
    ).toMatchObject({ agent: null, agentIndex: null, changed: true });
    expect(workflowSelectionInputFromResolved(resolveWorkflowSelection(runs, null))).toEqual({
      coordinatorId: first.coordinator.id,
    });
  });
});
