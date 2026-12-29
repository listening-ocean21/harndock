import * as NodeOS from "node:os";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const SYNC_STATE_FILENAME = "beta-sync-state.json";
const THREADS_TABLE = "orchestration_v2_projection_threads";
const PROJECTS_TABLE = "projection_projects";

const THREAD_TABLES: ReadonlyArray<readonly [table: string, pk: ReadonlyArray<string>]> = [
  ["orchestration_v2_projection_runs", ["run_id"]],
  ["orchestration_v2_projection_run_attempts", ["attempt_id"]],
  ["orchestration_v2_projection_provider_sessions", ["provider_session_id"]],
  ["orchestration_v2_projection_provider_threads", ["provider_thread_id"]],
  ["orchestration_v2_projection_provider_turns", ["provider_turn_id"]],
  ["orchestration_v2_projection_provider_session_bindings", ["provider_session_id", "thread_id"]],
  ["orchestration_v2_projection_nodes", ["node_id"]],
  ["orchestration_v2_projection_checkpoint_scopes", ["scope_id"]],
  ["orchestration_v2_projection_checkpoints", ["checkpoint_id"]],
  ["orchestration_v2_projection_turn_items", ["turn_item_id"]],
  ["orchestration_v2_turn_item_positions", ["thread_id", "turn_item_id"]],
  ["orchestration_v2_projection_messages", ["message_id"]],
  ["orchestration_v2_projection_plans", ["plan_id"]],
  ["orchestration_v2_projection_subagents", ["subagent_id"]],
  ["orchestration_v2_projection_context_handoffs", ["context_handoff_id"]],
  ["orchestration_v2_projection_runtime_requests", ["runtime_request_id"]],
  ["orchestration_v2_projection_context_transfers", ["context_transfer_id"]],
];

class BetaStartupSyncError extends Schema.TaggedError<BetaStartupSyncError>()(
  "BetaStartupSyncError",
  {
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return this.cause instanceof Error ? this.cause.message : String(this.cause);
  }
}

export interface BetaStartupSyncOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
}

export interface BetaStartupSyncResult {
  readonly status: "skipped" | "up-to-date" | "synced" | "schema-mismatch" | "failed";
  readonly reason?: string;
  readonly rowsChanged?: number;
  readonly cursorsInvalidated?: number;
  readonly attachmentsCopied?: number;
  readonly durationMs?: number;
}

const SyncStateRecordSchema = Schema.Struct({
  fingerprint: Schema.String,
  syncedAt: Schema.String,
});
const SyncStateRecordJson = Schema.fromJsonString(SyncStateRecordSchema);
const decodeSyncStateRecord = Schema.decodeUnknownEffect(SyncStateRecordJson);
const encodeSyncStateRecord = Schema.encodeEffect(SyncStateRecordJson);

const parseBooleanFlag = (raw: string | undefined): boolean | undefined => {
  if (raw === undefined) return undefined;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "0" || normalized === "false" || normalized === "off" || normalized === "no") {
    return false;
  }
  if (normalized === "1" || normalized === "true" || normalized === "on" || normalized === "yes") {
    return true;
  }
  return undefined;
};

const readTableColumns = (
  db: NodeSqlite.DatabaseSync,
  schema: "main" | "beta",
  table: string,
): ReadonlyArray<string> => {
  const rows = db
    .prepare(`SELECT name FROM pragma_table_info('${table}', '${schema}')`)
    .all() as Array<{
    readonly name: string;
  }>;
  return rows.map((row) => row.name);
};

const sameColumns = (left: ReadonlyArray<string>, right: ReadonlyArray<string>): boolean =>
  left.length > 0 &&
  left.length === right.length &&
  left.every((col, index) => col === right[index]);

const insertMissingSql = (
  table: string,
  cols: ReadonlyArray<string>,
  pk: ReadonlyArray<string>,
): string => {
  const list = cols.map((c) => `"${c}"`).join(", ");
  const betaList = cols.map((c) => `b."${c}"`).join(", ");
  const match = pk.map((c) => `m."${c}" = b."${c}"`).join(" AND ");
  return `INSERT INTO main."${table}" (${list}) SELECT ${betaList} FROM beta."${table}" AS b WHERE NOT EXISTS (SELECT 1 FROM main."${table}" AS m WHERE ${match})`;
};

