import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** Keep this predicate aligned with ProjectionStore's scheduledTaskOrigin query. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_messages_scheduled_task_idx
    ON orchestration_v2_projection_messages(thread_id)
    WHERE role = 'user' AND json_valid(payload_json)
      AND json_extract(payload_json, '$.scheduledTaskId') IS NOT NULL
  `;
});
