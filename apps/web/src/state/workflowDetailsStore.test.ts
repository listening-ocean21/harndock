import { EnvironmentId, NodeId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EMPTY_WORKFLOW_THREAD_STATE, useWorkflowDetailsStore } from "./workflowDetailsStore.ts";

const local = EnvironmentId.make("local");
const remote = EnvironmentId.make("remote");
const threadA = ThreadId.make("thread:a");
const threadB = ThreadId.make("thread:b");
const coordinatorA = NodeId.make("coordinator:a");
const coordinatorB = NodeId.make("coordinator:b");

const stateFor = (environmentId: EnvironmentId, threadId: ThreadId) =>
  useWorkflowDetailsStore.getState().byThread[scopedThreadKey({ environmentId, threadId })];

describe("workflowDetailsStore", () => {
  beforeEach(() => {
    useWorkflowDetailsStore.setState({ byThread: {} });
  });

  it("toggles and collapses the tree without creating state for other threads", () => {
    const store = useWorkflowDetailsStore.getState();
    expect(stateFor(local, threadA)).toBeUndefined();

    store.toggleTree(local, threadA);
    expect(stateFor(local, threadA)).toEqual({
      ...EMPTY_WORKFLOW_THREAD_STATE,
      treeExpanded: true,
    });
    store.collapseTree(local, threadA);
    expect(stateFor(local, threadA)?.treeExpanded).toBe(false);
    const before = useWorkflowDetailsStore.getState().byThread;
    store.collapseTree(local, threadA);
    expect(useWorkflowDetailsStore.getState().byThread).toBe(before);
    expect(stateFor(local, threadB)).toBeUndefined();
  });

  it("resets tree expansion without clearing the selection", () => {
    const store = useWorkflowDetailsStore.getState();
    store.toggleTree(local, threadA);
    store.initializeLatestCoordinator(local, threadA, coordinatorA);
    store.setSelection(local, threadA, { coordinatorId: coordinatorA, agentIndex: 2 });

    store.resetTree(local, threadA);
    expect(stateFor(local, threadA)?.treeExpanded).toBe(false);
    expect(stateFor(local, threadA)?.expandedCoordinatorIds).toBeNull();
    expect(stateFor(local, threadA)?.selection?.coordinatorId).toBe(coordinatorA);
    expect(stateFor(local, threadA)?.selection?.agentIndex).toBe(2);

    const before = useWorkflowDetailsStore.getState().byThread;
    store.resetTree(local, threadA);
    expect(useWorkflowDetailsStore.getState().byThread).toBe(before);
  });

  it("initializes the latest coordinator once and preserves explicit expansions", () => {
    const store = useWorkflowDetailsStore.getState();
    store.initializeLatestCoordinator(local, threadA, coordinatorA);
    expect(stateFor(local, threadA)?.expandedCoordinatorIds).toEqual([coordinatorA]);
    store.initializeLatestCoordinator(local, threadA, coordinatorB);
    expect(stateFor(local, threadA)?.expandedCoordinatorIds).toEqual([coordinatorA]);

    store.toggleCoordinator(local, threadA, coordinatorA);
    expect(stateFor(local, threadA)?.expandedCoordinatorIds).toEqual([]);
    store.initializeLatestCoordinator(local, threadA, coordinatorB);
    expect(stateFor(local, threadA)?.expandedCoordinatorIds).toEqual([]);

    store.toggleCoordinator(local, threadA, coordinatorB);
    expect(stateFor(local, threadA)?.expandedCoordinatorIds).toEqual([coordinatorB]);
    store.toggleCoordinator(local, threadA, coordinatorB);
    expect(stateFor(local, threadA)?.expandedCoordinatorIds).toEqual([]);
  });

  it("isolates selections by environment and thread and supports clearing one thread", () => {
    const store = useWorkflowDetailsStore.getState();
    store.toggleTree(local, threadA);
    store.setSelection(local, threadA, { coordinatorId: coordinatorA, agentIndex: 2 });
    store.setSelection(remote, threadA, { coordinatorId: coordinatorB });
    store.setSelection(local, threadB, { coordinatorId: coordinatorB });

    expect(stateFor(local, threadA)?.selection).toEqual({
      environmentId: local,
      threadId: threadA,
      coordinatorId: coordinatorA,
      agentIndex: 2,
    });
    expect(stateFor(remote, threadA)?.selection).toEqual({
      environmentId: remote,
      threadId: threadA,
      coordinatorId: coordinatorB,
    });
    expect(stateFor(local, threadB)?.selection).toEqual({
      environmentId: local,
      threadId: threadB,
      coordinatorId: coordinatorB,
    });

    store.setSelection(local, threadA, { coordinatorId: coordinatorA });
    expect(stateFor(local, threadA)?.selection).toEqual({
      environmentId: local,
      threadId: threadA,
      coordinatorId: coordinatorA,
    });

    store.clearThread(local, threadA);
    expect(stateFor(local, threadA)).toBeUndefined();
    expect(stateFor(remote, threadA)?.selection?.coordinatorId).toBe(coordinatorB);
    expect(stateFor(local, threadB)?.selection?.coordinatorId).toBe(coordinatorB);
  });
});