const updateNewerSql = (
  table: string,
  cols: ReadonlyArray<string>,
  pk: ReadonlyArray<string>,
  newerCol: string,
): string => {
  const sets = cols
    .filter((c) => !pk.includes(c))
    .map((c) => `"${c}" = b."${c}"`)
    .join(", ");
  const match = pk.map((c) => `m."${c}" = b."${c}"`).join(" AND ");
  return `UPDATE main."${table}" AS m SET ${sets} FROM beta."${table}" AS b WHERE ${match} AND b."${newerCol}" > m."${newerCol}"`;
};

const mergeDatabases = (
  sourceDbPath: string,
  targetDbPath: string,
):
  | { readonly status: "skipped"; readonly reason: string }
  | { readonly status: "schema-mismatch"; readonly reason: string }
  | {
      readonly status: "synced";
      readonly rowsChanged: number;
      readonly cursorsInvalidated: number;
    } => {
  const db = new NodeSqlite.DatabaseSync(targetDbPath);
  let attached = false;
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec("PRAGMA synchronous = NORMAL");

    const mainThreadCols = readTableColumns(db, "main", THREADS_TABLE);
    if (mainThreadCols.length === 0) {
      return { status: "skipped", reason: "target-uninitialized" };
    }

    // URI mode=ro guarantees SQLite never writes to the live Beta database or its WAL.
    const sourceUri = `${NodeURL.pathToFileURL(sourceDbPath).href}?mode=ro`;
    db.exec(`ATTACH DATABASE '${sourceUri.replaceAll("'", "''")}' AS beta`);
    attached = true;

    const betaThreadCols = readTableColumns(db, "beta", THREADS_TABLE);
    if (!sameColumns(mainThreadCols, betaThreadCols)) {
      return { status: "schema-mismatch", reason: `${THREADS_TABLE} columns differ` };
    }

    const schemaChecks: Array<{
      readonly table: string;
      readonly pk: ReadonlyArray<string>;
      readonly cols: ReadonlyArray<string>;
    }> = [];
    for (const [table, pk] of THREAD_TABLES) {
      const mainCols = readTableColumns(db, "main", table);
      const betaCols = readTableColumns(db, "beta", table);
      if (!sameColumns(mainCols, betaCols)) {
        return { status: "schema-mismatch", reason: `${table} columns differ` };
      }
      schemaChecks.push({ table, pk, cols: mainCols });
    }

    const mainProjectCols = readTableColumns(db, "main", PROJECTS_TABLE);
    const betaProjectCols = readTableColumns(db, "beta", PROJECTS_TABLE);
    const syncProjects = sameColumns(mainProjectCols, betaProjectCols);

    let rowsChanged = 0;
    let cursorsInvalidated = 0;
    const runStatement = (sql: string): number => Number(db.prepare(sql).run().changes);

    db.exec("BEGIN IMMEDIATE");
    try {
      if (syncProjects) {
        rowsChanged += runStatement(
          insertMissingSql(PROJECTS_TABLE, mainProjectCols, ["project_id"]),
        );
      }
      rowsChanged += runStatement(insertMissingSql(THREADS_TABLE, mainThreadCols, ["thread_id"]));
      rowsChanged += runStatement(
        updateNewerSql(THREADS_TABLE, mainThreadCols, ["thread_id"], "updated_at"),
      );
      for (const { table, pk, cols } of schemaChecks) {
        rowsChanged += runStatement(insertMissingSql(table, cols, pk));
      }
      const scopeCols = readTableColumns(
        db,
        "main",
        "orchestration_v2_projection_checkpoint_scopes",
      );
      rowsChanged += runStatement(
        updateNewerSql(
          "orchestration_v2_projection_checkpoint_scopes",
          scopeCols,
          ["scope_id"],
          "created_at",
        ),
      );
      const checkpointCols = readTableColumns(
        db,
        "main",
        "orchestration_v2_projection_checkpoints",
      );
      rowsChanged += runStatement(
        updateNewerSql(
          "orchestration_v2_projection_checkpoints",
          checkpointCols,
          ["checkpoint_id"],
          "captured_at",
        ),
      );
      if (rowsChanged > 0) {
        // Direct projection writes bypass orchestration_events; clearing run cursors forces a fresh snapshot.
        cursorsInvalidated = runStatement(
          "DELETE FROM orchestration_v2_projection_metadata WHERE projection_name LIKE 'event-log-run:%'",
        );
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }

    if (rowsChanged > 0) {
      db.exec("PRAGMA wal_checkpoint(PASSIVE)");
    }

    return { status: "synced", rowsChanged, cursorsInvalidated };
  } finally {
    if (attached) {
      try {
        db.exec("DETACH DATABASE beta");
      } catch {
        // Ignore detach errors on teardown.
      }
    }
    db.close();
  }
};

