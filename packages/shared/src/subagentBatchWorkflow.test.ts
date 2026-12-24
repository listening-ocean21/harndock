import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  groupSubagentBatchWorkflows,
  summarizeSubagentBatchWorkflows,
  synthesizeSubagentBatchWorkflows,
  type BatchWorkflowSource,
} from "./subagentBatchWorkflow.ts";

const T0 = Date.parse("2026-12-23T10:00:00.000Z");

function subagent(
  id: string,
  overrides: Partial<Record<string, unknown>> = {},
): OrchestrationV2Subagent {
  const startedMs = (overrides.startedMs as number | undefined) ?? T0;
  const completedMs = overrides.completedMs as number | null | undefined;
  const { startedMs: _s, completedMs: _c, ...rest } = overrides;
  return {
    id,
    threadId: "thread-1",
    runId: "run-1",
    parentNodeId: "node-1",
    origin: "provider_native",
    createdBy: { kind: "provider" },
    driver: "codex",
    providerInstanceId: "codex",
    providerThreadId: null,
    childThreadId: `child-${id}`,
    nativeTaskRef: null,
    prompt: `Count files for ${id}\nmore detail`,
    title: null,
    model: "gpt-x",
    status: "completed",
    result: `result ${id}`,
    startedAt: DateTime.makeUnsafe(startedMs),
    completedAt: completedMs == null ? null : DateTime.makeUnsafe(completedMs),
    updatedAt: DateTime.makeUnsafe(completedMs ?? startedMs),
    ...rest,
  } as unknown as OrchestrationV2Subagent;
}

