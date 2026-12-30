import * as NodeOS from "node:os";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const termWait = Duration.millis(1_500);
const killWait = Duration.seconds(1);
const pollInterval = Duration.millis(100);
// oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone dev script has no Effect runtime.
const isWindows = NodeOS.platform() === "win32";

export const devAppPattern = (desktopDir: string) =>
  `(^| )--t3code-dev-root=${desktopDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( |$)`;

const windowsDevAppsQuery = [
  "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
  "Get-CimInstance Win32_Process -Filter \"Name='electron.exe'\" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress",
].join("; ");

export const commandLineHasDevRoot = (commandLine: string, desktopDir: string): boolean => {
  const expected = `--t3code-dev-root=${desktopDir}`;
  for (const match of commandLine.matchAll(/"([^"]*)"|(\S+)/g)) {
    if ((match[1] ?? match[2]) === expected) {
      return true;
    }
  }
  return false;
};

export const parseWindowsDevApps = (desktopDir: string, output: string): ReadonlyArray<number> => {
  const trimmed = output.trim();
  if (trimmed.length === 0) {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }
  const records = Array.isArray(parsed) ? parsed : [parsed];
  return records.flatMap((record) => {
    if (typeof record !== "object" || record === null) {
      return [];
    }
    const { ProcessId, CommandLine } = record as { ProcessId?: unknown; CommandLine?: unknown };
    return typeof ProcessId === "number" &&
      Number.isInteger(ProcessId) &&
      ProcessId > 0 &&
      typeof CommandLine === "string" &&
      commandLineHasDevRoot(CommandLine, desktopDir)
      ? [ProcessId]
      : [];
  });
};

// Every Electron main process for this checkout, including copies no child handle points at,
// such as one left running by an earlier supervisor.
export const findDevApps = Effect.fn("DevAppCleanup.findDevApps")(function* (desktopDir: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  if (isWindows) {
    const lines = yield* spawner
      .lines(
        ChildProcess.make("powershell.exe", [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          windowsDevAppsQuery,
        ]),
      )
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    return parseWindowsDevApps(desktopDir, lines.join("\n")).filter((pid) => pid !== process.pid);
  }
  const lines = yield* spawner
    .lines(ChildProcess.make("pgrep", ["-f", "--", devAppPattern(desktopDir)]))
    .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  return lines
    .map((line) => Number(line.trim()))
    .filter((pid) => Number.isInteger(pid) && pid > 0 && pid !== process.pid);
});

const signalDevApps = Effect.fn("DevAppCleanup.signalDevApps")(function* (
  desktopDir: string,
  signal: "TERM" | "KILL",
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  yield* spawner
    .exitCode(ChildProcess.make("pkill", [`-${signal}`, "-f", "--", devAppPattern(desktopDir)]))
    .pipe(Effect.ignore);
});

const waitForDevAppsGone = (desktopDir: string, timeout: Duration.Duration) =>
  findDevApps(desktopDir).pipe(
    Effect.repeat({ until: (pids) => pids.length === 0, schedule: Schedule.spaced(pollInterval) }),
    Effect.timeoutOrElse({ duration: timeout, orElse: () => findDevApps(desktopDir) }),
  );

// Stop every running copy of this checkout's app: TERM, then KILL whatever is still there.
export const terminateDevApps = Effect.fn("DevAppCleanup.terminateDevApps")(function* (
  desktopDir: string,
) {
  const targets = yield* findDevApps(desktopDir);
  if (targets.length === 0) return;

  let survivors: ReadonlyArray<number>;
  if (isWindows) {
    // taskkill has no graceful stop for process trees, and killing the main process first would
    // orphan its server and renderer children, so the whole tree goes in one /T /F pass.
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    yield* Effect.forEach(
      targets,
      (pid) =>
        spawner
          .exitCode(ChildProcess.make("taskkill", ["/PID", String(pid), "/T", "/F"]))
          .pipe(Effect.ignore),
      { discard: true },
    );
    survivors = yield* waitForDevAppsGone(desktopDir, killWait);
  } else {
    yield* signalDevApps(desktopDir, "TERM");
    survivors = yield* waitForDevAppsGone(desktopDir, termWait);
    if (survivors.length > 0) {
      yield* signalDevApps(desktopDir, "KILL");
      survivors = yield* waitForDevAppsGone(desktopDir, killWait);
    }
  }
  if (survivors.length > 0) {
    yield* Console.error(
      `[dev-electron] could not stop Harndock (Dev) pid ${survivors.join(", ")}; the next launch may lose the single-instance lock`,
    );
  }
});

// dev-electron.mjs is an imperative supervisor; this is its one way into these effects.
export const runDevAppCleanup = <A>(
  effect: Effect.Effect<A, never, ChildProcessSpawner.ChildProcessSpawner>,
) => Effect.runPromise(effect.pipe(Effect.provide(NodeServices.layer)));
