import { assert, it } from "@effect/vitest";
import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import { makeRun, runEvent } from "../../testkit/PersistenceFixtures.ts";
import {
  DSH_FALLBACK_MODEL,
  DSH_GATEWAY_ROUTE,
  DSH_OFFICIAL_ROUTE,
} from "../usage/dshOfficialQuota.ts";
import { officialRunSettled } from "./DshOfficialQuotaWorker.ts";

const now = DateTime.makeUnsafe(Date.parse("2026-12-27T04:00:00.000Z"));
const threadId = ThreadId.make("thread:dsh-quota-worker");
const instanceId = ProviderInstanceId.make("dsh");
const route = (name: string): ModelSelection => ({
  instanceId,
  model: JSON.stringify([name, DSH_FALLBACK_MODEL]),
});
const eventFor = (
  status: "completed" | "failed" | "running" | "cancelled",
  modelSelection: ModelSelection,
  type: "run.created" | "run.updated" = "run.updated",
) =>
  runEvent(
    "event:dsh-quota-worker",
    type,
    makeRun(threadId, RunId.make("run:dsh-quota-worker"), now, { status, modelSelection }),
  );

it("treats any settled official-route run as a reason to refresh the spend", () => {
  assert.isTrue(officialRunSettled(eventFor("completed", route(DSH_OFFICIAL_ROUTE))));
  assert.isTrue(officialRunSettled(eventFor("failed", route(DSH_OFFICIAL_ROUTE))));
  assert.isTrue(officialRunSettled(eventFor("cancelled", route(DSH_OFFICIAL_ROUTE))));
});

it("ignores runs that did not settle or did not use the official route", () => {
  assert.isFalse(officialRunSettled(eventFor("running", route(DSH_OFFICIAL_ROUTE))));
  assert.isFalse(officialRunSettled(eventFor("completed", route(DSH_GATEWAY_ROUTE))));
  assert.isFalse(
    officialRunSettled(eventFor("completed", route(DSH_OFFICIAL_ROUTE), "run.created")),
  );
  assert.isFalse(
    officialRunSettled(eventFor("completed", { instanceId, model: "deepseek-flash" })),
  );
});
