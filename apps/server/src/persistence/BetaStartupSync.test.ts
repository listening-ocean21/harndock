import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { syncBetaIntoDesktopDevIfNeeded } from "./BetaStartupSync.ts";
import { runMigrations } from "./Migrations.ts";

const createMigratedDb = Effect.fn("createMigratedDb")(function* (dbPath: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(path.dirname(dbPath), { recursive: true });
  yield* runMigrations().pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
});

const makeWorkspace = Effect.fn("makeWorkspace")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-beta-sync-" });
  const betaDir = path.join(homeDir, ".t3", "userdata");
  const devDir = path.join(homeDir, ".t3", "desktop-dev", "userdata");
  return {
    homeDir,
    betaDir,
    devDir,
    betaDbPath: path.join(betaDir, "statev2.sqlite"),
    devDbPath: path.join(devDir, "statev2.sqlite"),
  };
});

describe("BetaStartupSync", () => {
  it.effect(
    "incrementally syncs new Beta threads, projects, attachments, invalidates cursors, and skips when unchanged",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { homeDir, betaDir, devDir, betaDbPath, devDbPath } = yield* makeWorkspace();
        yield* createMigratedDb(betaDbPath);
        yield* createMigratedDb(devDbPath);

        const betaDb = new NodeSqlite.DatabaseSync(betaDbPath);
        try {
          betaDb
            .prepare(
              `INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at, default_thread_env_mode, auto_pull, has_custom_title)
               VALUES ('proj-beta', 'Beta Project', '/tmp/beta', '[]', '2026-12-28T00:00:00.000Z', '2026-12-28T00:00:00.000Z', 'local', 0, 0)`,
            )
            .run();
          betaDb
            .prepare(
              `INSERT INTO orchestration_v2_projection_threads (thread_id, project_id, title, default_provider, interaction_mode, runtime_mode, created_at, updated_at, payload_json)
               VALUES ('thread-beta-1', 'proj-beta', 'From Beta', 'codex', 'default', 'full-access', '2026-12-28T00:00:00.000Z', '2026-12-28T01:00:00.000Z', '{}')`,
            )
            .run();
        } finally {
          betaDb.close();
        }
        yield* fs.makeDirectory(path.join(betaDir, "attachments"), { recursive: true });
        yield* fs.writeFileString(path.join(betaDir, "attachments", "img-1.png"), "png-bytes");

        const devDb = new NodeSqlite.DatabaseSync(devDbPath);
        try {
          devDb
            .prepare(
              `INSERT INTO orchestration_v2_projection_threads (thread_id, project_id, title, default_provider, interaction_mode, runtime_mode, created_at, updated_at, payload_json)
               VALUES ('thread-dev-1', 'proj-dev', 'Only Dev', 'codex', 'default', 'full-access', '2026-12-28T00:00:00.000Z', '2026-12-28T00:30:00.000Z', '{}')`,
            )
            .run();
          devDb
            .prepare(
              `INSERT INTO orchestration_v2_projection_metadata (projection_name, schema_version, last_sequence, updated_at)
               VALUES ('event-log-run:old-cursor', 1, 10, '2026-12-28T00:00:00.000Z')`,
            )
            .run();
        } finally {
          devDb.close();
        }

        const first = yield* syncBetaIntoDesktopDevIfNeeded(devDbPath, { homeDir, env: {} });
        expect(first.status).toBe("synced");
        expect(first.rowsChanged).toBeGreaterThanOrEqual(2);
        expect(first.cursorsInvalidated).toBe(1);
        expect(first.attachmentsCopied).toBe(1);

        const checkDb = new NodeSqlite.DatabaseSync(devDbPath);
        const threadIds = (
          checkDb
            .prepare("SELECT thread_id FROM orchestration_v2_projection_threads ORDER BY thread_id")
            .all() as Array<{ thread_id: string }>
        ).map((r) => r.thread_id);
        expect(threadIds).toEqual(["thread-beta-1", "thread-dev-1"]);

        const projectRow = checkDb
          .prepare("SELECT title FROM projection_projects WHERE project_id = 'proj-beta'")
          .get() as { title: string } | undefined;
        expect(projectRow?.title).toBe("Beta Project");

        const remainingCursors = (
          checkDb
            .prepare(
              "SELECT COUNT(*) AS c FROM orchestration_v2_projection_metadata WHERE projection_name LIKE 'event-log-run:%'",
            )
            .get() as { c: number }
        ).c;
        expect(remainingCursors).toBe(0);
        expect(yield* fs.readFileString(path.join(devDir, "attachments", "img-1.png"))).toBe(
          "png-bytes",
        );

        checkDb
          .prepare(
            `INSERT INTO orchestration_v2_projection_metadata (projection_name, schema_version, last_sequence, updated_at)
             VALUES ('event-log-run:fresh-cursor', 1, 11, '2026-12-28T02:00:00.000Z')`,
          )
          .run();
        checkDb.close();

        const second = yield* syncBetaIntoDesktopDevIfNeeded(devDbPath, { homeDir, env: {} });
        expect(second.status).toBe("up-to-date");

        const afterSecondDb = new NodeSqlite.DatabaseSync(devDbPath, { readOnly: true });
        const freshCursors = (
          afterSecondDb
            .prepare(
              "SELECT COUNT(*) AS c FROM orchestration_v2_projection_metadata WHERE projection_name = 'event-log-run:fresh-cursor'",
            )
            .get() as { c: number }
        ).c;
        afterSecondDb.close();
        expect(freshCursors).toBe(1);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "skips when disabled via T3CODE_BETA_SYNC=0 or targeting non-desktop-dev state dir",
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const { homeDir, betaDbPath, devDbPath } = yield* makeWorkspace();
        yield* createMigratedDb(betaDbPath);
        yield* createMigratedDb(devDbPath);

        const disabled = yield* syncBetaIntoDesktopDevIfNeeded(devDbPath, {
          homeDir,
          env: { T3CODE_BETA_SYNC: "0" },
        });
        expect(disabled).toEqual({ status: "skipped", reason: "disabled-by-env" });

        const otherTarget = yield* syncBetaIntoDesktopDevIfNeeded(
          path.join(homeDir, "isolated", "statev2.sqlite"),
          {
            homeDir,
            env: {},
          },
        );
        expect(otherTarget).toEqual({ status: "skipped", reason: "non-desktop-dev-target" });
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
