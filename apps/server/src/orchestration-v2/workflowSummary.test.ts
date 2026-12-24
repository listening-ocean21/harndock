import { describe, expect, it } from "@effect/vitest";
import { NodeId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Subagent,
  OrchestrationV2ThreadProjection,
  OrchestrationV2WorkflowAgent,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";

import {
  summarizeWorkflowSummary,
  workflowSummariesFromSqlRows,
  workflowSummaryFromProjection,
} from "./workflowSummary.ts";

const threadId = ThreadId.make("thread:workflow-summary");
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
    startedAt: null,
    completedAt: null,
    updatedAt: at(1_000),
    ...overrides,
  };
}

describe("workflow summary aggregation", () => {
  it("classifies coordinator states and keeps unparked idle neutral", () => {
    const summary = summarizeWorkflowSummary(
      [
        { status: "pending", updatedAtMs: 10, agents: [] },
        { status: "waiting", updatedAtMs: 20, agents: [] },
        { status: "idle", parked: true, updatedAtMs: 30, agents: [] },
        { status: "completed", updatedAtMs: 40, agents: [] },
        { status: "failed", updatedAtMs: 50, agents: [] },
        { status: "cancelled", updatedAtMs: 60, agents: [] },
        { status: "interrupted", updatedAtMs: 70, agents: [] },
        { status: "idle", parked: false, updatedAtMs: 80, agents: [] },
      ],
      9,
    );

    expect(summary).toEqual({
      latestActivityAt: at(80),
      revision: 9,
      workflowCount: 8,
      activeWorkflowCount: 3,
      completedWorkflowCount: 1,
      failedWorkflowCount: 1,
      stoppedWorkflowCount: 2,
      agentCount: 0,
      activeAgentCount: 0,
      completedAgentCount: 0,
      failedAgentCount: 0,
      stoppedAgentCount: 0,
    });
  });

  it("counts raw member facts, including cached completions and stopped failures", () => {
    const summary = summarizeWorkflowSummary([
      {
        status: "running",
        updatedAtMs: 100,
        agents: [
          agent(0, "queued", { queuedAt: 120 }),
          agent(1, "running", { startedAt: 150 }),
          agent(2, "completed", { cached: true, completedAt: 160 }),
          agent(3, "failed", { stopped: true, completedAt: 170 }),
          agent(4, "failed", { completedAt: 180 }),
        ],
      },
    ]);

    expect(summary).toEqual({
      latestActivityAt: at(180),
      workflowCount: 1,
      activeWorkflowCount: 1,
      completedWorkflowCount: 0,
      failedWorkflowCount: 0,
      stoppedWorkflowCount: 0,
      agentCount: 5,
      activeAgentCount: 2,
      completedAgentCount: 1,
      failedAgentCount: 1,
      stoppedAgentCount: 1,
    });
  });

  it("does not let residual active members activate a terminal coordinator", () => {
    const summary = summarizeWorkflowSummary([
      {
        status: "completed",
        updatedAtMs: 200,
        agents: [agent(0, "queued", { queuedAt: 250 }), agent(1, "running", { startedAt: 300 })],
      },
    ]);

    expect(summary).toMatchObject({
      activeWorkflowCount: 0,
      completedWorkflowCount: 1,
      activeAgentCount: 2,
      latestActivityAt: at(300),
    });
  });

  it("returns undefined only when there is no workflow coordinator", () => {
    expect(summarizeWorkflowSummary([])).toBeUndefined();
  });
});

