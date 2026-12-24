import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, expect, it } from "@effect/vitest";
import { EventId, NodeId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2Subagent,
  OrchestrationV2WorkflowAgent,
  OrchestrationV2WorkflowSummary,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Tracer from "effect/Tracer";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import {
  makeRun,
  makeThread,
  runEvent,
  threadCreatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { workflowSummaryFromProjection } from "./workflowSummary.ts";

const layerTest = Layer.mergeAll(
  ProjectionStore.layer.pipe(
    Layer.provide(NodeCrypto.layerDigest),
    Layer.provideMerge(SqlitePersistence.layerMemory),
  ),
  SqlitePersistence.layerMemory,
);
const driver = ProviderDriverKind.make("codex");
const providerInstanceId = ProviderInstanceId.make("codex");
const at = (ms: number) => DateTime.makeUnsafe(ms);

function agent(
  index: number,
  state: OrchestrationV2WorkflowAgent["state"],
  overrides: Partial<OrchestrationV2WorkflowAgent> = {},
): OrchestrationV2WorkflowAgent {
  return { index, label: `Agent ${index}`, state, ...overrides };
}

function subagent(
  threadId: ThreadId,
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
    driver,
    providerInstanceId,
    providerThreadId: null,
    childThreadId: null,
    nativeTaskRef: null,
    prompt: "Run the workflow",
    title: id,
    model: null,
    status: "running",
    result: null,
    startedAt: at(100),
    completedAt: null,
    updatedAt: at(500),
    ...overrides,
  };
}

function subagentUpdatedEvent(
  eventId: string,
  item: OrchestrationV2Subagent,
  occurredAt = item.updatedAt,
): Extract<OrchestrationV2DomainEvent, { readonly type: "subagent.updated" }> {
  return {
    id: EventId.make(eventId),
    type: "subagent.updated",
    threadId: item.threadId,
    ...(item.runId === null ? {} : { runId: item.runId }),
    nodeId: item.id,
    driver: item.driver,
    providerInstanceId: item.providerInstanceId,
    occurredAt,
    payload: item,
  };
}

function comparableSummary(summary: OrchestrationV2WorkflowSummary) {
  const { revision: _revision, ...rest } = summary;
  return {
    ...rest,
    latestActivityAt: DateTime.formatIso(summary.latestActivityAt),
  };
}

function traceSqlStatements() {
  const statements: Array<string> = [];
  const tracer = Tracer.make({
    span(options) {
      const span = new Tracer.NativeSpan(options);
      const end = span.end.bind(span);
      span.end = (endTime, exit) => {
        end(endTime, exit);
        const query = span.attributes.get("db.query.text");
        if (typeof query === "string") statements.push(query);
      };
      return span;
    },
  });
  return { statements, tracer };
}

it.layer(layerTest)("workflow summary projection shell", (it) => {
  it.effect("matches the pure aggregator, tracks revision, and drops rolled-back workflows", () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const commit = (event: OrchestrationV2DomainEvent) =>
        sql`
          INSERT INTO orchestration_events (
            event_id, aggregate_kind, stream_id, stream_version, event_type,
            occurred_at, actor_kind, payload_json, metadata_json, application_event_version
          ) VALUES (
            ${event.id}, 'thread', ${event.threadId},
            (SELECT COALESCE(MAX(stream_version), 0) + 1
             FROM orchestration_events
             WHERE aggregate_kind = 'thread' AND stream_id = ${event.threadId}),
            ${event.type}, ${DateTime.formatIso(event.occurredAt)}, 'server',
            ${JSON.stringify(event.payload)}, '{}', 2
          )
        `.pipe(Effect.andThen(store.apply(event)));
      const threadId = ThreadId.make("thread:workflow-shell");
      const activeRunId = RunId.make("run:workflow-active");
      const rolledBackRunId = RunId.make("run:workflow-rolled-back");
      const now = at(100);
      yield* commit(
        threadCreatedEvent("event:workflow-shell:thread", makeThread(threadId, now), now),
      );
      const activeRun = makeRun(threadId, activeRunId, now, { status: "running" });
      const rolledBackRun = makeRun(threadId, rolledBackRunId, now, {
        status: "running",
        ordinal: 2,
      });
      yield* commit(runEvent("event:workflow-shell:run:active", "run.created", activeRun));
      yield* commit(runEvent("event:workflow-shell:run:rolled-back", "run.created", rolledBackRun));
      yield* commit(
        runEvent("event:workflow-shell:run:rolled-back:completed", "run.updated", {
          ...rolledBackRun,
          status: "rolled_back",
          completedAt: now,
        }),
      );

      const activeCoordinator = subagent(threadId, "subagent:active", {
        runId: activeRunId,
        updatedAt: at(500),
        workflow: {
          phases: [],
          agents: [
            agent(0, "running", { startedAt: 700 }),
            agent(1, "completed", { cached: true, completedAt: 600 }),
            agent(2, "failed", { stopped: true, completedAt: 650 }),
          ],
        },
      });
      const rolledBackCoordinator = subagent(threadId, "subagent:rolled-back", {
        runId: rolledBackRunId,
        status: "completed",
        updatedAt: at(550),
        completedAt: at(550),
        workflow: { phases: [], agents: [agent(0, "completed")] },
      });
      const runlessCoordinator = subagent(threadId, "subagent:runless", {
        runId: null,
        status: "completed",
        updatedAt: at(800),
        completedAt: at(800),
        workflow: { phases: [], agents: [] },
      });
      const terminalResidual = subagent(threadId, "subagent:terminal-residual", {
        status: "completed",
        updatedAt: at(900),
        completedAt: at(900),
        workflow: {
          phases: [],
          agents: [agent(0, "running", { startedAt: 950 })],
        },
      });
      const zeroAgentFailure = subagent(threadId, "subagent:zero-failure", {
        status: "failed",
        updatedAt: at(1_000),
        completedAt: at(1_000),
        workflow: { phases: [], agents: [] },
      });

      yield* commit(subagentUpdatedEvent("event:workflow-shell:active", activeCoordinator));
      yield* commit(
        subagentUpdatedEvent("event:workflow-shell:rolled-back", rolledBackCoordinator),
      );
      yield* commit(subagentUpdatedEvent("event:workflow-shell:runless", runlessCoordinator));
      yield* commit(subagentUpdatedEvent("event:workflow-shell:terminal", terminalResidual));
      yield* commit(subagentUpdatedEvent("event:workflow-shell:zero", zeroAgentFailure));

      const records = yield* store.getThreadRecords(threadId, ["runs", "subagents"]);
      const pureSummary = workflowSummaryFromProjection(records);
      assert.isDefined(pureSummary);
      const shell = yield* store.getThreadShell(threadId);
      assert.isNotNull(shell);
      const sqlSummary = shell.workflowSummary;
      assert.isDefined(sqlSummary);
      assert.isNumber(sqlSummary.revision);
      expect(comparableSummary(sqlSummary)).toEqual(comparableSummary(pureSummary));
      expect(comparableSummary(sqlSummary)).toEqual({
        latestActivityAt: "1970-01-01T00:00:01.000Z",
        workflowCount: 4,
        activeWorkflowCount: 1,
        completedWorkflowCount: 2,
        failedWorkflowCount: 1,
        stoppedWorkflowCount: 0,
        agentCount: 4,
        activeAgentCount: 2,
        completedAgentCount: 1,
        failedAgentCount: 0,
        stoppedAgentCount: 1,
      });

      const beforeRevision = sqlSummary.revision!;
      const updatedActiveCoordinator = {
        ...activeCoordinator,
        workflow: {
          ...activeCoordinator.workflow!,
          agents: activeCoordinator.workflow!.agents.map((item) =>
            item.index === 0 ? { ...item, effort: "high" } : item,
          ),
        },
      };
      yield* commit(
        subagentUpdatedEvent(
          "event:workflow-shell:active-effort",
          updatedActiveCoordinator,
          at(600),
        ),
      );
      const afterEffort = (yield* store.getThreadShell(threadId))?.workflowSummary;
      assert.isDefined(afterEffort);
      assert.isTrue(afterEffort.revision! > beforeRevision);
      expect(comparableSummary(afterEffort)).toEqual(comparableSummary(sqlSummary));

      const rolledBackActiveRun = {
        ...activeRun,
        status: "rolled_back" as const,
        completedAt: at(700),
      };
      yield* commit(
        runEvent(
          "event:workflow-shell:run:active-rollback",
          "run.updated",
          rolledBackActiveRun,
          at(700),
        ),
      );
      const afterRollback = (yield* store.getThreadShell(threadId))?.workflowSummary;
      assert.isDefined(afterRollback);
      expect(comparableSummary(afterRollback)).toEqual({
        latestActivityAt: "1970-01-01T00:00:01.000Z",
        workflowCount: 3,
        activeWorkflowCount: 0,
        completedWorkflowCount: 2,
        failedWorkflowCount: 1,
        stoppedWorkflowCount: 0,
        agentCount: 1,
        activeAgentCount: 1,
        completedAgentCount: 0,
        failedAgentCount: 0,
        stoppedAgentCount: 0,
      });
    }),
  );

  it.effect("summarizes provider-native subagent batches like the pure aggregator", () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.make("thread:workflow-batch");
      const runId = RunId.make("run:workflow-batch");
      const lonelyRunId = RunId.make("run:workflow-batch-lonely");
      const now = at(100);
      yield* store.apply(
        threadCreatedEvent("event:workflow-batch:thread", makeThread(threadId, now), now),
      );
      yield* store.apply(
        runEvent(
          "event:workflow-batch:run",
          "run.created",
          makeRun(threadId, runId, now, { status: "running" }),
        ),
      );
      yield* store.apply(
        runEvent(
          "event:workflow-batch:run-lonely",
          "run.created",
          makeRun(threadId, lonelyRunId, now, { status: "running", ordinal: 2 }),
        ),
      );
      const native = (id: string, overrides: Partial<OrchestrationV2Subagent> = {}) =>
        subagent(threadId, id, {
          runId,
          origin: "provider_native",
          childThreadId: ThreadId.make(`thread:child:${id}`),
          startedAt: at(1_000),
          ...overrides,
        });
      const items = [
        native("subagent:batch-a", {
          status: "completed",
          completedAt: at(2_000),
          updatedAt: at(2_000),
        }),
        native("subagent:batch-b", { status: "running", updatedAt: at(3_000) }),
        native("subagent:batch-c", {
          status: "cancelled",
          completedAt: at(2_500),
          updatedAt: at(2_500),
        }),
        // Not eligible: Claude has its own workflows, and a lone run is no workflow.
        native("subagent:batch-claude", {
          driver: ProviderDriverKind.make("claudeAgent"),
          updatedAt: at(9_000),
        }),
        native("subagent:batch-lonely", { runId: lonelyRunId, updatedAt: at(9_500) }),
      ];
      for (const [index, item] of items.entries()) {
        yield* store.apply(subagentUpdatedEvent(`event:workflow-batch:${index}`, item));
      }

      const records = yield* store.getThreadRecords(threadId, ["runs", "subagents"]);
      const pureSummary = workflowSummaryFromProjection(records);
      assert.isDefined(pureSummary);
      const sqlSummary = (yield* store.getThreadShell(threadId))?.workflowSummary;
      assert.isDefined(sqlSummary);
      expect(comparableSummary(sqlSummary)).toEqual(comparableSummary(pureSummary));
      expect(comparableSummary(sqlSummary)).toMatchObject({
        workflowCount: 1,
        activeWorkflowCount: 1,
        agentCount: 3,
        activeAgentCount: 1,
        completedAgentCount: 1,
        stoppedAgentCount: 1,
      });

      const { statements, tracer } = traceSqlStatements();
      yield* store.getThreadShell(threadId).pipe(Effect.withTracer(tracer));
      const batchQuery = statements.find(
        (statement) =>
          statement.includes("s.child_thread_id IS NOT NULL") &&
          statement.includes("requested_threads"),
      );
      assert.isDefined(batchQuery);
      const plan = (yield* sql.unsafe<{ readonly detail: string }>(
        `EXPLAIN QUERY PLAN ${batchQuery}`,
        [JSON.stringify([threadId])],
      ))
        .map((row) => row.detail)
        .join("\n");
      expect(plan).toContain("orchestration_v2_projection_subagents_thread_idx");
    }),
  );

  it.effect("uses the thread and event indexes in one workflow summary query", () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.make("thread:workflow-plan");
      const now = at(1_000);
      yield* store.apply(
        threadCreatedEvent("event:workflow-plan:thread", makeThread(threadId, now), now),
      );
      yield* store.apply(
        subagentUpdatedEvent(
          "event:workflow-plan:subagent",
          subagent(threadId, "subagent:plan", {
            updatedAt: now,
            workflow: { phases: [], agents: [agent(0, "running", { startedAt: 1_100 })] },
          }),
        ),
      );

      const { statements, tracer } = traceSqlStatements();
      yield* store.getThreadShell(threadId).pipe(Effect.withTracer(tracer));
      const workflowQueries = statements.filter(
        (statement) =>
          statement.includes("workflow_revision") && statement.includes("json_group_array"),
      );
      expect(workflowQueries).toHaveLength(1);
      const workflowQuery = workflowQueries[0]!;
      expect(workflowQuery.split("?").length - 1).toBe(1);
      expect(workflowQuery).toContain("requested_threads AS MATERIALIZED");
      expect(workflowQuery).toContain("workflow_revisions AS MATERIALIZED");
      const plan = (yield* sql.unsafe<{ readonly detail: string }>(
        `EXPLAIN QUERY PLAN ${workflowQuery}`,
        [JSON.stringify([threadId])],
      ))
        .map((row) => row.detail)
        .join("\n");

      expect(plan).toContain("MATERIALIZE workflow_revisions");
      expect(plan).toContain("orchestration_v2_projection_subagents_thread_idx");
      expect(plan).toContain("orchestration_events_v2_workflow_updated_idx");
      expect(plan).not.toContain("idx_orchestration_events_agent_stream_sequence");
      const indexRows = yield* sql<{ readonly sql: string }>`
        SELECT sql FROM sqlite_master
        WHERE type = 'index' AND name = 'orchestration_events_v2_workflow_updated_idx'
      `;
      expect(indexRows).toHaveLength(1);
      expect(indexRows[0]!.sql).toContain("event_type = 'subagent.updated'");
      expect(indexRows[0]!.sql).toContain("json_type(payload_json, '$.workflow') = 'object'");
    }),
  );

  it.effect("summarizes a large mixed workflow fixture in one batch query", () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const commit = (event: OrchestrationV2DomainEvent) =>
        sql`
          INSERT INTO orchestration_events (
            event_id, aggregate_kind, stream_id, stream_version, event_type,
            occurred_at, actor_kind, payload_json, metadata_json, application_event_version
          ) VALUES (
            ${event.id}, 'thread', ${event.threadId},
            (SELECT COALESCE(MAX(stream_version), 0) + 1
             FROM orchestration_events
             WHERE aggregate_kind = 'thread' AND stream_id = ${event.threadId}),
            ${event.type}, ${DateTime.formatIso(event.occurredAt)}, 'server',
            ${JSON.stringify(event.payload)}, '{}', 2
          )
        `.pipe(Effect.andThen(store.apply(event)));
      const threadId = ThreadId.make("thread:workflow-scale");
      const emptyThreadId = ThreadId.make("thread:workflow-scale-empty");
      const now = at(10_000);
      yield* commit(
        threadCreatedEvent("event:workflow-scale:thread", makeThread(threadId, now), now),
      );
      yield* commit(
        threadCreatedEvent(
          "event:workflow-scale:empty-thread",
          makeThread(emptyThreadId, now),
          now,
        ),
      );

      const historyWorkflowCount = 20;
      const ordinarySubagentCount = 80;
      for (let index = 0; index < historyWorkflowCount; index++) {
        const hasAgent = index % 5 !== 0;
        yield* commit(
          subagentUpdatedEvent(
            `event:workflow-scale:history:${index}`,
            subagent(threadId, `subagent:workflow:history:${index}`, {
              status: "completed",
              completedAt: at(2_000 + index),
              updatedAt: at(2_000 + index),
              workflow: {
                phases: [],
                agents: hasAgent
                  ? [
                      agent(0, "completed", {
                        startedAt: 1_000 + index,
                        completedAt: 2_000 + index,
                      }),
                    ]
                  : [],
              },
            }),
          ),
        );
      }
      for (let index = 0; index < ordinarySubagentCount; index++) {
        yield* commit(
          subagentUpdatedEvent(
            `event:workflow-scale:ordinary:${index}`,
            subagent(threadId, `subagent:ordinary:${index}`, {
              status: "completed",
              completedAt: now,
              updatedAt: now,
            }),
          ),
        );
      }

      let activeCoordinator = subagent(threadId, "subagent:workflow:active", {
        status: "running",
        updatedAt: at(11_000),
        workflow: {
          phases: [],
          agents: [agent(0, "running", { startedAt: 11_001 })],
        },
      });
      yield* commit(subagentUpdatedEvent("event:workflow-scale:active", activeCoordinator));
      const initialSummary = (yield* store.getThreadShell(threadId))?.workflowSummary;
      assert.isNumber(initialSummary?.revision);
      const revisionBeforeProgress = initialSummary!.revision!;
      expect(comparableSummary(initialSummary!)).toEqual({
        latestActivityAt: "1970-01-01T00:00:11.001Z",
        workflowCount: 21,
        activeWorkflowCount: 1,
        completedWorkflowCount: 20,
        failedWorkflowCount: 0,
        stoppedWorkflowCount: 0,
        agentCount: 17,
        activeAgentCount: 1,
        completedAgentCount: 16,
        failedAgentCount: 0,
        stoppedAgentCount: 0,
      });

      for (let index = 0; index < 12; index++) {
        activeCoordinator = {
          ...activeCoordinator,
          workflow: {
            ...activeCoordinator.workflow!,
            agents: activeCoordinator.workflow!.agents.map((item) => ({
              ...item,
              effort: `effort-${index}`,
            })),
          },
        };
        yield* commit(
          subagentUpdatedEvent(
            `event:workflow-scale:progress:${index}`,
            activeCoordinator,
            at(11_002 + index),
          ),
        );
      }

      const { statements, tracer } = traceSqlStatements();
      const decode = yield* sql
        .withTransaction(
          store.readShellSnapshot({ location: "active", threadIds: [threadId, emptyThreadId] }),
        )
        .pipe(Effect.withTracer(tracer));
      const snapshot = yield* decode.pipe(Effect.withTracer(tracer));
      const shell = snapshot.threads.find((candidate) => candidate.id === threadId);
      const emptyShell = snapshot.threads.find((candidate) => candidate.id === emptyThreadId);
      assert.isDefined(shell);
      assert.isDefined(shell.workflowSummary);
      assert.isUndefined(emptyShell?.workflowSummary);
      expect(comparableSummary(shell.workflowSummary)).toEqual({
        latestActivityAt: "1970-01-01T00:00:11.001Z",
        workflowCount: 21,
        activeWorkflowCount: 1,
        completedWorkflowCount: 20,
        failedWorkflowCount: 0,
        stoppedWorkflowCount: 0,
        agentCount: 17,
        activeAgentCount: 1,
        completedAgentCount: 16,
        failedAgentCount: 0,
        stoppedAgentCount: 0,
      });
      assert.isTrue(shell.workflowSummary.revision! > revisionBeforeProgress);
      const workflowQueries = statements.filter((statement) =>
        statement.includes("workflow_revision"),
      );
      expect(workflowQueries).toHaveLength(1);
    }),
  );

  it.effect("drops workflowSummary when the last workflow run is rolled back", () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const commit = (event: OrchestrationV2DomainEvent) =>
        sql`
          INSERT INTO orchestration_events (
            event_id, aggregate_kind, stream_id, stream_version, event_type,
            occurred_at, actor_kind, payload_json, metadata_json, application_event_version
          ) VALUES (
            ${event.id}, 'thread', ${event.threadId},
            (SELECT COALESCE(MAX(stream_version), 0) + 1
             FROM orchestration_events
             WHERE aggregate_kind = 'thread' AND stream_id = ${event.threadId}),
            ${event.type}, ${DateTime.formatIso(event.occurredAt)}, 'server',
            ${JSON.stringify(event.payload)}, '{}', 2
          )
        `.pipe(Effect.andThen(store.apply(event)));
      const threadId = ThreadId.make("thread:workflow-last-rollback");
      const runId = RunId.make("run:workflow-last-rollback");
      const now = at(2_000);
      yield* commit(
        threadCreatedEvent("event:workflow-last:thread", makeThread(threadId, now), now),
      );
      const run = makeRun(threadId, runId, now, { status: "running" });
      yield* commit(runEvent("event:workflow-last:run", "run.created", run));
      yield* commit(
        subagentUpdatedEvent(
          "event:workflow-last:coordinator",
          subagent(threadId, "subagent:last", {
            runId,
            updatedAt: at(2_100),
            workflow: { phases: [], agents: [agent(0, "running", { startedAt: 2_100 })] },
          }),
        ),
      );
      assert.isDefined((yield* store.getThreadShell(threadId))?.workflowSummary);

      yield* commit(
        runEvent("event:workflow-last:rollback", "run.updated", {
          ...run,
          status: "rolled_back",
          completedAt: at(2_200),
        }),
      );
      const shell = yield* store.getThreadShell(threadId);
      assert.isNotNull(shell);
      expect(shell.workflowSummary).toBeUndefined();
    }),
  );

  it.effect("ignores malformed workflow payloads without failing the shell read", () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.make("thread:workflow-malformed");
      const now = at(2_000);
      yield* store.apply(
        threadCreatedEvent("event:workflow-malformed:thread", makeThread(threadId, now), now),
      );
      const payloads = [
        "{",
        JSON.stringify({ workflow: { phases: [], agents: null } }),
        JSON.stringify({ workflow: { phases: [], agents: "not-an-array" } }),
        JSON.stringify({ workflow: { phases: [], agents: { 0: { state: "running" } } } }),
        JSON.stringify({ workflow: { phases: [], agents: ["not-an-object"] } }),
        JSON.stringify({
          workflow: { phases: [], agents: [{ state: "running" }, null] },
        }),
        JSON.stringify({
          workflow: { phases: [], agents: [{ state: "running", startedAt: 2_100 }] },
        }),
      ];
      for (const [index, payload] of payloads.entries()) {
        yield* sql`
          INSERT INTO orchestration_v2_projection_subagents (
            subagent_id, thread_id, run_id, parent_node_id, provider, origin, status, updated_at,
            payload_json
          ) VALUES (
            ${`subagent:malformed:${index}`}, ${threadId}, NULL, 'node:root', 'codex', 'app_owned',
            'running', ${DateTime.formatIso(now)}, ${payload}
          )
        `;
      }

      const shell = yield* store.getThreadShell(threadId);
      assert.isNotNull(shell);
      const summary = shell.workflowSummary;
      assert.isDefined(summary);
      expect(comparableSummary(summary)).toEqual({
        latestActivityAt: "1970-01-01T00:00:02.100Z",
        workflowCount: 1,
        activeWorkflowCount: 1,
        completedWorkflowCount: 0,
        failedWorkflowCount: 0,
        stoppedWorkflowCount: 0,
        agentCount: 1,
        activeAgentCount: 1,
        completedAgentCount: 0,
        failedAgentCount: 0,
        stoppedAgentCount: 0,
      });
    }),
  );
});