const statToken = Effect.fn("BetaStartupSync.statToken")(function* (filePath: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.stat(filePath).pipe(
    Effect.map((info) => {
      const mtimeMs = Option.match(info.mtime, {
        onNone: () => 0,
        onSome: (date) => Math.trunc(date.getTime()),
      });
      return `${mtimeMs}:${String(info.size)}`;
    }),
    Effect.orElseSucceed(() => "missing"),
  );
});

const attachmentsToken = Effect.fn("BetaStartupSync.attachmentsToken")(function* (
  attachmentsDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  return yield* Effect.all([fs.stat(attachmentsDir), fs.readDirectory(attachmentsDir)]).pipe(
    Effect.map(([info, entries]) => {
      const mtimeMs = Option.match(info.mtime, {
        onNone: () => 0,
        onSome: (date) => Math.trunc(date.getTime()),
      });
      return `${mtimeMs}:${entries.length}`;
    }),
    Effect.orElseSucceed(() => "missing"),
  );
});

const readSyncState = Effect.fn("BetaStartupSync.readSyncState")(function* (stateFilePath: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(stateFilePath).pipe(
    Effect.flatMap(decodeSyncStateRecord),
    Effect.orElseSucceed(() => undefined),
  );
});

const syncMissingAttachments = Effect.fn("BetaStartupSync.syncMissingAttachments")(function* (
  sourceStateDir: string,
  targetStateDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sourceAttachmentsDir = path.join(sourceStateDir, "attachments");
  const exists = yield* fs.exists(sourceAttachmentsDir).pipe(Effect.orElseSucceed(() => false));
  if (!exists) return 0;

  const targetAttachmentsDir = path.join(targetStateDir, "attachments");
  yield* fs.makeDirectory(targetAttachmentsDir, { recursive: true });
  const existing = new Set(
    yield* fs.readDirectory(targetAttachmentsDir).pipe(Effect.orElseSucceed(() => [])),
  );
  const sourceEntries = yield* fs
    .readDirectory(sourceAttachmentsDir)
    .pipe(Effect.orElseSucceed(() => []));

  let copied = 0;
  for (const name of sourceEntries) {
    if (existing.has(name)) continue;
    const src = path.join(sourceAttachmentsDir, name);
    const copiedOne = yield* fs.stat(src).pipe(
      Effect.flatMap((info) =>
        info.type === "File"
          ? fs.copyFile(src, path.join(targetAttachmentsDir, name)).pipe(Effect.as(true))
          : Effect.succeed(false),
      ),
      Effect.orElseSucceed(() => false),
    );
    if (copiedOne) copied += 1;
  }
  return copied;
});

