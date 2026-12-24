import type { EnvironmentThreadWorkflowSummary } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, NodeId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Subagent,
  OrchestrationV2SubagentWorkflow,
  OrchestrationV2ThreadProjection,
  OrchestrationV2WorkflowAgent,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";

import { makeThreadProjectionFixture } from "../src/test-fixtures";

export const workflowEnvironmentId = EnvironmentId.make("local");
export const workflowThreadId = ThreadId.make("thread-workflow");

export function at(value: string | number): DateTime.Utc {
  return DateTime.makeUnsafe(value);
}

export function makeWorkflowAgent(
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

export function makeWorkflowCoordinator(
  id: string,
  workflow: OrchestrationV2SubagentWorkflow,
  overrides: Partial<OrchestrationV2Subagent> = {},
): OrchestrationV2Subagent {
  const driver = ProviderDriverKind.make("codex");
  return {
    id: NodeId.make(id),
    threadId: workflowThreadId,
    runId: null,
    parentNodeId: NodeId.make("parent-node"),
    origin: "app_owned",
    createdBy: "agent",
    driver,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerThreadId: null,
    childThreadId: null,
    nativeTaskRef: null,
    prompt: "Run the workflow",
    title: null,
    model: null,
    status: "running",
    result: null,
    startedAt: at("2026-12-22T09:00:00.000Z"),
    completedAt: null,
    updatedAt: at("2026-12-22T10:00:00.000Z"),
    workflow,
    ...overrides,
  };
}

export function makeWorkflowProjection(
  subagents: ReadonlyArray<OrchestrationV2Subagent>,
): OrchestrationV2ThreadProjection {
  const base = makeThreadProjectionFixture();
  return {
    ...base,
    thread: { ...base.thread, id: workflowThreadId },
    subagents: [...subagents],
  };
}

export function makeWorkflowSummary(
  overrides: Partial<EnvironmentThreadWorkflowSummary> = {},
): EnvironmentThreadWorkflowSummary {
  return {
    latestActivityAt: "2026-12-22T09:50:00.000Z",
    workflowCount: 1,
    activeWorkflowCount: 0,
    completedWorkflowCount: 1,
    failedWorkflowCount: 0,
    stoppedWorkflowCount: 0,
    agentCount: 3,
    activeAgentCount: 0,
    completedAgentCount: 2,
    failedAgentCount: 0,
    stoppedAgentCount: 1,
    ...overrides,
  };
}