describe("workflow summary projection sources", () => {
  it("keeps runless coordinators and zero-agent workflows while excluding rolled-back runs", () => {
    const activeRunId = RunId.make("run:active");
    const rolledBackRunId = RunId.make("run:rolled-back");
    const activeWorkflow = coordinator("subagent:active", {
      runId: activeRunId,
      updatedAt: at(300),
      workflow: { phases: [], agents: [agent(0, "running", { startedAt: 300 })] },
    });
    const runless = coordinator("subagent:runless", {
      runId: null,
      status: "completed",
      updatedAt: at(200),
      completedAt: at(200),
      workflow: { phases: [], agents: [] },
    });
    const rolledBack = coordinator("subagent:rolled-back", {
      runId: rolledBackRunId,
      workflow: { phases: [], agents: [agent(0, "completed")] },
    });
    const projection = {
      runs: [
        { id: activeRunId, status: "running" },
        { id: rolledBackRunId, status: "rolled_back" },
      ],
      subagents: [activeWorkflow, rolledBack, runless],
    } as unknown as Pick<OrchestrationV2ThreadProjection, "runs" | "subagents">;

    expect(workflowSummaryFromProjection(projection)).toEqual({
      latestActivityAt: at(300),
      workflowCount: 2,
      activeWorkflowCount: 1,
      completedWorkflowCount: 1,
      failedWorkflowCount: 0,
      stoppedWorkflowCount: 0,
      agentCount: 1,
      activeAgentCount: 1,
      completedAgentCount: 0,
      failedAgentCount: 0,
      stoppedAgentCount: 0,
    });
  });

  it("groups SQL rows by thread and reports the largest workflow revision", () => {
    const first = Date.parse("2026-01-01T00:00:01.000Z");
    const second = Date.parse("2026-01-01T00:00:02.000Z");
    const rows = [
      {
        thread_id: "thread:a",
        workflow_revision: 12,
        coordinator_status: "running" as const,
        parked: 0,
        updated_at: new Date(first).toISOString(),
        agents_json: JSON.stringify([
          { state: "completed", completedAt: first },
          { state: "failed", stopped: 1 },
        ]),
      },
      {
        thread_id: "thread:a",
        workflow_revision: 18,
        coordinator_status: "idle" as const,
        parked: 1,
        updated_at: new Date(second).toISOString(),
        agents_json: JSON.stringify([{ state: "running", startedAt: second + 50 }]),
      },
      {
        thread_id: "thread:b",
        workflow_revision: null,
        coordinator_status: "failed" as const,
        parked: null,
        updated_at: new Date(first).toISOString(),
        agents_json: "[]",
      },
    ];

    const summaries = workflowSummariesFromSqlRows(rows);

    expect(summaries.get("thread:a")).toEqual({
      latestActivityAt: at(second + 50),
      revision: 18,
      workflowCount: 2,
      activeWorkflowCount: 2,
      completedWorkflowCount: 0,
      failedWorkflowCount: 0,
      stoppedWorkflowCount: 0,
      agentCount: 3,
      activeAgentCount: 1,
      completedAgentCount: 1,
      failedAgentCount: 0,
      stoppedAgentCount: 1,
    });
    expect(summaries.get("thread:b")).toEqual({
      latestActivityAt: at(first),
      workflowCount: 1,
      activeWorkflowCount: 0,
      completedWorkflowCount: 0,
      failedWorkflowCount: 1,
      stoppedWorkflowCount: 0,
      agentCount: 0,
      activeAgentCount: 0,
      completedAgentCount: 0,
      failedAgentCount: 0,
      stoppedAgentCount: 0,
    });
    expect(summaries.size).toBe(2);
  });
});

describe("workflow summary for provider-native batches", () => {
  const runId = RunId.make("run:batch");
  const native = (id: string, overrides: Partial<OrchestrationV2Subagent> = {}) =>
    coordinator(id, {
      runId,
      origin: "provider_native",
      childThreadId: ThreadId.make(`thread:child:${id}`),
      status: "completed",
      startedAt: at(1_000),
      completedAt: at(2_000),
      updatedAt: at(2_000),
      ...overrides,
    });

  it("counts a run's parallel native subagents as one batch workflow", () => {
    const projection = {
      runs: [{ id: runId, status: "running" }],
      subagents: [
        native("subagent:a"),
        native("subagent:b", { status: "running", completedAt: null, updatedAt: at(3_000) }),
      ],
    } as unknown as Pick<OrchestrationV2ThreadProjection, "runs" | "subagents">;

    expect(workflowSummaryFromProjection(projection)).toMatchObject({
      workflowCount: 1,
      activeWorkflowCount: 1,
      agentCount: 2,
      activeAgentCount: 1,
      completedAgentCount: 1,
    });
  });

  it("ignores lone native subagents and rolled-back runs", () => {
    const rolledBack = RunId.make("run:rolled-back");
    const projection = {
      runs: [
        { id: runId, status: "completed" },
        { id: rolledBack, status: "rolled_back" },
      ],
      subagents: [
        native("subagent:lone"),
        native("subagent:r1", { runId: rolledBack }),
        native("subagent:r2", { runId: rolledBack }),
      ],
    } as unknown as Pick<OrchestrationV2ThreadProjection, "runs" | "subagents">;
    expect(workflowSummaryFromProjection(projection)).toBeUndefined();
  });

  it("matches the SQL path for the same subagents", () => {
    const row = (id: string, status: "completed" | "running", completed: string | null) => ({
      subagent_id: id,
      thread_id: "thread:a",
      run_id: "run:batch",
      child_thread_id: `thread:child:${id}`,
      origin: "provider_native" as const,
      driver: "codex",
      status,
      parked: null,
      started_at: new Date(1_000).toISOString(),
      completed_at: completed,
      updated_at: new Date(completed === null ? 3_000 : 2_000).toISOString(),
    });
    const summaries = workflowSummariesFromSqlRows(
      [],
      [row("a", "completed", new Date(2_000).toISOString()), row("b", "running", null)],
    );
    expect(summaries.get("thread:a")).toMatchObject({
      workflowCount: 1,
      activeWorkflowCount: 1,
      agentCount: 2,
      activeAgentCount: 1,
      completedAgentCount: 1,
    });
    expect(summaries.get("thread:a")).not.toHaveProperty("revision");
  });
});