const runSyncEffect = Effect.fn("BetaStartupSync.run")(function* (
  targetDbPath: string,
  options: BetaStartupSyncOptions = {},
): Effect.fn.Return<
  BetaStartupSyncResult,
  BetaStartupSyncError,
  FileSystem.FileSystem | Path.Path
> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const env = options.env ?? (yield* HostProcess.Environment);
  const normalizePath = (value: string): string => {
    const resolved = path.resolve(value);
    return platform === "win32" ? resolved.toLowerCase() : resolved;
  };

  const flag = parseBooleanFlag(env.T3CODE_BETA_SYNC);
  if (flag === false) {
    return { status: "skipped", reason: "disabled-by-env" };
  }

  const homeDir = options.homeDir ?? NodeOS.homedir();
  const targetStateDir = path.dirname(targetDbPath);
  const configuredSourceDir = env.T3CODE_BETA_SYNC_SOURCE?.trim();
  const sourceStateDir =
    configuredSourceDir && configuredSourceDir.length > 0
      ? configuredSourceDir
      : path.join(homeDir, ".t3", "userdata");
  const defaultDesktopDevStateDir = path.join(homeDir, ".t3", "desktop-dev", "userdata");

  if (flag !== true) {
    if (env.VITEST !== undefined || env.NODE_ENV === "test") {
      return { status: "skipped", reason: "test-env" };
    }
    if (normalizePath(targetStateDir) !== normalizePath(defaultDesktopDevStateDir)) {
      return { status: "skipped", reason: "non-desktop-dev-target" };
    }
  }

  const sourceDbPath = path.join(sourceStateDir, "statev2.sqlite");
  if (normalizePath(sourceDbPath) === normalizePath(targetDbPath)) {
    return { status: "skipped", reason: "same-database" };
  }

  const [sourceExists, targetExists] = yield* Effect.all([
    fs.exists(sourceDbPath).pipe(Effect.orElseSucceed(() => false)),
    fs.exists(targetDbPath).pipe(Effect.orElseSucceed(() => false)),
  ]);
  if (!sourceExists || !targetExists) {
    return { status: "skipped", reason: "missing-database" };
  }

  const stateFilePath = path.join(targetStateDir, SYNC_STATE_FILENAME);
  const [dbToken, walToken, attToken] = yield* Effect.all([
    statToken(sourceDbPath),
    statToken(`${sourceDbPath}-wal`),
    attachmentsToken(path.join(sourceStateDir, "attachments")),
  ]);
  const fingerprint = `db=${dbToken}|wal=${walToken}|att=${attToken}`;
  const previous = yield* readSyncState(stateFilePath);
  if (previous?.fingerprint === fingerprint) {
    return { status: "up-to-date" };
  }

  const startedAtMs = yield* Clock.currentTimeMillis;
  const mergeResult = yield* Effect.try({
    try: () => mergeDatabases(sourceDbPath, targetDbPath),
    catch: (cause) => new BetaStartupSyncError({ cause }),
  });

  if (mergeResult.status !== "synced") {
    return mergeResult;
  }

  const attachmentsCopied = yield* syncMissingAttachments(sourceStateDir, targetStateDir).pipe(
    Effect.mapError((cause) => new BetaStartupSyncError({ cause })),
  );
  const syncedAt = DateTime.formatIso(yield* DateTime.now);
  const encodedState = yield* encodeSyncStateRecord({ fingerprint, syncedAt }).pipe(
    Effect.mapError((cause) => new BetaStartupSyncError({ cause })),
  );
  yield* fs
    .writeFileString(stateFilePath, `${encodedState}\n`)
    .pipe(Effect.mapError((cause) => new BetaStartupSyncError({ cause })));

  const durationMs = Math.max(0, (yield* Clock.currentTimeMillis) - startedAtMs);
  return {
    status: "synced",
    rowsChanged: mergeResult.rowsChanged,
    cursorsInvalidated: mergeResult.cursorsInvalidated,
    attachmentsCopied,
    durationMs,
  };
});

export const syncBetaIntoDesktopDevIfNeeded = Effect.fn("BetaStartupSync.syncIfNeeded")(function* (
  targetDbPath: string,
  options?: BetaStartupSyncOptions,
): Effect.fn.Return<BetaStartupSyncResult, never, FileSystem.FileSystem | Path.Path> {
  const result = yield* runSyncEffect(targetDbPath, options).pipe(
    Effect.catchTags({
      BetaStartupSyncError: (error) =>
        Effect.logWarning("beta startup sync failed; continuing startup without sync", {
          targetDbPath,
          error: error.message,
        }).pipe(
          Effect.as<BetaStartupSyncResult>({
            status: "failed",
            reason: error.message,
          }),
        ),
    }),
  );

  if (result.status === "synced") {
    yield* Effect.logInfo("beta startup sync completed", {
      rowsChanged: result.rowsChanged,
      cursorsInvalidated: result.cursorsInvalidated,
      attachmentsCopied: result.attachmentsCopied,
      durationMs: result.durationMs,
    });
  } else if (result.status === "schema-mismatch") {
    yield* Effect.logWarning("beta startup sync skipped due to schema mismatch", {
      reason: result.reason,
    });
  }

  return result;
});