describe("synthesizeSubagentBatchWorkflows", () => {
  it("groups parallel native subagents of one run into one phase", () => {
    const [coordinator, ...rest] = synthesizeSubagentBatchWorkflows([
      subagent("a", { completedMs: T0 + 40_000 }),
      subagent("b", { startedMs: T0 + 100, completedMs: T0 + 47_000 }),
      subagent("c", { startedMs: T0 + 300, completedMs: T0 + 43_000 }),
    ]);
    expect(rest).toHaveLength(0);
    expect(coordinator?.id).toBe("batch:run-1");
    expect(coordinator?.status).toBe("completed");
    expect(coordinator?.childThreadId).toBeNull();
    expect(coordinator?.nativeTaskRef).toBeNull();
    expect(coordinator?.workflow?.phases).toEqual([]);
    expect(coordinator?.workflow?.name).toBeUndefined();
    expect(coordinator?.title).toBeNull();
    expect(coordinator?.workflow?.agents.map((agent) => agent.label)).toEqual([
      "a more detail",
      "b more detail",
      "c more detail",
    ]);
    expect(coordinator?.workflow?.agents.map((agent) => agent.childThreadId)).toEqual([
      "child-a",
      "child-b",
      "child-c",
    ]);
    expect(coordinator?.workflow?.agents[0]).toMatchObject({
      state: "completed",
      phaseIndex: 0,
      durationMs: 40_000,
      model: "gpt-x",
    });
  });

  it("drops a shared prompt opening so labels tell members apart", () => {
    const prompt = (dir: string) =>
      `In D:/Projects/DemoProject, only count .ts files under ${dir}. Report the number.`;
    const [coordinator] = synthesizeSubagentBatchWorkflows([
      subagent("a", { prompt: prompt("apps/web") }),
      subagent("b", { prompt: prompt("apps/server") }),
      subagent("c", { prompt: prompt("packages") }),
    ]);
    const labels = coordinator?.workflow?.agents.map((agent) => agent.label) ?? [];
    expect(new Set(labels).size).toBe(3);
    expect(labels[0]).toMatch(/^apps\/web\. Report/);
    expect(labels[2]).toMatch(/^packages\./);
  });

  it("uses titles as given, joins bare headings, and numbers labels that still collide", () => {
    const [titled] = synthesizeSubagentBatchWorkflows([
      subagent("a", { title: "Reviewer" }),
      subagent("b", { title: "Writer" }),
    ]);
    expect(titled?.workflow?.agents.map((agent) => agent.label)).toEqual(["Reviewer", "Writer"]);
    const [same] = synthesizeSubagentBatchWorkflows([
      subagent("a", { prompt: "审哪些文件：\n" }),
      subagent("b", { prompt: "审哪些文件：\n" }),
    ]);
    expect(same?.workflow?.agents.map((agent) => agent.label)).toEqual([
      "审哪些文件： #1",
      "审哪些文件： #2",
    ]);
    const [empty] = synthesizeSubagentBatchWorkflows([
      subagent("a", { prompt: "" }),
      subagent("b", { prompt: "" }),
    ]);
    expect(empty?.workflow?.agents.map((agent) => agent.label)).toEqual(["Agent 1", "Agent 2"]);
  });

  it("splits sequential launches into phases", () => {
    const [coordinator] = synthesizeSubagentBatchWorkflows([
      subagent("a", { completedMs: T0 + 1_000 }),
      subagent("b", { startedMs: T0 + 500, completedMs: T0 + 1_500 }),
      subagent("c", { startedMs: T0 + 30_000, completedMs: T0 + 31_000 }),
    ]);
    expect(coordinator?.workflow?.agents.map((agent) => agent.phaseIndex)).toEqual([0, 0, 1]);
    expect(coordinator?.workflow?.agents.every((agent) => agent.phaseTitle === undefined)).toBe(
      true,
    );
  });

  it("derives a running coordinator while any member is active", () => {
    const [coordinator] = synthesizeSubagentBatchWorkflows([
      subagent("a", { status: "running" }),
      subagent("b", { completedMs: T0 + 5_000 }),
    ]);
    expect(coordinator?.status).toBe("running");
    expect(coordinator?.completedAt).toBeNull();
    expect(coordinator?.workflow?.agents.map((agent) => agent.state)).toEqual([
      "running",
      "completed",
    ]);
    // An active member never carries a completion time.
    expect(coordinator?.workflow?.agents[0]?.completedAt).toBeUndefined();
  });

  it("fails when a member failed and marks stopped members", () => {
    const [failed] = synthesizeSubagentBatchWorkflows([
      subagent("a", { status: "failed", completedMs: T0 + 1_000 }),
      subagent("b", { completedMs: T0 + 1_000 }),
    ]);
    expect(failed?.status).toBe("failed");
    const [cancelled] = synthesizeSubagentBatchWorkflows([
      subagent("a", { status: "cancelled", completedMs: T0 + 1_000 }),
      subagent("b", { status: "interrupted", completedMs: T0 + 1_000 }),
    ]);
    expect(cancelled?.status).toBe("cancelled");
    expect(cancelled?.workflow?.agents.every((agent) => agent.stopped === true)).toBe(true);
  });

  it("reads parked workers as a waiting coordinator", () => {
    const [coordinator] = synthesizeSubagentBatchWorkflows([
      subagent("a", { status: "idle", parked: true, driver: "antigravity" }),
      subagent("b", { status: "idle", parked: true, driver: "antigravity" }),
    ]);
    expect(coordinator?.status).toBe("idle");
    expect(coordinator?.parked).toBe(true);
  });

  it("ignores Claude agents, existing workflows, app-owned, childless and lone subagents", () => {
    expect(
      synthesizeSubagentBatchWorkflows([
        subagent("a", { driver: "claudeAgent" }),
        subagent("b", { driver: "claudeAgent" }),
      ]),
    ).toEqual([]);
    expect(
      synthesizeSubagentBatchWorkflows([
        subagent("a", { workflow: { phases: [], agents: [] } }),
        subagent("b"),
      ]),
    ).toEqual([]);
    expect(
      synthesizeSubagentBatchWorkflows([
        subagent("a", { origin: "app_owned" }),
        subagent("b", { childThreadId: null }),
        subagent("c", { runId: null }),
      ]),
    ).toEqual([]);
    expect(synthesizeSubagentBatchWorkflows([subagent("a")])).toEqual([]);
  });

  it("keeps runs apart, uses the newest record per child thread and skips excluded runs", () => {
    const stale = subagent("a", { status: "running", childThreadId: "child-shared" });
    const fresh = subagent("a2", {
      childThreadId: "child-shared",
      completedMs: T0 + 9_000,
      startedMs: T0,
    });
    const result = synthesizeSubagentBatchWorkflows([
      stale,
      fresh,
      subagent("b"),
      subagent("x", { runId: "run-2" }),
      subagent("y", { runId: "run-2" }),
    ]);
    expect(result.map((entry) => entry.id).toSorted()).toEqual(["batch:run-1", "batch:run-2"]);
    const run1 = result.find((entry) => entry.id === "batch:run-1");
    expect(run1?.workflow?.agents).toHaveLength(2);
    expect(run1?.status).toBe("completed");
    expect(
      synthesizeSubagentBatchWorkflows([subagent("a"), subagent("b")], {
        isRunExcluded: (runId) => runId === "run-1",
      }),
    ).toEqual([]);
  });

  it("is deterministic across calls", () => {
    const input = [subagent("b", { startedMs: T0 + 1 }), subagent("a")];
    expect(synthesizeSubagentBatchWorkflows(input)).toEqual(
      synthesizeSubagentBatchWorkflows(input),
    );
  });
});

describe("summarizeSubagentBatchWorkflows", () => {
  const source = (id: string, status: BatchWorkflowSource["status"]): BatchWorkflowSource => ({
    id,
    threadId: "thread-1",
    runId: "run-1",
    childThreadId: `child-${id}`,
    origin: "provider_native",
    driver: "codex",
    hasWorkflow: false,
    status,
    parked: false,
    startedAtMs: T0,
    completedAtMs: status === "running" ? null : T0 + 1_000,
    updatedAtMs: T0 + 1_000,
  });

  it("reports the same groups as the full synthesis, per thread", () => {
    const summary = summarizeSubagentBatchWorkflows([
      source("a", "running"),
      source("b", "completed"),
    ]);
    const entries = summary.get("thread-1");
    expect(entries).toHaveLength(1);
    expect(entries?.[0]?.status).toBe("running");
    expect(entries?.[0]?.agents.map((agent) => agent.state)).toEqual(["running", "completed"]);
    expect(groupSubagentBatchWorkflows([source("a", "running")])).toEqual([]);
  });
});
