import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Shell workflow revisions need only workflow-bearing subagent.updated events; without this
  // partial index every snapshot scans unrelated thread history to find the latest one.
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_events_v2_workflow_updated_idx
    ON orchestration_events(stream_id, sequence)
    WHERE application_event_version = 2
      AND aggregate_kind = 'thread'
      AND event_type = 'subagent.updated'
      AND CASE WHEN json_valid(payload_json)
        THEN json_type(payload_json, '$.workflow') = 'object'
        ELSE 0 END
  `;
});
