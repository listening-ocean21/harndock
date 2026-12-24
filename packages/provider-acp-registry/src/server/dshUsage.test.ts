import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import type {
  ProviderUsageInstance,
  ProviderUsageScan,
  ProviderUsageScanInput,
  UsageRecord,
} from "@t3tools/provider-core/server/usage";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { describe, expect, it } from "@effect/vitest";
import * as ByteSize from "effect/ByteSize";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- tests synthesize zstd frames in temporary directories.
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- tests synthesize zstd frames in temporary directories.
import * as NodeZlib from "node:zlib";

import { AcpRegistrySettings } from "../settings.ts";
import {
  DSH_API_KEY_ENV,
  DSH_CACHE_FILE_NAME,
  DSH_HOME_ENV,
  isDshAcpRegistrySettings,
  readEnvironmentValue,
  resolveDshHome,
  resolveDshHomeLexical,
} from "./dshIdentity.ts";
import { dshUsageReader } from "./dshUsage.ts";

const decodeSettings = Schema.decodeSync(AcpRegistrySettings);
const BASE_TIME = 1_800_000_000_000;

const scanReader = dshUsageReader.kind === "scan" ? dshUsageReader : null;
if (scanReader === null) throw new Error("DSH usage reader must be a scan reader");

const scanDsh = (
  input: Omit<ProviderUsageScanInput<AcpRegistrySettings>, "settings" | "awaitRefresh"> & {
    readonly awaitRefresh?: boolean;
  },
) =>
  scanReader.scan({
    ...input,
    settings: DEFAULT_SERVER_SETTINGS,
    awaitRefresh: input.awaitRefresh ?? false,
  });

const dshSettings = (overrides: Record<string, unknown> = {}) =>
  decodeSettings({
    source: "local",
    commandPath: "dsh",
    ...overrides,
  });

const dshInstance = (
  id: string,
  home: string,
  settings: AcpRegistrySettings = dshSettings(),
  environment: NodeJS.ProcessEnv = { [DSH_HOME_ENV]: home },
): ProviderUsageInstance<AcpRegistrySettings> => ({
  instanceId: ProviderInstanceId.make(id),
  config: settings,
  environment,
  configured: true,
});

const normalizePathForTest = (value: string) => {
  const normalized = value.replaceAll("\\", "/").replace(/\/+$/u, "");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
};

const samePathForTest = (left: string, right: string) =>
  normalizePathForTest(left) === normalizePathForTest(right);

const wrapFileSystem = (
  base: FileSystem.FileSystem,
  overrides: Partial<FileSystem.FileSystem>,
): FileSystem.FileSystem =>
  new Proxy(base, {
    get(target, property) {
      if (typeof property === "string" && Object.hasOwn(overrides, property)) {
        return (overrides as Record<string, unknown>)[property];
      }
      return Reflect.get(target, property, target);
    },
  });

const platformFailure = (tag: PlatformError.SystemErrorTag, method: string, path: string) =>
  PlatformError.systemError({
    _tag: tag,
    module: "DshUsageTest",
    method,
    pathOrDescriptor: path,
  });

const makeCase = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "dsh-usage-" });
  return {
    fileSystem,
    path,
    root,
    home: path.join(root, "home"),
    stateDir: path.join(root, "state"),
  };
});

const sessionFilePath = (
  path: Path.Path,
  home: string,
  project: string,
  session: string,
  fileName = "session.v1.jsonl",
) => path.join(home, "sessions", project, session, fileName);

const writeSessionFile = (
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  home: string,
  project: string,
  session: string,
  content: string | Uint8Array,
  fileName = "session.v1.jsonl",
) =>
  Effect.gen(function* () {
    const dir = path.join(home, "sessions", project, session);
    yield* fileSystem.makeDirectory(dir, { recursive: true });
    const target = path.join(dir, fileName);
    if (typeof content === "string") yield* fileSystem.writeFileString(target, content);
    else yield* fileSystem.writeFile(target, content);
    return target;
  });

const appendSessionString = (fileSystem: FileSystem.FileSystem, target: string, content: string) =>
  fileSystem.writeFileString(target, content, { flag: "a" });

const appendSessionBytes = (
  fileSystem: FileSystem.FileSystem,
  target: string,
  content: Uint8Array,
) => fileSystem.writeFile(target, content, { flag: "a" });

const concatBytes = (...chunks: ReadonlyArray<Uint8Array>): Uint8Array =>
  new Uint8Array(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))));

const zstdFrame = (text: string, checksum = false): Uint8Array =>
  new Uint8Array(
    NodeZlib.zstdCompressSync(
      Buffer.from(text, "utf8"),
      checksum ? { params: { [NodeZlib.constants.ZSTD_c_checksumFlag]: 1 } } : undefined,
    ),
  );

const corruptDeclaredZstdFrame = (outputBytes: number): Uint8Array => {
  const bytes = new Uint8Array(16);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0xfd2fb528, true);
  bytes[4] = 0xa0;
  view.setUint32(5, outputBytes, true);
  const blockSize = 4;
  const header = (blockSize << 3) | (2 << 1) | 1;
  bytes[9] = header & 0xff;
  bytes[10] = (header >>> 8) & 0xff;
  bytes[11] = (header >>> 16) & 0xff;
  bytes.fill(0xff, 12);
  return bytes;
};

const jsonLine = (value: unknown) => `${JSON.stringify(value)}\n`;

const sessionHeader = (overrides: Record<string, unknown> = {}) => ({
  type: "session",
  id: "session-1",
  createdAt: BASE_TIME,
  ...overrides,
});

const eventLine = (
  seq: number,
  type: string,
  data: Record<string, unknown>,
  time = BASE_TIME + seq,
) => ({ type, seq, time, data });

const tokenUsage = (
  inputTokens: number,
  outputTokens: number,
  overrides: Record<string, unknown> = {},
) => ({
  inputTokens,
  outputTokens,
  ...overrides,
});

const streamUsage = (usage: unknown) => [
  { chunk: { type: "text", text: "ignored stream body" } },
  { chunk: { type: "usage", usage } },
];

const sourceRecords = (source: ProviderUsageScan): readonly UsageRecord[] =>
  source.files?.flatMap((file) => [...file.records]) ?? [];

const sourceMalformed = (source: ProviderUsageScan): readonly number[] =>
  source.files?.flatMap((file) => [...(file.malformedRecords ?? [])]) ?? [];

interface TestCacheFile {
  readonly offset: number;
  readonly size: number;
  readonly mtimeMs: number;
  readonly frameCount: number;
  readonly header: {
    readonly id: string;
    readonly createdAt: number;
    readonly isSeeded: boolean;
  } | null;
  readonly seedPassed: boolean;
  readonly inheritedCut: number | null;
  readonly stableError: string | null;
  readonly retryOpenPair: { readonly turn: number; readonly step: number } | null;
  readonly nextOrdinal: number;
}

interface TestCacheInstance {
  readonly root: string;
  readonly scannedAtMs: number | null;
  readonly lastWindowStartMs: number;
  readonly retainedFromMs: number;
  readonly coverageComplete: boolean;
  readonly sourceLimitReached?: boolean;
  readonly sessionsMissing: boolean;
  readonly sessionsFailed: boolean;
  readonly files: Record<string, TestCacheFile>;
}

interface TestCacheDocument {
  readonly version: number;
  readonly instances: Record<string, TestCacheInstance>;
}

const readCache = (fileSystem: FileSystem.FileSystem, path: Path.Path, stateDir: string) =>
  fileSystem
    .readFileString(path.join(stateDir, DSH_CACHE_FILE_NAME))
    .pipe(Effect.map((raw) => JSON.parse(raw) as TestCacheDocument));

const writeCache = (
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  stateDir: string,
  document: TestCacheDocument,
) =>
  Effect.gen(function* () {
    yield* fileSystem.makeDirectory(stateDir, { recursive: true });
    yield* fileSystem.writeFileString(
      path.join(stateDir, DSH_CACHE_FILE_NAME),
      JSON.stringify(document),
    );
  });

const trackSessionFile = (base: FileSystem.FileSystem, targetPath: string) => {
  const opens: string[] = [];
  const reads: Array<{ readonly position: number; readonly length: number }> = [];
  const fileSystem = wrapFileSystem(base, {
    open: ((filePath: string, options?: Parameters<FileSystem.FileSystem["open"]>[1]) => {
      if (!samePathForTest(filePath, targetPath)) return base.open(filePath, options);
      opens.push(filePath);
      return base.open(filePath, options).pipe(
        Effect.map(
          (file) =>
            new Proxy(file, {
              get(target, property) {
                if (property === "read") {
                  return (
                    buffer: Uint8Array,
                    readOptions?: Parameters<FileSystem.File["read"]>[1],
                  ) => {
                    reads.push({
                      position: Number(readOptions?.position ?? 0),
                      length: buffer.byteLength,
                    });
                    return target.read(buffer, readOptions);
                  };
                }
                return Reflect.get(target, property, target);
              },
            }),
        ),
      );
    }) as FileSystem.FileSystem["open"],
  });
  return { fileSystem, opens, reads };
};

const forPlatform = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provide(NodeServices.layer));
describe("DSH local instance identity", () => {
  it("matches only strict local DSH executables and package path segments", () => {
    for (const commandPath of [
      "dsh",
      "DSH.EXE",
      "/usr/local/bin/dsh",
      "C:\\Tools\\dsh.cmd",
      "C:/Tools/dsh.bat",
      '"C:\\Program Files\\DeepSeek\\dsh.exe"',
    ]) {
      expect(isDshAcpRegistrySettings(dshSettings({ commandPath, commandArgs: [] }))).toBe(true);
    }

    for (const args of [
      ["C:\\repo\\node_modules\\@deepseek-ai\\dsh-desktop-host\\dist\\main.js"],
      ["--loader", "file:///repo/node_modules/@DEEPSEEK-AI/DSH-DESKTOP-HOST/bin.js"],
      ["node", "-e", "require('dsh-desktop-host/entry')"],
      ["-e", "require('@deepseek-ai/dsh-desktop-host/entry')"],
      ["--import", "file:///repo/node_modules/@deepseek-ai/dsh-desktop-host/lib/register.js"],
      [
        "--expose-internals",
        "F:\\SoftWaves\\DSH\\resources\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh-desktop-host\\lib\\cli.js",
        "--profile",
        "acp",
      ],
      ["--yes", "@deepseek-ai/dsh-desktop-host"],
      ["C:\\repo\\packages\\dsh-desktop-host\\index.js"],
    ]) {
      expect(
        isDshAcpRegistrySettings(
          dshSettings({ commandPath: "C:\\Program Files\\nodejs\\node.exe", commandArgs: args }),
        ),
      ).toBe(true);
    }

    for (const [commandPath, commandArgs] of [
      ["/usr/local/bin/dsh-helper", []],
      ["C:\\tools\\dashboard-acp.exe", []],
      ["C:\\tools\\dsh.exe.bak", []],
      ["C:\\tools\\dshd", []],
      ["/usr/local/bin/node", ["/tools/dashboard-acp/agent.js"]],
      ["/usr/local/bin/node", ["/tools/dsh-helper/agent.js"]],
      ["/usr/local/bin/node", ["/tools/@deepseek-ai/other/agent.js"]],
      ["/usr/local/bin/node", ["/tools/dsh-desktop-host-wrapper/agent.js"]],
      ["/usr/local/bin/node", ["--cwd", "/repo/dsh-desktop-host/agent.js"]],
      [
        "/usr/local/bin/node",
        ["--data=/repo/dsh-desktop-host/session.jsonl", "/tools/other-agent.js"],
      ],
      ["/usr/local/bin/node", ["--cwd", "/repo/@deepseek-ai/dsh-desktop-host"]],
      ["/usr/local/bin/node", ["--profile", "dsh-desktop-host", "/tools/other-agent.js"]],
      ["/usr/local/bin/node", ["/tools/other-agent.js", "--note", "dsh-desktop-host"]],
      ["/usr/local/bin/node", ["-e", "const label = 'dsh-desktop-host'; console.log(label)"]],
    ] as const) {
      expect(isDshAcpRegistrySettings(dshSettings({ commandPath, commandArgs }))).toBe(false);
      expect(
        isDshAcpRegistrySettings(
          dshSettings({ source: "registry", agentId: "dsh", commandPath, commandArgs }),
        ),
      ).toBe(false);
    }

    const config = dshSettings({ source: "local", commandPath: "dsh", commandArgs: [] });
    expect(
      scanReader.appliesToInstance?.({
        instanceId: ProviderInstanceId.make("dsh-identity"),
        config: undefined,
        environment: {},
        configured: true,
      }),
    ).toBe(false);
    expect(scanReader.appliesToInstance?.(dshInstance("dsh-identity", "/tmp/dsh", config))).toBe(
      true,
    );
    expect(
      scanReader.appliesToInstance?.(
        dshInstance(
          "other-acp",
          "/tmp/dsh",
          dshSettings({ commandPath: "/usr/local/bin/other-agent", commandArgs: [] }),
        ),
      ),
    ).toBe(false);
  });

  it.effect(
    "reads Windows environment names case-insensitively and resolves lexical DSH homes",
    () =>
      forPlatform(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "dsh-home-" });
          const hostHome = path.join(root, "host-home");
          const envHome = path.join(root, "env-home");
          yield* fileSystem.makeDirectory(envHome, { recursive: true });
          const resolveLexical = (environment: NodeJS.ProcessEnv) =>
            resolveDshHomeLexical(environment).pipe(
              Effect.provideService(HostProcess.HomeDirectory, hostHome),
            );

          expect(yield* resolveLexical({ [DSH_HOME_ENV]: "  ~  " })).toBe(path.resolve(hostHome));
          expect(yield* resolveLexical({ [DSH_HOME_ENV]: "~/custom/dsh" })).toBe(
            path.join(hostHome, "custom", "dsh"),
          );
          expect(yield* resolveLexical({ [DSH_HOME_ENV]: "relative-dsh" })).toBe(
            path.resolve("relative-dsh"),
          );
          const homeVariableName = process.platform === "win32" ? "USERPROFILE" : "HOME";
          expect(
            yield* resolveLexical({
              [DSH_HOME_ENV]: "   ",
              [homeVariableName]: envHome,
            }),
          ).toBe(path.resolve(envHome, ".dsh"));
          expect(
            yield* resolveLexical({
              [homeVariableName]: envHome,
            }),
          ).toBe(path.resolve(envHome, ".dsh"));

          const realHome = path.join(root, "real-home");
          const aliasHome = path.join(root, "alias-home");
          yield* fileSystem.makeDirectory(realHome, { recursive: true });
          yield* Effect.sync(() =>
            NodeFS.symlinkSync(
              realHome,
              aliasHome,
              process.platform === "win32" ? "junction" : "dir",
            ),
          );
          const canonical = yield* resolveDshHome({ [DSH_HOME_ENV]: aliasHome }).pipe(
            Effect.provideService(HostProcess.HomeDirectory, hostHome),
          );
          expect(samePathForTest(canonical, yield* fileSystem.realPath(realHome))).toBe(true);
        }),
      ),
  );
});
describe("DSH usage reader discovery", () => {
  it.effect(
    "canonicalizes DSH_HOME and scans only canonical files at the fixed two-level layout",
    () =>
      forPlatform(
        Effect.gen(function* () {
          const { fileSystem, path, root, home, stateDir } = yield* makeCase;
          yield* fileSystem.makeDirectory(home, { recursive: true });
          const aliasHome = path.join(root, "alias-home");
          yield* Effect.sync(() =>
            NodeFS.symlinkSync(home, aliasHome, process.platform === "win32" ? "junction" : "dir"),
          );

          const validPath = yield* writeSessionFile(
            fileSystem,
            path,
            home,
            "project-a",
            "session-a",
            [
              jsonLine(sessionHeader({ id: "plain-session" })),
              jsonLine(
                eventLine(1, "assistant/attempt", {
                  turn: 0,
                  step: 0,
                  stream: streamUsage(tokenUsage(4, 2)),
                }),
              ),
            ].join(""),
          );

          const ignoredDirectory = path.join(
            home,
            "sessions",
            "project-a",
            "ignored",
            "session.v99.jsonl",
          );
          yield* fileSystem.makeDirectory(ignoredDirectory, { recursive: true });
          const ignoredNames = [
            "session.v0.jsonl",
            "session.v01.jsonl",
            "session.V2.jsonl",
            "session.v3.jsonl.tmp",
            "session.v4.jsonl.corrupt-backup",
            "session.v5.JSONL",
            "session.v6.jsonl.ZSTD",
          ];
          for (const name of ignoredNames) {
            yield* fileSystem.writeFileString(path.join(ignoredDirectory, name), "not a session");
          }
          const deeper = path.join(home, "sessions", "project-a", "ignored", "extra");
          yield* fileSystem.makeDirectory(deeper, { recursive: true });
          yield* fileSystem.writeFileString(
            path.join(deeper, "session.v9.jsonl"),
            jsonLine(sessionHeader()) +
              jsonLine(
                eventLine(1, "assistant/attempt", {
                  turn: 0,
                  step: 0,
                  stream: streamUsage(tokenUsage(9, 9)),
                }),
              ),
          );
          const loose = path.join(home, "sessions", "loose");
          yield* fileSystem.makeDirectory(loose, { recursive: true });
          yield* fileSystem.writeFileString(
            path.join(loose, "session.v1.jsonl"),
            jsonLine(sessionHeader()),
          );

          const [source] = yield* scanDsh({
            instances: [dshInstance("discovery-layout", aliasHome)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir,
          });
          const canonicalHome = yield* fileSystem.realPath(home);
          expect(source?.dir).toBe(canonicalHome);
          expect(source?.status).toBe("ok");
          expect(source?.files?.map((file) => file.path)).toEqual([validPath]);
          expect(sourceRecords(source!)).toHaveLength(1);
          expect(sourceRecords(source!)[0]).toMatchObject({
            sessionId: "plain-session",
            totals: {
              uncachedInputTokens: 4,
              outputTokens: 2,
            },
          });

          const cache = yield* readCache(fileSystem, path, stateDir);
          expect(cache.instances["discovery-layout"]?.root).toBe(canonicalHome);
          expect(Object.keys(cache.instances["discovery-layout"]?.files ?? {})).toEqual([
            validPath,
          ]);
        }),
      ),
  );

  it.effect(
    "ignores project and session junctions plus symlink or non-regular candidate entries",
    () =>
      forPlatform(
        Effect.gen(function* () {
          const { fileSystem, path, root, home, stateDir } = yield* makeCase;
          yield* fileSystem.makeDirectory(home, { recursive: true });
          const goodPath = yield* writeSessionFile(
            fileSystem,
            path,
            home,
            "real-project",
            "real-session",
            [
              jsonLine(sessionHeader({ id: "safe-session" })),
              jsonLine(
                eventLine(1, "assistant/attempt", {
                  turn: 0,
                  step: 0,
                  stream: streamUsage(tokenUsage(3, 1)),
                }),
              ),
            ].join(""),
          );

          const outsideProject = path.join(root, "outside-project");
          yield* writeSessionFile(
            fileSystem,
            path,
            outsideProject,
            "project",
            "session",
            jsonLine(sessionHeader({ id: "outside-project-session" })),
          );
          const projectJunction = path.join(home, "sessions", "linked-project");
          yield* Effect.sync(() =>
            NodeFS.symlinkSync(
              outsideProject,
              projectJunction,
              process.platform === "win32" ? "junction" : "dir",
            ),
          );
          const outsideSession = path.join(root, "outside-session");
          yield* fileSystem.makeDirectory(outsideSession, { recursive: true });
          yield* fileSystem.writeFileString(
            path.join(outsideSession, "session.v1.jsonl"),
            [
              jsonLine(sessionHeader({ id: "outside-session" })),
              jsonLine(
                eventLine(1, "assistant/attempt", {
                  turn: 0,
                  step: 0,
                  stream: streamUsage(tokenUsage(8, 8)),
                }),
              ),
            ].join(""),
          );
          const sessionJunction = path.join(home, "sessions", "real-project", "linked-session");
          yield* Effect.sync(() =>
            NodeFS.symlinkSync(
              outsideSession,
              sessionJunction,
              process.platform === "win32" ? "junction" : "dir",
            ),
          );

          const goodSessionDir = path.join(home, "sessions", "real-project", "real-session");
          const spyFs = wrapFileSystem(fileSystem, {
            readDirectoryEntries: (directory: string) => {
              const base = fileSystem.readDirectoryEntries(directory);
              if (!samePathForTest(directory, goodSessionDir)) return base;
              return base.pipe(
                Effect.map((entries) => [
                  ...entries,
                  { name: "session.v999.jsonl", type: "SymbolicLink" as const },
                  { name: "session.v998.jsonl", type: "FIFO" as const },
                  { name: "session.v997.jsonl", type: "Socket" as const },
                ]),
              );
            },
          });

          const [source] = yield* scanDsh({
            instances: [dshInstance("discovery-links", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir,
          }).pipe(Effect.provideService(FileSystem.FileSystem, spyFs));
          expect(source?.status).toBe("ok");
          expect(source?.files?.map((file) => file.path)).toEqual([goodPath]);
          expect(sourceRecords(source!)).toHaveLength(1);
          expect(sourceRecords(source!)[0]?.sessionId).toBe("safe-session");
        }),
      ),
  );

  it.effect(
    "refuses to open a session file when its parent directory is swapped after discovery",
    () =>
      forPlatform(
        Effect.gen(function* () {
          const { fileSystem, path, root, home, stateDir } = yield* makeCase;
          const project = "swap-project";
          const session = "swap-session";
          const sessionsDir = path.join(home, "sessions");
          const sessionDir = path.join(sessionsDir, project, session);
          const target = yield* writeSessionFile(
            fileSystem,
            path,
            home,
            project,
            session,
            [
              jsonLine(sessionHeader({ id: "real-session" })),
              jsonLine(
                eventLine(1, "assistant/attempt", {
                  turn: 0,
                  step: 0,
                  stream: streamUsage(tokenUsage(1, 1)),
                }),
              ),
            ].join(""),
          );
          const outsideSession = path.join(root, "outside-session");
          yield* fileSystem.makeDirectory(outsideSession, { recursive: true });
          const outsideFile = path.join(outsideSession, "session.v1.jsonl");
          yield* fileSystem.writeFileString(
            outsideFile,
            [
              jsonLine(sessionHeader({ id: "outside-session" })),
              jsonLine(
                eventLine(1, "assistant/attempt", {
                  turn: 0,
                  step: 0,
                  stream: streamUsage(tokenUsage(9, 9)),
                }),
              ),
            ].join(""),
          );

          const opens: string[] = [];
          let sessionsReads = 0;
          let swapped = false;
          const swapFs = wrapFileSystem(fileSystem, {
            readDirectoryEntries: (directory: string) => {
              if (!samePathForTest(directory, sessionsDir)) {
                return fileSystem.readDirectoryEntries(directory);
              }
              sessionsReads += 1;
              if (sessionsReads === 2 && !swapped) {
                swapped = true;
                return Effect.sync(() => {
                  NodeFS.renameSync(sessionDir, `${sessionDir}-original`);
                  NodeFS.symlinkSync(
                    outsideSession,
                    sessionDir,
                    process.platform === "win32" ? "junction" : "dir",
                  );
                }).pipe(Effect.andThen(fileSystem.readDirectoryEntries(directory)));
              }
              return fileSystem.readDirectoryEntries(directory);
            },
            open: ((filePath: string, options?: Parameters<FileSystem.FileSystem["open"]>[1]) => {
              if (samePathForTest(filePath, target) || samePathForTest(filePath, outsideFile)) {
                opens.push(filePath);
              }
              return fileSystem.open(filePath, options);
            }) as FileSystem.FileSystem["open"],
          });

          const [source] = yield* scanDsh({
            instances: [dshInstance("discovery-parent-swap", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir,
          }).pipe(Effect.provideService(FileSystem.FileSystem, swapFs));
          expect(swapped).toBe(true);
          expect(opens).toEqual([]);
          expect(source?.status).toBe("partial");
          expect(source?.files).toEqual([]);
          const cache = yield* readCache(fileSystem, path, stateDir);
          expect(cache.instances["discovery-parent-swap"]?.coverageComplete).toBe(false);
          expect(Object.keys(cache.instances["discovery-parent-swap"]?.files ?? {})).toEqual([]);
        }),
      ),
  );
  it.effect(
    "selects generations by arbitrary-precision value and prefers zstd at the same generation",
    () =>
      forPlatform(
        Effect.gen(function* () {
          const { fileSystem, path, home, stateDir } = yield* makeCase;
          const lowerGeneration = "999999999999999999999999999999999999999999999999";
          const higherGeneration = "1000000000000000000000000000000000000000000000000";
          const lowerPath = yield* writeSessionFile(
            fileSystem,
            path,
            home,
            "project-gen",
            "session-gen",
            [
              jsonLine(sessionHeader({ id: "lower-generation" })),
              jsonLine(
                eventLine(1, "assistant/attempt", {
                  turn: 0,
                  step: 0,
                  stream: streamUsage(tokenUsage(9, 9)),
                }),
              ),
            ].join(""),
            `session.v${lowerGeneration}.jsonl`,
          );
          const higherPath = yield* writeSessionFile(
            fileSystem,
            path,
            home,
            "project-gen",
            "session-gen",
            [
              jsonLine(sessionHeader({ id: "higher-generation" })),
              jsonLine(
                eventLine(1, "assistant/attempt", {
                  turn: 0,
                  step: 0,
                  stream: streamUsage(tokenUsage(1000, 1000)),
                }),
              ),
            ].join(""),
            `session.v${higherGeneration}.jsonl`,
          );

          const plainPath = yield* writeSessionFile(
            fileSystem,
            path,
            home,
            "project-zstd",
            "session-zstd",
            [
              jsonLine(sessionHeader({ id: "plain" })),
              jsonLine(
                eventLine(1, "assistant/attempt", {
                  turn: 0,
                  step: 0,
                  stream: streamUsage(tokenUsage(7, 7)),
                }),
              ),
            ].join(""),
            "session.v7.jsonl",
          );
          const compressedPath = yield* writeSessionFile(
            fileSystem,
            path,
            home,
            "project-zstd",
            "session-zstd",
            zstdFrame(
              [
                jsonLine(sessionHeader({ id: "zstd" })),
                jsonLine(
                  eventLine(1, "assistant/attempt", {
                    turn: 0,
                    step: 0,
                    stream: streamUsage(tokenUsage(77, 77)),
                  }),
                ),
              ].join(""),
            ),
            "session.v7.jsonl.zstd",
          );

          const [source] = yield* scanDsh({
            instances: [dshInstance("discovery-generation", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir,
          });
          expect(source?.status).toBe("ok");
          expect(source?.files?.map((file) => file.path).sort()).toEqual(
            [compressedPath, higherPath].sort(),
          );
          expect(source?.files?.map((file) => file.path)).not.toContain(lowerPath);
          expect(source?.files?.map((file) => file.path)).not.toContain(plainPath);
          const recordsBySession = new Map(
            sourceRecords(source!).map((record) => [record.sessionId, record] as const),
          );
          expect(recordsBySession.get("higher-generation")?.totals.uncachedInputTokens).toBe(1000);
          expect(recordsBySession.get("zstd")?.totals.uncachedInputTokens).toBe(77);
          expect(recordsBySession.has("lower-generation")).toBe(false);
          expect(recordsBySession.has("plain")).toBe(false);
        }),
      ),
  );

  it.effect(
    "keeps the highest generation partial instead of falling back to cached or lower generations",
    () =>
      forPlatform(
        Effect.gen(function* () {
          const { fileSystem, path, home, stateDir } = yield* makeCase;
          const v1Path = yield* writeSessionFile(
            fileSystem,
            path,
            home,
            "project",
            "session",
            [
              jsonLine(sessionHeader({ id: "v1" })),
              jsonLine(
                eventLine(1, "assistant/attempt", {
                  turn: 0,
                  step: 0,
                  stream: streamUsage(tokenUsage(1, 1)),
                }),
              ),
            ].join(""),
            "session.v1.jsonl",
          );
          const first = yield* scanDsh({
            instances: [dshInstance("discovery-highest", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir,
          });
          expect(sourceRecords(first[0]!)[0]?.totals.uncachedInputTokens).toBe(1);

          const v2Path = yield* writeSessionFile(
            fileSystem,
            path,
            home,
            "project",
            "session",
            [
              jsonLine(sessionHeader({ id: "v2" })),
              jsonLine(
                eventLine(1, "assistant/attempt", {
                  turn: 0,
                  step: 0,
                  stream: streamUsage(tokenUsage(2, 2)),
                }),
              ),
            ].join(""),
            "session.v2.jsonl",
          );
          const blockedFs = wrapFileSystem(fileSystem, {
            lstat: (target: string) =>
              samePathForTest(target, v2Path)
                ? Effect.fail(platformFailure("PermissionDenied", "lstat", target))
                : fileSystem.lstat(target),
          });
          const blocked = yield* scanDsh({
            instances: [dshInstance("discovery-highest", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir,
          }).pipe(Effect.provideService(FileSystem.FileSystem, blockedFs));
          expect(blocked[0]?.status).toBe("partial");
          expect(blocked[0]?.files).toEqual([]);
          const blockedCache = yield* readCache(fileSystem, path, stateDir);
          expect(Object.keys(blockedCache.instances["discovery-highest"]?.files ?? {})).toEqual([]);
          expect(blockedCache.instances["discovery-highest"]?.coverageComplete).toBe(false);
          expect(blockedCache.instances["discovery-highest"]?.files[v1Path]).toBeUndefined();

          const recovered = yield* scanDsh({
            instances: [dshInstance("discovery-highest", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir,
          });
          expect(sourceRecords(recovered[0]!)[0]?.totals.uncachedInputTokens).toBe(2);
          expect(recovered[0]?.files?.map((file) => file.path)).toEqual([v2Path]);

          const v3Path = yield* writeSessionFile(
            fileSystem,
            path,
            home,
            "project",
            "session",
            new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0x08, 0x00]),
            "session.v3.jsonl.zstd",
          );
          const corrupt = yield* scanDsh({
            instances: [dshInstance("discovery-highest", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir,
          });
          expect(corrupt[0]?.status).toBe("partial");
          expect(corrupt[0]?.files?.map((file) => file.path)).toEqual([v3Path]);
          expect(sourceRecords(corrupt[0]!)).toEqual([]);
          expect(corrupt[0]?.files?.[0]?.malformedRecords).toEqual([]);
        }),
      ),
  );

  it.effect(
    "reports missing, failed, and partially unreadable session roots without hiding good siblings",
    () =>
      forPlatform(
        Effect.gen(function* () {
          const { fileSystem, path, root, home, stateDir } = yield* makeCase;
          const missingHome = path.join(root, "missing-home");
          const [missing] = yield* scanDsh({
            instances: [dshInstance("status-missing", missingHome)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir: path.join(root, "state-missing"),
          });
          expect(missing).toMatchObject({
            status: "missing",
            files: null,
            message: "DSH sessions directory is missing.",
          });

          const fileSessionsHome = path.join(root, "file-sessions-home");
          yield* fileSystem.makeDirectory(fileSessionsHome, { recursive: true });
          yield* fileSystem.writeFileString(
            path.join(fileSessionsHome, "sessions"),
            "not a directory",
          );
          const [failed] = yield* scanDsh({
            instances: [dshInstance("status-file", fileSessionsHome)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir: path.join(root, "state-file"),
          });
          expect(failed).toMatchObject({
            status: "failed",
            files: null,
            message: "DSH sessions could not be read.",
          });

          const linkedSessionsHome = path.join(root, "linked-sessions-home");
          const outsideSessions = path.join(root, "outside-sessions");
          yield* fileSystem.makeDirectory(linkedSessionsHome, { recursive: true });
          yield* fileSystem.makeDirectory(outsideSessions, { recursive: true });
          yield* Effect.sync(() =>
            NodeFS.symlinkSync(
              outsideSessions,
              path.join(linkedSessionsHome, "sessions"),
              process.platform === "win32" ? "junction" : "dir",
            ),
          );
          const [linked] = yield* scanDsh({
            instances: [dshInstance("status-linked", linkedSessionsHome)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir: path.join(root, "state-linked"),
          });
          expect(linked?.status).toBe("failed");
          expect(linked?.files).toBeNull();

          const mixedState = path.join(root, "state-mixed");
          const goodPath = yield* writeSessionFile(
            fileSystem,
            path,
            home,
            "good-project",
            "session",
            [
              jsonLine(sessionHeader({ id: "good" })),
              jsonLine(
                eventLine(1, "assistant/attempt", {
                  turn: 0,
                  step: 0,
                  stream: streamUsage(tokenUsage(5, 5)),
                }),
              ),
            ].join(""),
          );
          yield* writeSessionFile(
            fileSystem,
            path,
            home,
            "bad-project",
            "session",
            jsonLine(sessionHeader({ id: "bad" })),
          );
          const badProjectPath = path.join(home, "sessions", "bad-project");
          const mixedFs = wrapFileSystem(fileSystem, {
            readDirectoryEntries: (directory: string) =>
              samePathForTest(directory, badProjectPath)
                ? Effect.fail(
                    platformFailure("PermissionDenied", "readDirectoryEntries", directory),
                  )
                : fileSystem.readDirectoryEntries(directory),
          });
          const [mixed] = yield* scanDsh({
            instances: [dshInstance("status-mixed", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir: mixedState,
          }).pipe(Effect.provideService(FileSystem.FileSystem, mixedFs));
          expect(mixed?.status).toBe("partial");
          expect(mixed?.files?.map((file) => file.path)).toEqual([goodPath]);
          expect(sourceRecords(mixed!)).toHaveLength(1);
          const mixedCache = yield* readCache(fileSystem, path, mixedState);
          expect(mixedCache.instances["status-mixed"]?.coverageComplete).toBe(false);
          expect(mixedCache.instances["status-mixed"]?.scannedAtMs).toBeNull();
        }),
      ),
  );
});
describe("DSH usage reader zstd and commit boundaries", () => {
  it.effect(
    "commits multi-frame zstd only at clean line boundaries and resumes deferred lines once",
    () =>
      forPlatform(
        Effect.gen(function* () {
          const { fileSystem, path, home, stateDir } = yield* makeCase;
          const target = sessionFilePath(path, home, "project", "session", "session.v1.jsonl.zstd");
          const firstText =
            jsonLine(sessionHeader({ id: "multiframe" })) +
            jsonLine(
              eventLine(1, "assistant/attempt", {
                turn: 0,
                step: 0,
                stream: streamUsage(tokenUsage(10, 1)),
              }),
            );
          const secondLine = JSON.stringify(
            eventLine(2, "assistant/attempt", {
              turn: 0,
              step: 1,
              stream: streamUsage(tokenUsage(20, 2)),
            }),
          );
          const split = Math.floor(secondLine.length / 2);
          const frame1 = zstdFrame(firstText);
          const frame2 = zstdFrame(secondLine.slice(0, split));
          const frame3 = zstdFrame(`${secondLine.slice(split)}\n`);
          yield* writeSessionFile(
            fileSystem,
            path,
            home,
            "project",
            "session",
            concatBytes(frame1, frame2),
            "session.v1.jsonl.zstd",
          );

          const [initial] = yield* scanDsh({
            instances: [dshInstance("zstd-clean-boundary", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir,
          });
          expect(initial?.status).toBe("ok");
          expect(
            sourceRecords(initial!).map((record) => record.totals.uncachedInputTokens),
          ).toEqual([10]);
          const firstCache = yield* readCache(fileSystem, path, stateDir);
          const firstState = firstCache.instances["zstd-clean-boundary"]?.files[target];
          expect(firstState?.offset).toBe(frame1.byteLength);
          expect(firstState?.size).toBe(frame1.byteLength + frame2.byteLength);
          expect(firstState?.stableError).toBeNull();

          yield* appendSessionBytes(fileSystem, target, frame3);
          const [resumed] = yield* scanDsh({
            instances: [dshInstance("zstd-clean-boundary", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir,
          });
          expect(resumed?.status).toBe("ok");
          expect(
            sourceRecords(resumed!).map((record) => ({
              input: record.totals.uncachedInputTokens,
              key: record.dedupeKey,
            })),
          ).toEqual([
            { input: 10, key: expect.stringMatching(/:0$/u) },
            { input: 20, key: expect.stringMatching(/:1$/u) },
          ]);
          const finalCache = yield* readCache(fileSystem, path, stateDir);
          const finalState = finalCache.instances["zstd-clean-boundary"]?.files[target];
          expect(finalState?.offset).toBe(
            frame1.byteLength + frame2.byteLength + frame3.byteLength,
          );
        }),
      ),
  );

  it.effect("ignores a torn zstd frame tail and reads it on a later append", () =>
    forPlatform(
      Effect.gen(function* () {
        const { fileSystem, path, home, stateDir } = yield* makeCase;
        const target = sessionFilePath(path, home, "project", "session", "session.v1.jsonl.zstd");
        const frame1 = zstdFrame(
          jsonLine(sessionHeader({ id: "torn-tail" })) +
            jsonLine(
              eventLine(1, "assistant/attempt", {
                turn: 0,
                step: 0,
                stream: streamUsage(tokenUsage(1, 1)),
              }),
            ),
        );
        const frame2 = zstdFrame(
          jsonLine(
            eventLine(2, "assistant/attempt", {
              turn: 0,
              step: 1,
              stream: streamUsage(tokenUsage(2, 2)),
            }),
          ),
        );
        yield* writeSessionFile(
          fileSystem,
          path,
          home,
          "project",
          "session",
          concatBytes(frame1, frame2.subarray(0, 5)),
          "session.v1.jsonl.zstd",
        );
        const [torn] = yield* scanDsh({
          instances: [dshInstance("zstd-torn", home)],
          windowStartMs: 0,
          retentionCutoffMs: 0,
          stateDir,
        });
        expect(torn?.status).toBe("ok");
        expect(sourceRecords(torn!).map((record) => record.totals.uncachedInputTokens)).toEqual([
          1,
        ]);
        const tornCache = yield* readCache(fileSystem, path, stateDir);
        expect(tornCache.instances["zstd-torn"]?.files[target]?.offset).toBe(frame1.byteLength);

        yield* appendSessionBytes(fileSystem, target, frame2.subarray(5));
        const [completed] = yield* scanDsh({
          instances: [dshInstance("zstd-torn", home)],
          windowStartMs: 0,
          retentionCutoffMs: 0,
          stateDir,
        });
        expect(completed?.status).toBe("ok");
        expect(
          sourceRecords(completed!).map((record) => record.totals.uncachedInputTokens),
        ).toEqual([1, 2]);
      }),
    ),
  );

  it.effect(
    "commits plaintext CRLF lines only through complete newlines and ignores blank lines",
    () =>
      forPlatform(
        Effect.gen(function* () {
          const { fileSystem, path, home, stateDir } = yield* makeCase;
          const secondLine = JSON.stringify(
            eventLine(2, "assistant/attempt", {
              turn: 0,
              step: 1,
              stream: streamUsage(tokenUsage(22, 3)),
            }),
          );
          const target = yield* writeSessionFile(
            fileSystem,
            path,
            home,
            "project",
            "session",
            `${jsonLine(sessionHeader({ id: "plain-crlf" })).replace("\n", "\r\n")}${JSON.stringify(
              eventLine(1, "assistant/attempt", {
                turn: 0,
                step: 0,
                stream: streamUsage(tokenUsage(11, 2)),
              }),
            )}\r\n\r\n${secondLine}`,
          );
          const [partialLine] = yield* scanDsh({
            instances: [dshInstance("plain-commit", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir,
          });
          expect(partialLine?.status).toBe("ok");
          expect(
            sourceRecords(partialLine!).map((record) => record.totals.uncachedInputTokens),
          ).toEqual([11]);

          yield* appendSessionString(fileSystem, target, "\r\n");
          const [completed] = yield* scanDsh({
            instances: [dshInstance("plain-commit", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir,
          });
          expect(completed?.status).toBe("ok");
          expect(
            sourceRecords(completed!).map((record) => record.totals.uncachedInputTokens),
          ).toEqual([11, 22]);
        }),
      ),
  );

  it.effect(
    "classifies corrupt zstd structures, oversized frames, and bad checksums as partial",
    () =>
      forPlatform(
        Effect.gen(function* () {
          const { fileSystem, path, home, stateDir } = yield* makeCase;
          const magic = [0x28, 0xb5, 0x2f, 0xfd];
          const oversizedBlock = 128 * 1024 + 1;
          const blockHeader = (oversizedBlock << 3) | 1;
          const checksumFrame = zstdFrame(jsonLine(sessionHeader({ id: "checksum" })), true);
          const checksumByte = checksumFrame.byteLength - 1;
          checksumFrame[checksumByte] = (checksumFrame[checksumByte] ?? 0) ^ 0x01;
          const cases: Array<{ readonly session: string; readonly bytes: Uint8Array }> = [
            { session: "bad-magic", bytes: new Uint8Array([0x50, 0x2a, 0x4d, 0x18]) },
            { session: "reserved-bit", bytes: new Uint8Array([...magic, 0x08, 0x00]) },
            { session: "unknown-dictionary", bytes: new Uint8Array([...magic, 0x21, 0x01]) },
            {
              session: "block-type-3",
              bytes: new Uint8Array([...magic, 0x00, 0x00, 0x07, 0x00, 0x00]),
            },
            {
              session: "frame-over-64mib",
              bytes: new Uint8Array([
                ...magic,
                0xe0,
                0x01,
                0x00,
                0x00,
                0x04,
                0x00,
                0x00,
                0x00,
                0x00,
              ]),
            },
            {
              session: "block-over-128kib",
              bytes: new Uint8Array([
                ...magic,
                0x00,
                0x00,
                blockHeader & 0xff,
                (blockHeader >>> 8) & 0xff,
                (blockHeader >>> 16) & 0xff,
              ]),
            },
            { session: "bad-checksum", bytes: checksumFrame },
          ];
          for (const item of cases) {
            yield* writeSessionFile(
              fileSystem,
              path,
              home,
              "project",
              item.session,
              item.bytes,
              "session.v1.jsonl.zstd",
            );
          }

          const [source] = yield* scanDsh({
            instances: [dshInstance("zstd-corrupt-matrix", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir,
          });
          expect(source?.status).toBe("partial");
          expect(source?.files).toHaveLength(cases.length);
          expect(source?.message).toContain(`${cases.length} DSH session file(s)`);
          expect(sourceRecords(source!)).toEqual([]);
          const cache = yield* readCache(fileSystem, path, stateDir);
          const errors = Object.values(cache.instances["zstd-corrupt-matrix"]?.files ?? {})
            .map((file) => file.stableError)
            .sort();
          expect(errors).toEqual([
            "corruptFrame",
            "corruptFrame",
            "corruptFrame",
            "corruptFrame",
            "corruptFrame",
            "corruptFrame",
            "limitExceeded",
          ]);
        }),
      ),
  );

  it.effect("enforces the 16 MiB JSONL line limit", () =>
    forPlatform(
      Effect.gen(function* () {
        const { fileSystem, path, home, stateDir } = yield* makeCase;
        const hugeLine = `{"type":"unknown","seq":1,"time":${BASE_TIME},"data":{"blob":"${"x".repeat(16 * 1024 * 1024)}"}}`;
        const target = yield* writeSessionFile(
          fileSystem,
          path,
          home,
          "project",
          "session",
          `${jsonLine(sessionHeader())}${hugeLine}\n`,
        );
        const [source] = yield* scanDsh({
          instances: [dshInstance("plain-line-limit", home)],
          windowStartMs: 0,
          retentionCutoffMs: 0,
          stateDir,
        });
        expect(source?.status).toBe("partial");
        expect(sourceRecords(source!)).toEqual([]);
        const cache = yield* readCache(fileSystem, path, stateDir);
        expect(cache.instances["plain-line-limit"]?.files[target]?.stableError).toBe(
          "limitExceeded",
        );
      }),
    ),
  );

  it.effect(
    "does not commit state when a file changes while it is being read and recovers next scan",
    () =>
      forPlatform(
        Effect.gen(function* () {
          const { fileSystem, path, home, stateDir } = yield* makeCase;
          const target = yield* writeSessionFile(
            fileSystem,
            path,
            home,
            "project",
            "session",
            [
              jsonLine(sessionHeader({ id: "changing" })),
              jsonLine(
                eventLine(1, "assistant/attempt", {
                  turn: 0,
                  step: 0,
                  stream: streamUsage(tokenUsage(6, 4)),
                }),
              ),
            ].join(""),
          );
          let statCount = 0;
          const changingFs = wrapFileSystem(fileSystem, {
            open: ((filePath: string, options?: Parameters<FileSystem.FileSystem["open"]>[1]) => {
              if (!samePathForTest(filePath, target)) return fileSystem.open(filePath, options);
              return fileSystem.open(filePath, options).pipe(
                Effect.map(
                  (file) =>
                    new Proxy(file, {
                      get(handle, property) {
                        if (property === "stat") {
                          return Effect.suspend(() => {
                            statCount += 1;
                            return statCount === 2
                              ? fileSystem
                                  .writeFileString(target, "\n", { flag: "a" })
                                  .pipe(Effect.andThen(handle.stat))
                              : handle.stat;
                          });
                        }
                        return Reflect.get(handle, property, handle);
                      },
                    }),
                ),
              );
            }) as FileSystem.FileSystem["open"],
          });
          const [unstable] = yield* scanDsh({
            instances: [dshInstance("changed-during-read", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir,
          }).pipe(Effect.provideService(FileSystem.FileSystem, changingFs));
          expect(unstable?.status).toBe("partial");
          expect(unstable?.files).toEqual([]);
          const unstableCache = yield* readCache(fileSystem, path, stateDir);
          expect(unstableCache.instances["changed-during-read"]?.coverageComplete).toBe(false);
          expect(unstableCache.instances["changed-during-read"]?.scannedAtMs).toBeNull();

          const [recovered] = yield* scanDsh({
            instances: [dshInstance("changed-during-read", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir,
          });
          expect(recovered?.status).toBe("ok");
          expect(sourceRecords(recovered!)).toHaveLength(1);
        }),
      ),
  );

  it.effect("limits session file reads to two concurrent files", () =>
    forPlatform(
      Effect.gen(function* () {
        const { fileSystem, path, home, stateDir } = yield* makeCase;
        const targets: string[] = [];
        for (let index = 0; index < 3; index += 1) {
          targets.push(
            yield* writeSessionFile(
              fileSystem,
              path,
              home,
              `concurrency-project-${index}`,
              "session",
              [
                jsonLine(sessionHeader({ id: `file-concurrency-${index}` })),
                jsonLine(
                  eventLine(1, "assistant/attempt", {
                    turn: 0,
                    step: 0,
                    stream: streamUsage(tokenUsage(1, 1)),
                  }),
                ),
              ].join(""),
            ),
          );
        }
        const gate = yield* Deferred.make<void>();
        const twoStarted = yield* Deferred.make<void>();
        let active = 0;
        let maxActive = 0;
        let started = 0;
        let overflowed = false;
        const blockingFs = wrapFileSystem(fileSystem, {
          open: ((filePath: string, options?: Parameters<FileSystem.FileSystem["open"]>[1]) => {
            if (!targets.some((target) => samePathForTest(filePath, target))) {
              return fileSystem.open(filePath, options);
            }
            return Effect.gen(function* () {
              started += 1;
              active += 1;
              maxActive = Math.max(maxActive, active);
              if (active > 2) overflowed = true;
              if (started === 2) yield* Deferred.succeed(twoStarted, undefined);
              yield* Deferred.await(gate);
              return yield* fileSystem.open(filePath, options);
            }).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  active -= 1;
                }),
              ),
            );
          }) as FileSystem.FileSystem["open"],
        });
        const fiber = yield* scanDsh({
          instances: [dshInstance("file-concurrency", home)],
          windowStartMs: 0,
          retentionCutoffMs: 0,
          stateDir,
        })
          .pipe(Effect.provideService(FileSystem.FileSystem, blockingFs))
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(twoStarted);
        yield* TestClock.withLive(Effect.sleep("50 millis"));
        const startedWhileBlocked = started;
        const activeWhileBlocked = active;
        const overflowedWhileBlocked = overflowed;
        yield* Deferred.succeed(gate, undefined);
        const [source] = yield* Fiber.join(fiber);
        expect(startedWhileBlocked).toBe(2);
        expect(activeWhileBlocked).toBe(2);
        expect(overflowedWhileBlocked).toBe(false);
        expect(started).toBe(3);
        expect(maxActive).toBe(2);
        expect(overflowed).toBe(false);
        expect(source?.status).toBe("ok");
        expect(sourceRecords(source!)).toHaveLength(3);
      }),
    ),
  );

  it.effect("limits zstd frame reads to four concurrent frames", () =>
    forPlatform(
      Effect.gen(function* () {
        const { fileSystem, path, home, stateDir } = yield* makeCase;
        const frames = [
          zstdFrame(
            [
              jsonLine(sessionHeader({ id: "frame-concurrency" })),
              jsonLine(
                eventLine(1, "assistant/attempt", {
                  turn: 0,
                  step: 0,
                  stream: streamUsage(tokenUsage(1, 1)),
                }),
              ),
            ].join(""),
          ),
          ...Array.from({ length: 4 }, (_, index) =>
            zstdFrame(
              jsonLine(
                eventLine(index + 2, "assistant/attempt", {
                  turn: 0,
                  step: index + 1,
                  stream: streamUsage(tokenUsage(index + 2, index + 2)),
                }),
              ),
            ),
          ),
        ];
        let nextOffset = 0;
        const frameOffsets = frames.map((frame) => {
          const offset = nextOffset;
          nextOffset += frame.byteLength;
          return offset;
        });
        const target = yield* writeSessionFile(
          fileSystem,
          path,
          home,
          "frame-concurrency",
          "session",
          concatBytes(...frames),
          "session.v1.jsonl.zstd",
        );
        const gate = yield* Deferred.make<void>();
        const fourStarted = yield* Deferred.make<void>();
        let active = 0;
        let maxActive = 0;
        let started = 0;
        let overflowed = false;
        const blockingFs = wrapFileSystem(fileSystem, {
          open: ((filePath: string, options?: Parameters<FileSystem.FileSystem["open"]>[1]) => {
            if (!samePathForTest(filePath, target)) return fileSystem.open(filePath, options);
            return fileSystem.open(filePath, options).pipe(
              Effect.map(
                (handle) =>
                  new Proxy(handle, {
                    get(openFile, property) {
                      if (property !== "read") return Reflect.get(openFile, property, openFile);
                      return (
                        buffer: Uint8Array,
                        readOptions?: Parameters<FileSystem.File["read"]>[1],
                      ) => {
                        const position = Number(readOptions?.position ?? -1);
                        const frameIndex = frameOffsets.findIndex(
                          (offset, index) =>
                            offset === position && frames[index]!.byteLength === buffer.byteLength,
                        );
                        if (frameIndex < 0) return openFile.read(buffer, readOptions);
                        return Effect.gen(function* () {
                          started += 1;
                          active += 1;
                          maxActive = Math.max(maxActive, active);
                          if (active > 4) overflowed = true;
                          if (started === 4) yield* Deferred.succeed(fourStarted, undefined);
                          yield* Deferred.await(gate);
                          return yield* openFile.read(buffer, readOptions);
                        }).pipe(
                          Effect.ensuring(
                            Effect.sync(() => {
                              active -= 1;
                            }),
                          ),
                        );
                      };
                    },
                  }),
              ),
            );
          }) as FileSystem.FileSystem["open"],
        });
        const fiber = yield* scanDsh({
          instances: [dshInstance("frame-concurrency", home)],
          windowStartMs: 0,
          retentionCutoffMs: 0,
          stateDir,
        })
          .pipe(Effect.provideService(FileSystem.FileSystem, blockingFs))
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(fourStarted);
        yield* TestClock.withLive(Effect.sleep("50 millis"));
        const startedWhileBlocked = started;
        const activeWhileBlocked = active;
        const overflowedWhileBlocked = overflowed;
        yield* Deferred.succeed(gate, undefined);
        const [source] = yield* Fiber.join(fiber);
        expect(startedWhileBlocked).toBe(4);
        expect(activeWhileBlocked).toBe(4);
        expect(overflowedWhileBlocked).toBe(false);
        expect(started).toBe(5);
        expect(maxActive).toBe(4);
        expect(overflowed).toBe(false);
        expect(source?.status).toBe("ok");
        expect(sourceRecords(source!)).toHaveLength(5);
      }),
    ),
  );

  it.effect("enforces the global frame budget across concurrent scans", () =>
    forPlatform(
      Effect.gen(function* () {
        const { fileSystem, path, root, home } = yield* makeCase;
        const target = yield* writeSessionFile(
          fileSystem,
          path,
          home,
          "frame-budget",
          "session",
          corruptDeclaredZstdFrame(64 * 1024 * 1024 - 1024),
          "session.v1.jsonl.zstd",
        );
        const gate = yield* Deferred.make<void>();
        const twoStarted = yield* Deferred.make<void>();
        let active = 0;
        let maxActive = 0;
        let started = 0;
        let overflowed = false;
        const blockingFs = wrapFileSystem(fileSystem, {
          open: ((filePath: string, options?: Parameters<FileSystem.FileSystem["open"]>[1]) => {
            if (!samePathForTest(filePath, target)) return fileSystem.open(filePath, options);
            return fileSystem.open(filePath, options).pipe(
              Effect.map((handle) => {
                let metadataReadSeen = false;
                return new Proxy(handle, {
                  get(openFile, property) {
                    if (property !== "read") return Reflect.get(openFile, property, openFile);
                    return (
                      buffer: Uint8Array,
                      readOptions?: Parameters<FileSystem.File["read"]>[1],
                    ) => {
                      if (!metadataReadSeen) {
                        metadataReadSeen = true;
                        return openFile.read(buffer, readOptions);
                      }
                      return Effect.gen(function* () {
                        started += 1;
                        active += 1;
                        maxActive = Math.max(maxActive, active);
                        if (active > 2) overflowed = true;
                        if (started === 2) yield* Deferred.succeed(twoStarted, undefined);
                        yield* Deferred.await(gate);
                        return yield* openFile.read(buffer, readOptions);
                      }).pipe(
                        Effect.ensuring(
                          Effect.sync(() => {
                            active -= 1;
                          }),
                        ),
                      );
                    };
                  },
                });
              }),
            );
          }) as FileSystem.FileSystem["open"],
        });
        const fibers = [];
        for (let index = 0; index < 3; index += 1) {
          fibers.push(
            yield* scanDsh({
              instances: [dshInstance(`frame-budget-${index}`, home)],
              windowStartMs: 0,
              retentionCutoffMs: 0,
              stateDir: path.join(root, `frame-budget-state-${index}`),
            })
              .pipe(Effect.provideService(FileSystem.FileSystem, blockingFs))
              .pipe(Effect.forkChild({ startImmediately: true })),
          );
        }
        yield* Deferred.await(twoStarted);
        yield* TestClock.withLive(Effect.sleep("50 millis"));
        const startedWhileBlocked = started;
        const activeWhileBlocked = active;
        const overflowedWhileBlocked = overflowed;
        yield* Deferred.succeed(gate, undefined);
        const results = [];
        for (const fiber of fibers) results.push(yield* Fiber.join(fiber));
        expect(startedWhileBlocked).toBe(2);
        expect(activeWhileBlocked).toBe(2);
        expect(overflowedWhileBlocked).toBe(false);
        expect(started).toBe(3);
        expect(maxActive).toBe(2);
        expect(overflowed).toBe(false);
        for (const [source] of results) {
          expect(source?.status).toBe("partial");
          expect(source?.message).toContain("could not be read completely");
        }
      }),
    ),
  );

  it.effect("releases the global frame budget when a scan is interrupted", () =>
    forPlatform(
      Effect.gen(function* () {
        const { fileSystem, path, root, home } = yield* makeCase;
        const target = yield* writeSessionFile(
          fileSystem,
          path,
          home,
          "frame-release",
          "session",
          corruptDeclaredZstdFrame(64 * 1024 * 1024),
          "session.v1.jsonl.zstd",
        );
        const started = yield* Deferred.make<void>();
        const blockingFs = wrapFileSystem(fileSystem, {
          open: ((filePath: string, options?: Parameters<FileSystem.FileSystem["open"]>[1]) => {
            if (!samePathForTest(filePath, target)) return fileSystem.open(filePath, options);
            return fileSystem.open(filePath, options).pipe(
              Effect.map((handle) => {
                let metadataReadSeen = false;
                return new Proxy(handle, {
                  get(openFile, property) {
                    if (property !== "read") return Reflect.get(openFile, property, openFile);
                    return (
                      buffer: Uint8Array,
                      readOptions?: Parameters<FileSystem.File["read"]>[1],
                    ) => {
                      if (!metadataReadSeen) {
                        metadataReadSeen = true;
                        return openFile.read(buffer, readOptions);
                      }
                      return Deferred.succeed(started, undefined).pipe(
                        Effect.andThen(Effect.never),
                      );
                    };
                  },
                });
              }),
            );
          }) as FileSystem.FileSystem["open"],
        });
        const interrupted = yield* scanDsh({
          instances: [dshInstance("frame-release", home)],
          windowStartMs: 0,
          retentionCutoffMs: 0,
          stateDir: path.join(root, "frame-release-state-a"),
        })
          .pipe(Effect.provideService(FileSystem.FileSystem, blockingFs))
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(started);
        yield* Fiber.interrupt(interrupted);
        const [released] = yield* TestClock.withLive(
          scanDsh({
            instances: [dshInstance("frame-release", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir: path.join(root, "frame-release-state-b"),
          }).pipe(Effect.timeout("5 seconds")),
        );
        expect(released?.status).toBe("partial");
        expect(released?.message).toContain("could not be read completely");
      }),
    ),
  );
});
describe("DSH usage reader cache and retention", () => {
  it.effect(
    "reuses unchanged files without reading content, filters windows, and serves fromMemory or maxStale",
    () =>
      forPlatform(
        Effect.gen(function* () {
          const { fileSystem, path, home, stateDir } = yield* makeCase;
          const target = yield* writeSessionFile(
            fileSystem,
            path,
            home,
            "project",
            "session",
            [
              jsonLine(sessionHeader({ id: "cache-reuse" })),
              jsonLine(
                eventLine(
                  1,
                  "assistant/attempt",
                  { turn: 0, step: 0, stream: streamUsage(tokenUsage(1, 1)) },
                  BASE_TIME + 1000,
                ),
              ),
              jsonLine(
                eventLine(
                  2,
                  "assistant/attempt",
                  { turn: 0, step: 1, stream: streamUsage(tokenUsage(2, 2)) },
                  BASE_TIME + 2000,
                ),
              ),
            ].join(""),
          );
          const tracked = trackSessionFile(fileSystem, target);
          const runTracked = (input: {
            readonly windowStartMs: number;
            readonly retentionCutoffMs: number;
            readonly fromMemory?: boolean;
            readonly maxStaleMs?: number;
          }) =>
            scanDsh({
              instances: [dshInstance("cache-reuse", home)],
              stateDir,
              ...input,
            }).pipe(Effect.provideService(FileSystem.FileSystem, tracked.fileSystem));

          const [first] = yield* runTracked({
            windowStartMs: BASE_TIME,
            retentionCutoffMs: BASE_TIME,
          });
          expect(sourceRecords(first!)).toHaveLength(2);
          expect(tracked.opens).toHaveLength(1);
          const readsAfterFirst = tracked.reads.length;

          const [narrowWindow] = yield* runTracked({
            windowStartMs: BASE_TIME + 2000,
            retentionCutoffMs: BASE_TIME,
          });
          expect(sourceRecords(narrowWindow!).map((record) => record.timestampMs)).toEqual([
            BASE_TIME + 2000,
          ]);
          expect(tracked.opens).toHaveLength(1);
          expect(tracked.reads).toHaveLength(readsAfterFirst);

          const [memoryHit] = yield* runTracked({
            windowStartMs: BASE_TIME + 2000,
            retentionCutoffMs: BASE_TIME,
            fromMemory: true,
          });
          expect(memoryHit?.refreshing).toBe(true);
          expect(sourceRecords(memoryHit!).map((record) => record.timestampMs)).toEqual([
            BASE_TIME + 2000,
          ]);
          expect(tracked.opens).toHaveLength(1);

          const [memoryTooWide] = yield* runTracked({
            windowStartMs: BASE_TIME,
            retentionCutoffMs: BASE_TIME - 1000,
            fromMemory: true,
          });
          expect(memoryTooWide?.refreshing).toBe(true);
          expect(memoryTooWide?.files).toEqual([]);

          yield* appendSessionString(
            fileSystem,
            target,
            jsonLine(
              eventLine(
                3,
                "assistant/attempt",
                { turn: 0, step: 2, stream: streamUsage(tokenUsage(3, 3)) },
                BASE_TIME + 3000,
              ),
            ),
          );
          const [staleHit] = yield* runTracked({
            windowStartMs: BASE_TIME + 3000,
            retentionCutoffMs: BASE_TIME,
            maxStaleMs: 60_000,
          });
          expect(staleHit?.refreshing).toBeUndefined();
          expect(sourceRecords(staleHit!)).toEqual([]);
          expect(tracked.opens).toHaveLength(1);

          const [fresh] = yield* runTracked({
            windowStartMs: BASE_TIME + 3000,
            retentionCutoffMs: BASE_TIME,
          });
          expect(sourceRecords(fresh!).map((record) => record.timestampMs)).toEqual([
            BASE_TIME + 3000,
          ]);
          expect(tracked.opens).toHaveLength(2);
        }),
      ),
  );

  it.effect(
    "reads only appended bytes for a grown plaintext file and resets on a same-size mtime rewrite",
    () =>
      forPlatform(
        Effect.gen(function* () {
          const { fileSystem, path, home, stateDir } = yield* makeCase;
          const firstText = [
            jsonLine(sessionHeader({ id: "append-only" })),
            jsonLine(
              eventLine(1, "assistant/attempt", {
                turn: 0,
                step: 0,
                stream: streamUsage(tokenUsage(1, 1)),
              }),
            ),
          ].join("");
          const target = yield* writeSessionFile(
            fileSystem,
            path,
            home,
            "project",
            "session",
            firstText,
          );
          const tracked = trackSessionFile(fileSystem, target);
          const [first] = yield* scanDsh({
            instances: [dshInstance("plain-append", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir,
          }).pipe(Effect.provideService(FileSystem.FileSystem, tracked.fileSystem));
          expect(sourceRecords(first!)).toHaveLength(1);
          const firstCache = yield* readCache(fileSystem, path, stateDir);
          const firstOffset = firstCache.instances["plain-append"]!.files[target]!.offset;
          expect(firstOffset).toBeGreaterThan(64);
          tracked.opens.length = 0;
          tracked.reads.length = 0;

          yield* appendSessionString(
            fileSystem,
            target,
            jsonLine(
              eventLine(2, "assistant/attempt", {
                turn: 0,
                step: 1,
                stream: streamUsage(tokenUsage(2, 2)),
              }),
            ),
          );
          const [grown] = yield* scanDsh({
            instances: [dshInstance("plain-append", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir,
          }).pipe(Effect.provideService(FileSystem.FileSystem, tracked.fileSystem));
          expect(sourceRecords(grown!).map((record) => record.totals.uncachedInputTokens)).toEqual([
            1, 2,
          ]);
          expect(tracked.opens).toHaveLength(1);
          expect(tracked.reads.every((read) => read.position >= firstOffset - 64)).toBe(true);
          expect(tracked.reads.some((read) => read.position === firstOffset)).toBe(true);
          expect(tracked.reads.some((read) => read.position === 0)).toBe(false);

          const sameSizeText = firstText.replace('"inputTokens":1', '"inputTokens":9');
          expect(Buffer.byteLength(sameSizeText)).toBe(Buffer.byteLength(firstText));
          yield* fileSystem.writeFileString(target, sameSizeText);
          yield* fileSystem.utimes(
            target,
            new Date(Date.now() + 60_000),
            new Date(Date.now() + 60_000),
          );
          tracked.opens.length = 0;
          tracked.reads.length = 0;
          const [rewritten] = yield* scanDsh({
            instances: [dshInstance("plain-append", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir,
          }).pipe(Effect.provideService(FileSystem.FileSystem, tracked.fileSystem));
          expect(
            sourceRecords(rewritten!).map((record) => record.totals.uncachedInputTokens),
          ).toEqual([9]);
          expect(tracked.reads.some((read) => read.position === 0)).toBe(true);
        }),
      ),
  );
  it.effect(
    "rejects incremental resume when an in-place rewrite changes the committed prefix guard",
    () =>
      forPlatform(
        Effect.gen(function* () {
          const { fileSystem, path, home, stateDir } = yield* makeCase;
          const target = yield* writeSessionFile(
            fileSystem,
            path,
            home,
            "project",
            "session",
            [
              jsonLine(sessionHeader({ id: "guard-original" })),
              jsonLine(
                eventLine(1, "assistant/attempt", {
                  turn: 0,
                  step: 0,
                  stream: streamUsage(tokenUsage(1, 1)),
                }),
              ),
            ].join(""),
          );
          yield* scanDsh({
            instances: [dshInstance("guard-reset", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir,
          });
          const rewritten = [
            jsonLine(sessionHeader({ id: "guard-rewritten" })),
            jsonLine(
              eventLine(1, "assistant/attempt", {
                turn: 0,
                step: 0,
                stream: streamUsage(tokenUsage(9, 9)),
              }),
            ),
            jsonLine(
              eventLine(2, "assistant/attempt", {
                turn: 0,
                step: 1,
                stream: streamUsage(tokenUsage(8, 8)),
              }),
            ),
          ].join("");
          yield* fileSystem.writeFileString(target, rewritten);
          const tracked = trackSessionFile(fileSystem, target);
          const [source] = yield* scanDsh({
            instances: [dshInstance("guard-reset", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir,
          }).pipe(Effect.provideService(FileSystem.FileSystem, tracked.fileSystem));
          expect(sourceRecords(source!).map((record) => record.totals.uncachedInputTokens)).toEqual(
            [9, 8],
          );
          expect(
            sourceRecords(source!).every((record) => record.sessionId === "guard-rewritten"),
          ).toBe(true);
          expect(tracked.reads.some((read) => read.position === 0)).toBe(true);
        }),
      ),
  );

  it.effect("rebuilds from zero after truncation or file identity replacement", () =>
    forPlatform(
      Effect.gen(function* () {
        const { fileSystem, path, root, home, stateDir } = yield* makeCase;
        const target = yield* writeSessionFile(
          fileSystem,
          path,
          home,
          "project",
          "session",
          [
            jsonLine(sessionHeader({ id: "long-file" })),
            jsonLine(
              eventLine(1, "assistant/attempt", {
                turn: 0,
                step: 0,
                stream: streamUsage(tokenUsage(1, 1)),
              }),
            ),
            jsonLine(
              eventLine(2, "assistant/attempt", {
                turn: 0,
                step: 1,
                stream: streamUsage(tokenUsage(2, 2)),
              }),
            ),
          ].join(""),
        );
        yield* scanDsh({
          instances: [dshInstance("truncate-reset", home)],
          windowStartMs: 0,
          retentionCutoffMs: 0,
          stateDir,
        });

        yield* fileSystem.writeFileString(
          target,
          [
            jsonLine(sessionHeader({ id: "truncated" })),
            jsonLine(
              eventLine(1, "assistant/attempt", {
                turn: 0,
                step: 0,
                stream: streamUsage(tokenUsage(7, 7)),
              }),
            ),
          ].join(""),
        );
        const [truncated] = yield* scanDsh({
          instances: [dshInstance("truncate-reset", home)],
          windowStartMs: 0,
          retentionCutoffMs: 0,
          stateDir,
        });
        expect(
          sourceRecords(truncated!).map((record) => record.totals.uncachedInputTokens),
        ).toEqual([7]);

        const replacement = path.join(root, "replacement.jsonl");
        yield* fileSystem.writeFileString(
          replacement,
          [
            jsonLine(sessionHeader({ id: "replaced" })),
            jsonLine(
              eventLine(1, "assistant/attempt", {
                turn: 0,
                step: 0,
                stream: streamUsage(tokenUsage(6, 6)),
              }),
            ),
          ].join(""),
        );
        yield* fileSystem.rename(replacement, target);
        const [replaced] = yield* scanDsh({
          instances: [dshInstance("truncate-reset", home)],
          windowStartMs: 0,
          retentionCutoffMs: 0,
          stateDir,
        });
        expect(sourceRecords(replaced!).map((record) => record.totals.uncachedInputTokens)).toEqual(
          [6],
        );
        expect(sourceRecords(replaced!)[0]?.sessionId).toBe("replaced");
      }),
    ),
  );

  it.effect("tracks the actual retainedFromMs lower bound and rebuilds when retention widens", () =>
    forPlatform(
      Effect.gen(function* () {
        const { fileSystem, path, home, stateDir } = yield* makeCase;
        const target = yield* writeSessionFile(
          fileSystem,
          path,
          home,
          "project",
          "session",
          [
            jsonLine(sessionHeader({ id: "retention" })),
            jsonLine(
              eventLine(
                1,
                "assistant/attempt",
                { turn: 0, step: 0, stream: streamUsage(tokenUsage(1, 1)) },
                BASE_TIME + 1000,
              ),
            ),
            jsonLine(
              eventLine(
                2,
                "assistant/attempt",
                { turn: 0, step: 1, stream: streamUsage(tokenUsage(2, 2)) },
                BASE_TIME + 2000,
              ),
            ),
            jsonLine(
              eventLine(
                3,
                "assistant/attempt",
                { turn: 0, step: 2, stream: streamUsage(tokenUsage(3, 3)) },
                BASE_TIME + 3000,
              ),
            ),
          ].join(""),
        );
        const tracked = trackSessionFile(fileSystem, target);
        const run = (retentionCutoffMs: number) =>
          scanDsh({
            instances: [dshInstance("retention-bound", home)],
            windowStartMs: retentionCutoffMs,
            retentionCutoffMs,
            stateDir,
          }).pipe(Effect.provideService(FileSystem.FileSystem, tracked.fileSystem));

        const [initial] = yield* run(BASE_TIME + 1000);
        expect(sourceRecords(initial!).map((record) => record.timestampMs)).toEqual([
          BASE_TIME + 1000,
          BASE_TIME + 2000,
          BASE_TIME + 3000,
        ]);
        expect(
          (yield* readCache(fileSystem, path, stateDir)).instances["retention-bound"]
            ?.retainedFromMs,
        ).toBe(BASE_TIME + 1000);

        tracked.opens.length = 0;
        const [narrowed] = yield* run(BASE_TIME + 2000);
        expect(sourceRecords(narrowed!).map((record) => record.timestampMs)).toEqual([
          BASE_TIME + 2000,
          BASE_TIME + 3000,
        ]);
        expect(tracked.opens).toHaveLength(0);
        expect(
          (yield* readCache(fileSystem, path, stateDir)).instances["retention-bound"]
            ?.retainedFromMs,
        ).toBe(BASE_TIME + 2000);

        tracked.reads.length = 0;
        const [widened] = yield* run(BASE_TIME + 500);
        expect(sourceRecords(widened!).map((record) => record.timestampMs)).toEqual([
          BASE_TIME + 1000,
          BASE_TIME + 2000,
          BASE_TIME + 3000,
        ]);
        expect(tracked.opens).toHaveLength(1);
        expect(tracked.reads.some((read) => read.position === 0)).toBe(true);
        expect(
          (yield* readCache(fileSystem, path, stateDir)).instances["retention-bound"]
            ?.retainedFromMs,
        ).toBe(BASE_TIME + 500);
      }),
    ),
  );

  it.effect(
    "rejects maxStale reuse after clock rollback and ignores corrupt or oversized cache files",
    () =>
      forPlatform(
        Effect.gen(function* () {
          const { fileSystem, path, home, stateDir } = yield* makeCase;
          const target = yield* writeSessionFile(
            fileSystem,
            path,
            home,
            "project",
            "session",
            [
              jsonLine(sessionHeader({ id: "clock-rollback" })),
              jsonLine(
                eventLine(1, "assistant/attempt", {
                  turn: 0,
                  step: 0,
                  stream: streamUsage(tokenUsage(1, 1)),
                }),
              ),
            ].join(""),
          );
          yield* scanDsh({
            instances: [dshInstance("clock-rollback", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir,
          });
          const persisted = yield* readCache(fileSystem, path, stateDir);
          const future = Date.now() + 60_000;
          const futureDocument: TestCacheDocument = {
            ...persisted,
            instances: {
              ...persisted.instances,
              "clock-rollback": {
                ...persisted.instances["clock-rollback"]!,
                scannedAtMs: future,
              },
            },
          };
          const rolledStateDir = path.join(path.dirname(stateDir), "state-rollback");
          yield* writeCache(fileSystem, path, rolledStateDir, futureDocument);
          yield* appendSessionString(
            fileSystem,
            target,
            jsonLine(
              eventLine(2, "assistant/attempt", {
                turn: 0,
                step: 1,
                stream: streamUsage(tokenUsage(2, 2)),
              }),
            ),
          );
          const tracked = trackSessionFile(fileSystem, target);
          const [rolled] = yield* scanDsh({
            instances: [dshInstance("clock-rollback", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir: rolledStateDir,
            maxStaleMs: 60_000,
          }).pipe(Effect.provideService(FileSystem.FileSystem, tracked.fileSystem));
          expect(tracked.opens).toHaveLength(1);
          expect(sourceRecords(rolled!).map((record) => record.totals.uncachedInputTokens)).toEqual(
            [1, 2],
          );

          const corruptStateDir = path.join(path.dirname(stateDir), "state-corrupt");
          yield* fileSystem.makeDirectory(corruptStateDir, { recursive: true });
          yield* fileSystem.writeFileString(
            path.join(corruptStateDir, DSH_CACHE_FILE_NAME),
            "{broken-json",
          );
          const [corrupt] = yield* scanDsh({
            instances: [dshInstance("corrupt-cache", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir: corruptStateDir,
          });
          expect(corrupt?.status).toBe("ok");
          expect(
            sourceRecords(corrupt!).map((record) => record.totals.uncachedInputTokens),
          ).toEqual([1, 2]);
          expect((yield* readCache(fileSystem, path, corruptStateDir)).version).toBe(1);

          const oversizedStateDir = path.join(path.dirname(stateDir), "state-oversized");
          yield* fileSystem.makeDirectory(oversizedStateDir, { recursive: true });
          yield* fileSystem.writeFile(
            path.join(oversizedStateDir, DSH_CACHE_FILE_NAME),
            new Uint8Array(32 * 1024 * 1024 + 1),
          );
          const [oversized] = yield* scanDsh({
            instances: [dshInstance("oversized-cache", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir: oversizedStateDir,
          });
          expect(oversized?.status).toBe("ok");
          expect(sourceRecords(oversized!)).toHaveLength(2);
          expect((yield* readCache(fileSystem, path, oversizedStateDir)).version).toBe(1);
        }),
      ),
  );
  it.effect(
    "evicts oldest cached files above the 32 MiB budget and marks that instance incomplete",
    () =>
      forPlatform(
        Effect.gen(function* () {
          const { fileSystem, path, home, stateDir } = yield* makeCase;
          const pressureHome = path.join(path.dirname(home), "pressure-home");
          const events = [jsonLine(sessionHeader({ id: "cache-pressure" }))];
          for (let step = 0; step < 600; step += 1) {
            events.push(
              jsonLine(
                eventLine(step + 1, "assistant/message", {
                  turn: 0,
                  step,
                  usage: tokenUsage(1, 1),
                }),
              ),
            );
          }
          yield* writeSessionFile(
            fileSystem,
            path,
            pressureHome,
            "pressure-project",
            "pressure-session",
            events.join(""),
          );

          const maxCacheBytes = 32 * 1024 * 1024;
          const syntheticFile = (filePath: string) => ({
            path: filePath,
            projectDirName: "synthetic-project",
            sessionDirName: "synthetic-session",
            lastUsedAtMs: 0,
            generation: "1",
            compressed: false,
            dev: "1",
            ino: "1",
            birthtimeMs: 1,
            size: 1,
            mtimeMs: 1,
            offset: 0,
            frameCount: 0,
            guard: "",
            header: null,
            lastSeenSeq: null,
            lastKnownTimeMs: null,
            seedPassed: false,
            inheritedCut: null,
            retryOpenPair: null,
            route: { provider: null, model: null },
            nextOrdinal: 0,
            finalized: [],
            pending: null,
            malformedRecords: [],
            stableError: null,
          });
          const syntheticCount = 30;
          const seedDocument = (pathLength: number) =>
            JSON.stringify({
              version: 1,
              instances: {
                "synthetic-pressure": {
                  root: path.join(path.dirname(home), "synthetic-root"),
                  scannedAtMs: 0,
                  lastWindowStartMs: 0,
                  retainedFromMs: 0,
                  coverageComplete: true,
                  sessionsMissing: false,
                  sessionsFailed: false,
                  files: Object.fromEntries(
                    Array.from({ length: syntheticCount }, (_, index) => {
                      const filePath = `synthetic-${index}-${"a".repeat(pathLength)}`;
                      return [filePath, syntheticFile(filePath)] as const;
                    }),
                  ),
                },
              },
            });
          const baseSeedBytes = Buffer.byteLength(seedDocument(1));
          const targetSeedBytes = maxCacheBytes - 80_000;
          const pathLength =
            1 + Math.floor((targetSeedBytes - baseSeedBytes) / (syntheticCount * 2));
          const seedJson = seedDocument(pathLength);
          const seedBytes = Buffer.byteLength(seedJson);
          expect(seedBytes).toBeLessThanOrEqual(maxCacheBytes);
          expect(seedBytes).toBeGreaterThan(maxCacheBytes - 100_000);

          const pressureStateDir = path.join(path.dirname(stateDir), "state-cache-pressure");
          yield* fileSystem.makeDirectory(pressureStateDir, { recursive: true });
          const cachePath = path.join(pressureStateDir, DSH_CACHE_FILE_NAME);
          yield* fileSystem.writeFileString(cachePath, seedJson);
          yield* TestClock.adjust("1 second");

          const [source] = yield* scanDsh({
            instances: [dshInstance("pressure-scan", pressureHome)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir: pressureStateDir,
          });
          expect(source?.status).toBe("ok");
          expect(sourceRecords(source!)).toHaveLength(600);

          const persistedJson = yield* fileSystem.readFileString(cachePath);
          expect(Buffer.byteLength(persistedJson)).toBeLessThanOrEqual(maxCacheBytes);
          const persisted = JSON.parse(persistedJson) as {
            readonly instances: Record<
              string,
              {
                readonly coverageComplete: boolean;
                readonly files: Record<string, unknown>;
              }
            >;
          };
          expect(persisted.instances["synthetic-pressure"]?.coverageComplete).toBe(false);
          const retained = Object.keys(persisted.instances["synthetic-pressure"]?.files ?? {});
          expect(retained.length).toBeGreaterThan(0);
          expect(retained.length).toBeLessThan(syntheticCount);
          expect(Object.keys(persisted.instances["pressure-scan"]?.files ?? {})).toHaveLength(1);

          const [rescanned] = yield* scanDsh({
            instances: [dshInstance("pressure-scan", pressureHome)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir: pressureStateDir,
          });
          expect(rescanned?.status).toBe("ok");
          expect(sourceRecords(rescanned!)).toHaveLength(600);
        }),
      ),
  );

  it.effect(
    "keeps scan results when atomic cache persistence fails and removes temporary files",
    () =>
      forPlatform(
        Effect.gen(function* () {
          const { fileSystem, path, home, stateDir } = yield* makeCase;
          const target = yield* writeSessionFile(
            fileSystem,
            path,
            home,
            "project",
            "session",
            [
              jsonLine(sessionHeader({ id: "cache-write" })),
              jsonLine(
                eventLine(1, "assistant/attempt", {
                  turn: 0,
                  step: 0,
                  stream: streamUsage(tokenUsage(1, 1)),
                }),
              ),
            ].join(""),
          );
          yield* scanDsh({
            instances: [dshInstance("cache-write-fail", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir,
          });
          const cachePath = path.join(stateDir, DSH_CACHE_FILE_NAME);
          const originalCache = yield* fileSystem.readFileString(cachePath);
          yield* appendSessionString(
            fileSystem,
            target,
            jsonLine(
              eventLine(2, "assistant/attempt", {
                turn: 0,
                step: 1,
                stream: streamUsage(tokenUsage(2, 2)),
              }),
            ),
          );
          const failingFs = wrapFileSystem(fileSystem, {
            rename: (oldPath: string, newPath: string) =>
              samePathForTest(newPath, cachePath)
                ? Effect.fail(platformFailure("PermissionDenied", "rename", newPath))
                : fileSystem.rename(oldPath, newPath),
          });
          const [source] = yield* scanDsh({
            instances: [dshInstance("cache-write-fail", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir,
          }).pipe(Effect.provideService(FileSystem.FileSystem, failingFs));
          expect(source?.status).toBe("ok");
          expect(source?.message).toContain("DSH usage cache could not be written");
          expect(sourceRecords(source!).map((record) => record.totals.uncachedInputTokens)).toEqual(
            [1, 2],
          );
          expect(yield* fileSystem.readFileString(cachePath)).toBe(originalCache);
          const entries = yield* fileSystem.readDirectory(stateDir);
          expect(entries).toEqual([DSH_CACHE_FILE_NAME]);
        }),
      ),
  );

  it.effect(
    "releases the per-stateDir scan lock and resources when an active scan is interrupted",
    () =>
      forPlatform(
        Effect.gen(function* () {
          const { fileSystem, path, home, stateDir } = yield* makeCase;
          const target = yield* writeSessionFile(
            fileSystem,
            path,
            home,
            "project",
            "session",
            [
              jsonLine(sessionHeader({ id: "cancelled" })),
              jsonLine(
                eventLine(1, "assistant/attempt", {
                  turn: 0,
                  step: 0,
                  stream: streamUsage(tokenUsage(4, 5)),
                }),
              ),
            ].join(""),
          );
          const started = yield* Deferred.make<void>();
          const blockingFs = wrapFileSystem(fileSystem, {
            open: ((filePath: string, options?: Parameters<FileSystem.FileSystem["open"]>[1]) =>
              samePathForTest(filePath, target)
                ? Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never))
                : fileSystem.open(filePath, options)) as FileSystem.FileSystem["open"],
          });
          const fiber = yield* scanDsh({
            instances: [dshInstance("cancelled-scan", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir,
          })
            .pipe(Effect.provideService(FileSystem.FileSystem, blockingFs))
            .pipe(Effect.forkChild({ startImmediately: true }));
          yield* Deferred.await(started);
          yield* Fiber.interrupt(fiber);
          const [afterCancel] = yield* scanDsh({
            instances: [dshInstance("cancelled-scan", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir,
          });
          expect(afterCancel?.status).toBe("ok");
          expect(
            sourceRecords(afterCancel!).map((record) => record.totals.uncachedInputTokens),
          ).toEqual([4]);
        }),
      ),
  );

  it.effect("removes stale cache temp files while keeping recent ones", () =>
    forPlatform(
      Effect.gen(function* () {
        const { fileSystem, path, home, stateDir } = yield* makeCase;
        yield* writeSessionFile(
          fileSystem,
          path,
          home,
          "temp-project",
          "temp-session",
          [
            jsonLine(sessionHeader({ id: "temp-cleanup" })),
            jsonLine(
              eventLine(1, "assistant/attempt", {
                turn: 0,
                step: 0,
                stream: streamUsage(tokenUsage(2, 2)),
              }),
            ),
          ].join(""),
        );
        yield* fileSystem.makeDirectory(stateDir, { recursive: true });
        const stale = path.join(
          stateDir,
          `.${DSH_CACHE_FILE_NAME}.11111111-1111-4111-8111-111111111111.tmp`,
        );
        const fresh = path.join(
          stateDir,
          `.${DSH_CACHE_FILE_NAME}.22222222-2222-4222-8222-222222222222.tmp`,
        );
        yield* fileSystem.writeFileString(stale, "stale");
        yield* fileSystem.writeFileString(fresh, "fresh");
        const oldTime = new Date(Date.now() - 2 * 60 * 60 * 1000);
        yield* Effect.sync(() => NodeFS.utimesSync(stale, oldTime, oldTime));
        yield* TestClock.setTime(oldTime.getTime() + 2 * 60 * 60 * 1000);

        const [source] = yield* scanDsh({
          instances: [dshInstance("stale-cache-temp", home)],
          windowStartMs: 0,
          retentionCutoffMs: 0,
          stateDir,
        });
        expect(source?.status).toBe("ok");
        expect(yield* fileSystem.exists(stale)).toBe(false);
        expect(yield* fileSystem.exists(fresh)).toBe(true);
      }),
    ),
  );

  it.effect("does not clean or read cache through a symlinked state directory", () =>
    forPlatform(
      Effect.gen(function* () {
        const { fileSystem, path, root, home, stateDir } = yield* makeCase;
        yield* writeSessionFile(
          fileSystem,
          path,
          home,
          "temp-project",
          "temp-session",
          [
            jsonLine(sessionHeader({ id: "state-link" })),
            jsonLine(
              eventLine(1, "assistant/attempt", {
                turn: 0,
                step: 0,
                stream: streamUsage(tokenUsage(2, 2)),
              }),
            ),
          ].join(""),
        );
        const legitimateStateDir = path.join(root, "legitimate-state");
        const [seeded] = yield* scanDsh({
          instances: [dshInstance("symlink-state", home)],
          windowStartMs: 0,
          retentionCutoffMs: 0,
          stateDir: legitimateStateDir,
        });
        expect(sourceRecords(seeded!)).toHaveLength(1);
        const legitimate = yield* readCache(fileSystem, path, legitimateStateDir);
        const poisoned = JSON.parse(JSON.stringify(legitimate)) as {
          version: number;
          instances: Record<string, { files: Record<string, Record<string, unknown>> }>;
        };
        const poisonedFile = Object.values(poisoned.instances["symlink-state"]!.files)[0]!;
        const poisonedPending = poisonedFile.pending as {
          totals: { uncachedInputTokens: number };
        } | null;
        expect(poisonedPending).not.toBeNull();
        poisonedPending!.totals.uncachedInputTokens = 999;

        const outsideStateDir = path.join(root, "outside-state");
        yield* writeCache(
          fileSystem,
          path,
          outsideStateDir,
          poisoned as unknown as TestCacheDocument,
        );
        const outsideStale = path.join(
          outsideStateDir,
          `.${DSH_CACHE_FILE_NAME}.33333333-3333-4333-8333-333333333333.tmp`,
        );
        yield* fileSystem.writeFileString(outsideStale, "outside");
        const oldTime = new Date(Date.now() - 2 * 60 * 60 * 1000);
        yield* Effect.sync(() => NodeFS.utimesSync(outsideStale, oldTime, oldTime));
        yield* TestClock.setTime(oldTime.getTime() + 2 * 60 * 60 * 1000);
        yield* Effect.sync(() =>
          NodeFS.symlinkSync(
            outsideStateDir,
            stateDir,
            process.platform === "win32" ? "junction" : "dir",
          ),
        );

        const [source] = yield* scanDsh({
          instances: [dshInstance("symlink-state", home)],
          windowStartMs: 0,
          retentionCutoffMs: 0,
          maxStaleMs: 60_000,
          stateDir,
        });
        expect(source?.status).toBe("ok");
        expect(source?.message).toContain("DSH usage cache could not be written");
        expect(sourceRecords(source!).map((record) => record.totals.uncachedInputTokens)).toEqual([
          2,
        ]);
        expect(yield* fileSystem.exists(outsideStale)).toBe(true);
        const untouchedOutside = yield* readCache(fileSystem, path, outsideStateDir);
        const untouchedFile = Object.values(
          untouchedOutside.instances["symlink-state"]!.files,
        )[0] as unknown as Record<string, unknown>;
        expect(
          (untouchedFile.pending as { readonly totals: { readonly uncachedInputTokens: number } })
            .totals.uncachedInputTokens,
        ).toBe(999);
      }),
    ),
  );
});
describe("DSH usage event projection", () => {
  it.effect("applies the exact assistant usage priority and records malformed usage samples", () =>
    forPlatform(
      Effect.gen(function* () {
        const { fileSystem, path, home, stateDir } = yield* makeCase;
        const file = [
          jsonLine(sessionHeader({ id: "event-contract" })),
          jsonLine(
            eventLine(1, "assistant/message", {
              turn: 0,
              step: 0,
              usage: tokenUsage(10, 4, {
                cacheReadTokens: 2,
                cacheWriteTokens: 1,
                reasoningTokens: 7,
                totalTokens: 999,
              }),
            }),
          ),
          jsonLine(
            eventLine(2, "assistant/message", {
              turn: 0,
              step: 1,
              stream: [
                { chunk: { type: "text", text: "ignored" } },
                { chunk: { type: "usage", usage: tokenUsage(1, 2) } },
                {
                  chunk: {
                    type: "usage",
                    usage: tokenUsage(3, 4, { reasoningTokens: 5 }),
                  },
                },
              ],
            }),
          ),
          jsonLine(
            eventLine(3, "assistant/message", {
              turn: 0,
              step: 2,
              usage: null,
              stream: streamUsage(tokenUsage(99, 99)),
            }),
          ),
          jsonLine(
            eventLine(4, "assistant/message", {
              turn: 0,
              step: 3,
              usage: tokenUsage(-1, 1),
              stream: streamUsage(tokenUsage(88, 88)),
            }),
          ),
          jsonLine(
            eventLine(5, "assistant/message", {
              turn: 0,
              step: 4,
              usage: tokenUsage(7, 7),
              stream: {},
            }),
          ),
          jsonLine(
            eventLine(6, "assistant/attempt", {
              turn: 0,
              step: 5,
              stream: [{ chunk: { type: "usage", usage: { inputTokens: 1 } } }],
            }),
          ),
          jsonLine(
            eventLine(7, "assistant/attempt", {
              turn: 0,
              step: 6,
              stream: [],
            }),
          ),
          jsonLine(
            eventLine(8, "assistant/attempt", {
              turn: 0,
              step: 7,
              stream: streamUsage(tokenUsage(0, 0)),
            }),
          ),
        ].join("");
        yield* writeSessionFile(fileSystem, path, home, "project", "session", file);
        const [source] = yield* scanDsh({
          instances: [dshInstance("event-priority", home)],
          windowStartMs: 0,
          retentionCutoffMs: 0,
          stateDir,
        });
        expect(source?.status).toBe("ok");
        expect(source?.message).toContain("4 malformed DSH usage record(s)");
        const records = sourceRecords(source!);
        expect(records).toHaveLength(3);
        expect(records[0]).toMatchObject({
          sessionId: "event-contract",
          timestampMs: BASE_TIME + 1,
          model: "unknown",
          reportedCostUsd: null,
          speed: "standard",
          totals: {
            uncachedInputTokens: 10,
            cachedInputTokens: 2,
            cacheCreationTokens: 1,
            outputTokens: 4,
            reasoningTokens: 4,
          },
        });
        expect(records[0]?.rateModel).toBeUndefined();
        expect(records[1]?.totals).toEqual({
          uncachedInputTokens: 3,
          cachedInputTokens: 0,
          cacheCreationTokens: 0,
          outputTokens: 4,
          reasoningTokens: 4,
        });
        expect(records[2]?.totals).toEqual({
          uncachedInputTokens: 0,
          cachedInputTokens: 0,
          cacheCreationTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
        });
        expect(records.map((record) => record.dedupeKey?.match(/:(\d+)$/u)?.[1])).toEqual([
          "0",
          "1",
          "2",
        ]);
        expect(sourceMalformed(source!)).toEqual([
          BASE_TIME + 3,
          BASE_TIME + 4,
          BASE_TIME + 5,
          BASE_TIME + 6,
        ]);
      }),
    ),
  );

  it.effect(
    "updates sticky routes atomically and ignores invalid message sources without losing usage",
    () =>
      forPlatform(
        Effect.gen(function* () {
          const { fileSystem, path, home, stateDir } = yield* makeCase;
          const file = [
            jsonLine(sessionHeader({ id: "routing" })),
            jsonLine(eventLine(1, "model/selection", { provider: "deepseek", model: "reasoner" })),
            jsonLine(
              eventLine(2, "assistant/attempt", {
                turn: 0,
                step: 0,
                stream: streamUsage(tokenUsage(1, 2)),
              }),
            ),
            jsonLine(
              eventLine(3, "model/selection", {
                provider: "bad\u0007provider",
                model: "ignored",
              }),
            ),
            jsonLine(
              eventLine(4, "assistant/message", {
                turn: 0,
                step: 1,
                usage: tokenUsage(2, 3),
                message: { source: { kind: "tool", provider: "x", model: "y" } },
              }),
            ),
            jsonLine(
              eventLine(5, "request/context", {
                provider: "gateway",
                model: "v3",
                contextWindow: 12345,
              }),
            ),
            jsonLine(
              eventLine(6, "assistant/attempt", {
                turn: 0,
                step: 2,
                stream: streamUsage(tokenUsage(4, 5)),
              }),
            ),
            jsonLine(
              eventLine(7, "request/header", {
                header: {
                  config: { provider: "official", model: "r1" },
                  tools: [{ name: "secret-tool" }],
                },
                extra: "ignored",
              }),
            ),
            jsonLine(
              eventLine(8, "assistant/message", {
                turn: 0,
                step: 3,
                usage: tokenUsage(6, 7),
                message: {
                  source: { kind: "model", provider: "bad\u0007provider", model: "x" },
                },
              }),
            ),
            jsonLine(
              eventLine(9, "assistant/message", {
                turn: 0,
                step: 4,
                usage: tokenUsage(8, 9),
                message: {
                  source: { kind: "model", provider: "deepseek", model: "chat" },
                },
              }),
            ),
            jsonLine(eventLine(10, "model/selection", { provider: "deepseek" })),
          ].join("");
          yield* writeSessionFile(fileSystem, path, home, "project", "session", file);
          const [source] = yield* scanDsh({
            instances: [dshInstance("event-routing", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir,
          });
          expect(source?.status).toBe("ok");
          const records = sourceRecords(source!);
          expect(records.map((record) => record.model)).toEqual([
            "deepseek/reasoner",
            "deepseek/reasoner",
            "gateway/v3",
            "official/r1",
            "deepseek/chat",
          ]);
          expect(records.map((record) => record.rateModel)).toEqual([
            "reasoner",
            "reasoner",
            "v3",
            "r1",
            "chat",
          ]);
          expect(sourceMalformed(source!)).toEqual([BASE_TIME + 3, BASE_TIME + 10]);
        }),
      ),
  );
  it.effect(
    "saturates and truncates TokenUsage fields while rejecting negative or non-numeric values",
    () =>
      forPlatform(
        Effect.gen(function* () {
          const { fileSystem, path, home, stateDir } = yield* makeCase;
          const safeMax = Number.MAX_SAFE_INTEGER;
          const file = [
            jsonLine(sessionHeader({ id: "tokens" })),
            jsonLine(eventLine(1, "model/selection", { provider: "deepseek", model: "chat" })),
            jsonLine(
              eventLine(2, "assistant/attempt", {
                turn: 0,
                step: 0,
                stream: streamUsage({
                  inputTokens: 1e300,
                  outputTokens: safeMax + 2,
                  cacheReadTokens: 12.9,
                  cacheWriteTokens: 1e300,
                  reasoningTokens: 1e300,
                  totalTokens: "ignored",
                }),
              }),
            ),
            jsonLine(
              eventLine(3, "assistant/attempt", {
                turn: 0,
                step: 1,
                stream: streamUsage({
                  inputTokens: 12.9,
                  outputTokens: 3.8,
                  cacheWriteTokens: 1.9,
                  reasoningTokens: 5.5,
                }),
              }),
            ),
            jsonLine(
              eventLine(4, "assistant/message", {
                turn: 0,
                step: 2,
                usage: tokenUsage(-1, 1),
              }),
            ),
            jsonLine(
              eventLine(5, "assistant/attempt", {
                turn: 0,
                step: 3,
                stream: streamUsage({ inputTokens: 1, outputTokens: "2" }),
              }),
            ),
            jsonLine(
              eventLine(6, "assistant/attempt", {
                turn: 0,
                step: 4,
                stream: streamUsage(tokenUsage(1, 2, { cacheReadTokens: -1 })),
              }),
            ),
          ].join("");
          yield* writeSessionFile(fileSystem, path, home, "project", "session", file);
          const [source] = yield* scanDsh({
            instances: [dshInstance("event-token-limits", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir,
          });
          const records = sourceRecords(source!);
          expect(records).toHaveLength(2);
          expect(records[0]?.totals).toEqual({
            uncachedInputTokens: safeMax,
            cachedInputTokens: 12,
            cacheCreationTokens: safeMax,
            outputTokens: safeMax,
            reasoningTokens: safeMax,
          });
          expect(records[1]?.totals).toEqual({
            uncachedInputTokens: 12,
            cachedInputTokens: 0,
            cacheCreationTokens: 1,
            outputTokens: 3,
            reasoningTokens: 3,
          });
          expect(sourceMalformed(source!)).toEqual([BASE_TIME + 4, BASE_TIME + 5, BASE_TIME + 6]);
        }),
      ),
  );

  it.effect(
    "replaces a pending attempt with its message and persists retryOpenPair for a new ordinal",
    () =>
      forPlatform(
        Effect.gen(function* () {
          const { fileSystem, path, home, stateDir } = yield* makeCase;
          const persistedStateDir = path.join(path.dirname(stateDir), "state-persisted-retry");
          const target = yield* writeSessionFile(
            fileSystem,
            path,
            home,
            "project",
            "session",
            [
              jsonLine(sessionHeader({ id: "retry" })),
              jsonLine(
                eventLine(1, "assistant/attempt", {
                  turn: 1,
                  step: 1,
                  stream: streamUsage(tokenUsage(1, 1)),
                }),
              ),
              jsonLine(
                eventLine(2, "assistant/message", {
                  turn: 1,
                  step: 1,
                  usage: tokenUsage(2, 2),
                }),
              ),
              jsonLine(eventLine(3, "llm/retry-started", { turn: 1, step: 1 })),
            ].join(""),
          );
          const [beforeRetry] = yield* scanDsh({
            instances: [dshInstance("event-retry-persist", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir,
          });
          expect(
            sourceRecords(beforeRetry!).map((record) => record.totals.uncachedInputTokens),
          ).toEqual([2]);
          const cache = yield* readCache(fileSystem, path, stateDir);
          const retryState = cache.instances["event-retry-persist"]?.files[target];
          expect(retryState?.retryOpenPair).toEqual({ turn: 1, step: 1 });
          expect(retryState?.nextOrdinal).toBe(1);
          yield* writeCache(fileSystem, path, persistedStateDir, cache);

          yield* appendSessionString(
            fileSystem,
            target,
            jsonLine(
              eventLine(4, "assistant/attempt", {
                turn: 1,
                step: 1,
                stream: streamUsage(tokenUsage(3, 3)),
              }),
            ),
          );
          const [afterRetry] = yield* scanDsh({
            instances: [dshInstance("event-retry-persist", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir: persistedStateDir,
          });
          const records = sourceRecords(afterRetry!);
          expect(records.map((record) => record.totals.uncachedInputTokens)).toEqual([2, 3]);
          expect(records.map((record) => record.dedupeKey?.match(/:(\d+)$/u)?.[1])).toEqual([
            "0",
            "1",
          ]);
          const finalCache = yield* readCache(fileSystem, path, persistedStateDir);
          expect(
            finalCache.instances["event-retry-persist"]?.files[target]?.retryOpenPair,
          ).toBeNull();
          expect(finalCache.instances["event-retry-persist"]?.files[target]?.nextOrdinal).toBe(2);
        }),
      ),
  );
});

describe("DSH usage projection, scoping, limits, and privacy", () => {
  const recordsAtPath = (source: ProviderUsageScan, target: string) =>
    source.files?.find((file) => samePathForTest(file.path, target))?.records ?? [];
  const malformedAtPath = (source: ProviderUsageScan, target: string) =>
    source.files?.find((file) => samePathForTest(file.path, target))?.malformedRecords ?? [];

  it.effect("invalidates retryOpenPair on different pairs, mismatched retries, and seed cuts", () =>
    forPlatform(
      Effect.gen(function* () {
        const { fileSystem, path, home, stateDir } = yield* makeCase;
        const targetA = yield* writeSessionFile(
          fileSystem,
          path,
          home,
          "case-a",
          "session",
          [
            jsonLine(sessionHeader({ id: "retry-different-pair" })),
            jsonLine(
              eventLine(1, "assistant/attempt", {
                turn: 1,
                step: 1,
                stream: streamUsage(tokenUsage(1, 1)),
              }),
            ),
            jsonLine(eventLine(2, "llm/retry-started", { turn: 1, step: 1 })),
            jsonLine(
              eventLine(3, "assistant/attempt", {
                turn: 1,
                step: 2,
                stream: streamUsage(tokenUsage(2, 2)),
              }),
            ),
            jsonLine(
              eventLine(4, "assistant/attempt", {
                turn: 1,
                step: 1,
                stream: streamUsage(tokenUsage(99, 99)),
              }),
            ),
          ].join(""),
        );
        const targetB = yield* writeSessionFile(
          fileSystem,
          path,
          home,
          "case-b",
          "session",
          [
            jsonLine(sessionHeader({ id: "retry-mismatch" })),
            jsonLine(
              eventLine(1, "assistant/attempt", {
                turn: 1,
                step: 1,
                stream: streamUsage(tokenUsage(3, 3)),
              }),
            ),
            jsonLine(eventLine(2, "llm/retry-started", { turn: 1, step: 1 })),
            jsonLine(eventLine(3, "llm/retry-started", { turn: 2, step: 2 })),
            jsonLine(
              eventLine(4, "assistant/attempt", {
                turn: 1,
                step: 1,
                stream: streamUsage(tokenUsage(88, 88)),
              }),
            ),
          ].join(""),
        );
        const targetC = yield* writeSessionFile(
          fileSystem,
          path,
          home,
          "case-c",
          "session",
          [
            jsonLine(sessionHeader({ id: "retry-seed-cut" })),
            jsonLine(
              eventLine(1, "assistant/attempt", {
                turn: 1,
                step: 1,
                stream: streamUsage(tokenUsage(4, 4)),
              }),
            ),
            jsonLine(eventLine(2, "llm/retry-started", { turn: 1, step: 1 })),
            jsonLine(eventLine(3, "session/end-seed", { inherited: true })),
            jsonLine(
              eventLine(4, "assistant/attempt", {
                turn: 1,
                step: 1,
                stream: streamUsage(tokenUsage(5, 5)),
              }),
            ),
          ].join(""),
        );
        const [source] = yield* scanDsh({
          instances: [dshInstance("retry-invalidation", home)],
          windowStartMs: 0,
          retentionCutoffMs: 0,
          stateDir,
        });
        expect(source?.status).toBe("ok");
        expect(
          recordsAtPath(source!, targetA).map((record) => record.totals.uncachedInputTokens),
        ).toEqual([1, 2]);
        expect(
          recordsAtPath(source!, targetB).map((record) => record.totals.uncachedInputTokens),
        ).toEqual([3]);
        expect(
          recordsAtPath(source!, targetC).map((record) => record.totals.uncachedInputTokens),
        ).toEqual([5]);
        expect(
          recordsAtPath(source!, targetC).map((record) => record.dedupeKey?.match(/:(\d+)$/u)?.[1]),
        ).toEqual(["1"]);
        expect(malformedAtPath(source!, targetA)).toEqual([BASE_TIME + 4]);
        expect(malformedAtPath(source!, targetB)).toEqual([BASE_TIME + 4]);
        expect(malformedAtPath(source!, targetC)).toEqual([]);
        const cache = yield* readCache(fileSystem, path, stateDir);
        const files = cache.instances["retry-invalidation"]?.files;
        expect(files?.[targetA]?.retryOpenPair).toBeNull();
        expect(files?.[targetB]?.retryOpenPair).toBeNull();
        expect(files?.[targetC]?.retryOpenPair).toBeNull();
        expect(files?.[targetC]?.nextOrdinal).toBe(2);
      }),
    ),
  );

  it.effect(
    "defers seeded usage until an inherited cut and preserves ordinals across larger cuts",
    () =>
      forPlatform(
        Effect.gen(function* () {
          const { fileSystem, path, home, stateDir } = yield* makeCase;
          const pendingTarget = yield* writeSessionFile(
            fileSystem,
            path,
            home,
            "seeded-a",
            "session",
            [
              jsonLine(sessionHeader({ id: "seeded-pending", isSeeded: true })),
              jsonLine(eventLine(1, "model/selection", { provider: "deepseek", model: "chat" })),
              jsonLine(
                eventLine(2, "assistant/attempt", {
                  turn: 0,
                  step: 0,
                  stream: streamUsage(tokenUsage(10, 10)),
                }),
              ),
              jsonLine(eventLine(3, "session/end-seed", {})),
            ].join(""),
          );
          const cutTarget = yield* writeSessionFile(
            fileSystem,
            path,
            home,
            "seeded-b",
            "session",
            [
              jsonLine(sessionHeader({ id: "seeded-cut", isSeeded: true })),
              jsonLine(eventLine(1, "model/selection", { provider: "deepseek", model: "chat" })),
              jsonLine(
                eventLine(2, "assistant/attempt", {
                  turn: 0,
                  step: 0,
                  stream: streamUsage(tokenUsage(10, 10)),
                }),
              ),
              jsonLine(eventLine(3, "session/end-seed", {})),
              jsonLine(eventLine(4, "session/end-seed", { inherited: true })),
              jsonLine(
                eventLine(5, "assistant/attempt", {
                  turn: 0,
                  step: 0,
                  stream: streamUsage(tokenUsage(20, 20)),
                }),
              ),
              jsonLine(
                eventLine(6, "assistant/attempt", {
                  turn: 0,
                  step: 1,
                  stream: streamUsage(tokenUsage(30, 30)),
                }),
              ),
              jsonLine(eventLine(7, "session/end-seed", { inherited: true })),
              jsonLine(
                eventLine(8, "assistant/attempt", {
                  turn: 0,
                  step: 2,
                  stream: streamUsage(tokenUsage(40, 40)),
                }),
              ),
            ].join(""),
          );
          const legacyTarget = yield* writeSessionFile(
            fileSystem,
            path,
            home,
            "seeded-c",
            "session",
            [
              jsonLine(sessionHeader({ id: "legacy-inherited-cut" })),
              jsonLine(
                eventLine(1, "assistant/attempt", {
                  turn: 0,
                  step: 0,
                  stream: streamUsage(tokenUsage(11, 11)),
                }),
              ),
              jsonLine(eventLine(2, "session/end-seed", { inherited: true })),
              jsonLine(
                eventLine(3, "assistant/attempt", {
                  turn: 0,
                  step: 1,
                  stream: streamUsage(tokenUsage(12, 12)),
                }),
              ),
            ].join(""),
          );
          const [source] = yield* scanDsh({
            instances: [dshInstance("seeded-cases", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir,
          });
          expect(source?.status).toBe("partial");
          expect(source?.message).toContain("waiting for their inheritance boundary");
          expect(recordsAtPath(source!, pendingTarget)).toEqual([]);
          const cutRecords = recordsAtPath(source!, cutTarget);
          expect(cutRecords.map((record) => record.totals.uncachedInputTokens)).toEqual([40]);
          expect(cutRecords[0]?.model).toBe("deepseek/chat");
          expect(cutRecords[0]?.dedupeKey?.match(/:(\d+)$/u)?.[1]).toBe("2");
          const legacyRecords = recordsAtPath(source!, legacyTarget);
          expect(legacyRecords.map((record) => record.totals.uncachedInputTokens)).toEqual([12]);
          expect(legacyRecords[0]?.dedupeKey?.match(/:(\d+)$/u)?.[1]).toBe("1");
          const cache = yield* readCache(fileSystem, path, stateDir);
          const files = cache.instances["seeded-cases"]?.files;
          expect(files?.[pendingTarget]?.header?.isSeeded).toBe(true);
          expect(files?.[pendingTarget]?.seedPassed).toBe(false);
          expect(files?.[pendingTarget]?.inheritedCut).toBeNull();
          expect(files?.[cutTarget]?.seedPassed).toBe(true);
          expect(files?.[cutTarget]?.inheritedCut).toBe(7);
          expect(files?.[cutTarget]?.nextOrdinal).toBe(3);
          expect(files?.[legacyTarget]?.seedPassed).toBe(true);
          expect(files?.[legacyTarget]?.inheritedCut).toBe(2);
          expect(files?.[legacyTarget]?.nextOrdinal).toBe(2);
        }),
      ),
  );

  it.effect("validates headers and event envelopes while keeping stable malformed timestamps", () =>
    forPlatform(
      Effect.gen(function* () {
        const { fileSystem, path, home, stateDir } = yield* makeCase;
        const badTarget = yield* writeSessionFile(
          fileSystem,
          path,
          home,
          "bad-header",
          "session",
          jsonLine({ type: "session", id: "bad-header", createdAt: -1 }),
        );
        const goodTarget = yield* writeSessionFile(
          fileSystem,
          path,
          home,
          "good-envelope",
          "session",
          [
            jsonLine(sessionHeader({ id: "bad\u0007header-id" })),
            "{not-json\n",
            jsonLine(sessionHeader()),
            jsonLine({ type: "assistant/attempt", seq: 2, time: BASE_TIME + 2, data: null }),
            jsonLine(eventLine(3, "unknown/event", { ignored: true })),
            jsonLine(
              eventLine(3, "assistant/attempt", {
                turn: 0,
                step: 0,
                stream: streamUsage(tokenUsage(1, 1)),
              }),
            ),
            jsonLine({
              type: "assistant/attempt",
              seq: 4,
              time: -1,
              data: { turn: 0, step: 0 },
            }),
            jsonLine({ type: "assistant/attempt", seq: 4, time: BASE_TIME + 7, data: { turn: 0 } }),
            jsonLine(
              eventLine(
                5,
                "assistant/attempt",
                { turn: 0, step: 0, stream: streamUsage(tokenUsage(5, 5)) },
                BASE_TIME + 8,
              ),
            ),
            jsonLine(
              eventLine(6, "assistant/attempt", { turn: 0, step: 1, stream: [] }, BASE_TIME + 9),
            ),
            jsonLine({
              type: "assistant/attempt",
              seq: "7",
              time: BASE_TIME + 10,
              data: { turn: 0, step: 2, stream: [] },
            }),
          ].join(""),
        );
        const [source] = yield* scanDsh({
          instances: [dshInstance("envelope-cases", home)],
          windowStartMs: 0,
          retentionCutoffMs: 0,
          stateDir,
        });
        expect(source?.status).toBe("partial");
        expect(source?.message).toContain("1 DSH session file(s) could not be read completely");
        expect(source?.message).toContain("7 malformed DSH usage record(s)");
        expect(recordsAtPath(source!, badTarget)).toEqual([]);
        const records = recordsAtPath(source!, goodTarget);
        expect(records).toHaveLength(1);
        expect(records[0]?.timestampMs).toBe(BASE_TIME + 8);
        expect(records[0]?.totals.uncachedInputTokens).toBe(5);
        expect(records[0]?.sessionId).toMatch(/^session-[0-9a-f]{8}$/u);
        expect(records[0]?.sessionId).not.toMatch(/[\p{Cc}\p{Cf}]/u);
        expect(malformedAtPath(source!, goodTarget)).toEqual([
          BASE_TIME,
          BASE_TIME,
          BASE_TIME,
          BASE_TIME + 3,
          BASE_TIME + 3,
          BASE_TIME + 7,
          BASE_TIME + 9,
        ]);
        const cache = yield* readCache(fileSystem, path, stateDir);
        const files = cache.instances["envelope-cases"]?.files;
        expect(files?.[badTarget]?.stableError).toBe("headerInvalid");
        expect(files?.[badTarget]?.offset).toBe(0);
        expect(files?.[badTarget]?.header).toBeNull();
        expect(files?.[goodTarget]?.stableError).toBeNull();
      }),
    ),
  );

  it.effect("bounds event and header timestamps to the JavaScript Date range", () =>
    forPlatform(
      Effect.gen(function* () {
        const { fileSystem, path, home, stateDir } = yield* makeCase;
        const maxDateMs = 8_640_000_000_000_000;
        const goodTarget = yield* writeSessionFile(
          fileSystem,
          path,
          home,
          "date-range",
          "good",
          [
            jsonLine(sessionHeader({ id: "date-range", createdAt: maxDateMs })),
            jsonLine(
              eventLine(
                1,
                "assistant/attempt",
                { turn: 0, step: 0, stream: streamUsage(tokenUsage(1, 1)) },
                maxDateMs,
              ),
            ),
            jsonLine(
              eventLine(
                2,
                "assistant/attempt",
                { turn: 0, step: 1, stream: streamUsage(tokenUsage(2, 2)) },
                maxDateMs + 1,
              ),
            ),
            jsonLine(
              eventLine(
                3,
                "assistant/attempt",
                { turn: 0, step: 2, stream: streamUsage(tokenUsage(3, 3)) },
                Number.MAX_SAFE_INTEGER,
              ),
            ),
          ].join(""),
        );
        const badHeaderTarget = yield* writeSessionFile(
          fileSystem,
          path,
          home,
          "date-range",
          "bad-header",
          jsonLine({ type: "session", id: "bad-date", createdAt: maxDateMs + 1 }),
        );
        const [source] = yield* scanDsh({
          instances: [dshInstance("date-range", home)],
          windowStartMs: 0,
          retentionCutoffMs: 0,
          stateDir,
        });
        expect(source?.status).toBe("partial");
        const records = recordsAtPath(source!, goodTarget);
        expect(records).toHaveLength(1);
        expect(records[0]?.timestampMs).toBe(maxDateMs);
        expect(records[0]?.totals.uncachedInputTokens).toBe(1);
        expect(malformedAtPath(source!, goodTarget)).toEqual([maxDateMs, maxDateMs]);
        expect(recordsAtPath(source!, badHeaderTarget)).toEqual([]);
        const cache = yield* readCache(fileSystem, path, stateDir);
        expect(cache.instances["date-range"]?.files?.[badHeaderTarget]?.stableError).toBe(
          "headerInvalid",
        );
      }),
    ),
  );

  it.effect("rejects cached timestamps outside the JavaScript Date range and rebuilds", () =>
    forPlatform(
      Effect.gen(function* () {
        const { fileSystem, path, root, home, stateDir } = yield* makeCase;
        const target = yield* writeSessionFile(
          fileSystem,
          path,
          home,
          "cached-date",
          "session",
          [
            jsonLine(sessionHeader({ id: "cached-date" })),
            jsonLine(
              eventLine(1, "assistant/message", {
                turn: 0,
                step: 0,
                usage: tokenUsage(1, 1),
              }),
            ),
            jsonLine(
              eventLine(2, "assistant/attempt", {
                turn: 0,
                step: 1,
                stream: streamUsage(tokenUsage(2, 2)),
              }),
            ),
          ].join(""),
        );
        const [initial] = yield* scanDsh({
          instances: [dshInstance("cached-date", home)],
          windowStartMs: 0,
          retentionCutoffMs: 0,
          stateDir,
        });
        expect(sourceRecords(initial!)).toHaveLength(2);
        const persisted = yield* readCache(fileSystem, path, stateDir);
        const maxDateMs = 8_640_000_000_000_000;
        const cases: Array<{
          readonly suffix: string;
          readonly mutate: (file: Record<string, unknown>) => void;
        }> = [
          {
            suffix: "header",
            mutate: (file) => {
              (file.header as Record<string, unknown>).createdAt = maxDateMs + 1;
            },
          },
          {
            suffix: "slot",
            mutate: (file) => {
              const finalized = file.finalized as Array<Record<string, unknown>>;
              finalized[0]!.timestampMs = maxDateMs + 1;
            },
          },
          {
            suffix: "malformed",
            mutate: (file) => {
              file.malformedRecords = [maxDateMs + 1];
            },
          },
        ];
        for (const testCase of cases) {
          const invalid = JSON.parse(JSON.stringify(persisted)) as {
            version: number;
            instances: Record<string, { files: Record<string, Record<string, unknown>> }>;
          };
          const invalidFile = invalid.instances["cached-date"]?.files[target];
          expect(invalidFile).toBeDefined();
          testCase.mutate(invalidFile!);
          const invalidStateDir = path.join(root, `invalid-state-${testCase.suffix}`);
          yield* writeCache(
            fileSystem,
            path,
            invalidStateDir,
            invalid as unknown as TestCacheDocument,
          );
          const [repairedScan] = yield* scanDsh({
            instances: [dshInstance("cached-date", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir: invalidStateDir,
          });
          expect(repairedScan?.status).toBe("ok");
          expect(sourceRecords(repairedScan!)).toHaveLength(2);
          expect(sourceRecords(repairedScan!).map((record) => record.timestampMs)).toEqual([
            BASE_TIME + 1,
            BASE_TIME + 2,
          ]);
          const repaired = yield* readCache(fileSystem, path, invalidStateDir);
          const repairedFile = repaired.instances["cached-date"]?.files[target] as unknown as
            | Record<string, unknown>
            | undefined;
          expect((repairedFile?.header as { readonly createdAt: number }).createdAt).toBe(
            BASE_TIME,
          );
          expect(
            (repairedFile?.finalized as Array<{ readonly timestampMs: number }>)[0]?.timestampMs,
          ).toBe(BASE_TIME + 1);
          expect(repairedFile?.malformedRecords).toEqual([]);
        }
      }),
    ),
  );

  it.effect(
    "filters malformed timestamps by window and retention and rebuilds when retention widens",
    () =>
      forPlatform(
        Effect.gen(function* () {
          const { fileSystem, path, home, stateDir } = yield* makeCase;
          const target = yield* writeSessionFile(
            fileSystem,
            path,
            home,
            "retention-malformed",
            "session",
            [
              jsonLine(sessionHeader({ id: "retention-malformed" })),
              "{broken\n",
              jsonLine(eventLine(1, "unknown/event", {}, BASE_TIME + 100)),
              "{broken-again\n",
              jsonLine(
                eventLine(
                  2,
                  "assistant/attempt",
                  { turn: 0, step: 0, stream: streamUsage(tokenUsage(1, 1)) },
                  BASE_TIME + 100,
                ),
              ),
              jsonLine(
                eventLine(
                  3,
                  "assistant/attempt",
                  { turn: 0, step: 1, stream: streamUsage(tokenUsage(2, 2)) },
                  BASE_TIME + 200,
                ),
              ),
            ].join(""),
          );
          const scan = (windowStartMs: number, retentionCutoffMs: number) =>
            scanDsh({
              instances: [dshInstance("malformed-retention", home)],
              windowStartMs,
              retentionCutoffMs,
              stateDir,
            });
          const [retained] = yield* scan(BASE_TIME + 100, BASE_TIME + 100);
          expect(recordsAtPath(retained!, target).map((record) => record.timestampMs)).toEqual([
            BASE_TIME + 100,
            BASE_TIME + 200,
          ]);
          expect(malformedAtPath(retained!, target)).toEqual([BASE_TIME + 100]);
          expect(
            (yield* readCache(fileSystem, path, stateDir)).instances["malformed-retention"]
              ?.retainedFromMs,
          ).toBe(BASE_TIME + 100);

          const [narrowWindow] = yield* scan(BASE_TIME + 101, BASE_TIME + 100);
          expect(recordsAtPath(narrowWindow!, target).map((record) => record.timestampMs)).toEqual([
            BASE_TIME + 200,
          ]);
          expect(malformedAtPath(narrowWindow!, target)).toEqual([]);

          const [widened] = yield* scan(0, 0);
          expect(recordsAtPath(widened!, target).map((record) => record.timestampMs)).toEqual([
            BASE_TIME + 100,
            BASE_TIME + 200,
          ]);
          expect(malformedAtPath(widened!, target)).toEqual([BASE_TIME, BASE_TIME + 100]);
          expect(
            (yield* readCache(fileSystem, path, stateDir)).instances["malformed-retention"]
              ?.retainedFromMs,
          ).toBe(0);
        }),
      ),
  );

  it.effect(
    "scopes dedupeKey by canonical root and session scope while staying stable across instances and generations",
    () =>
      forPlatform(
        Effect.gen(function* () {
          const { fileSystem, path, root, stateDir } = yield* makeCase;
          const homeA = path.join(root, "home-a");
          const homeB = path.join(root, "home-b");
          const homeC = path.join(root, "home-c");
          const sessionContent = (id: string | undefined, input: number) =>
            [
              jsonLine(sessionHeader(id === undefined ? {} : { id })),
              jsonLine(
                eventLine(1, "assistant/attempt", {
                  turn: 0,
                  step: 0,
                  stream: streamUsage(tokenUsage(input, input)),
                }),
              ),
              jsonLine(
                eventLine(2, "assistant/attempt", {
                  turn: 0,
                  step: 1,
                  stream: streamUsage(tokenUsage(input + 1, input + 1)),
                }),
              ),
            ].join("");
          const projectOneTarget = yield* writeSessionFile(
            fileSystem,
            path,
            homeA,
            "project-one",
            "session",
            sessionContent("shared-id", 1),
          );
          const projectTwoTarget = yield* writeSessionFile(
            fileSystem,
            path,
            homeA,
            "project-two",
            "session",
            sessionContent("shared-id", 3),
          );
          const fallbackOneTarget = yield* writeSessionFile(
            fileSystem,
            path,
            homeA,
            "fallback-one",
            "session",
            sessionContent(undefined, 20),
          );
          const fallbackTwoTarget = yield* writeSessionFile(
            fileSystem,
            path,
            homeA,
            "fallback-two",
            "session",
            sessionContent(undefined, 22),
          );
          const otherRootTarget = yield* writeSessionFile(
            fileSystem,
            path,
            homeB,
            "project-one",
            "session",
            sessionContent("shared-id", 10),
          );
          const [sourceA, sourceB] = yield* scanDsh({
            instances: [dshInstance("dedupe-a", homeA), dshInstance("dedupe-b", homeA)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir,
          });
          const keysA = sourceRecords(sourceA!).map((record) => record.dedupeKey ?? "");
          const keysB = sourceRecords(sourceB!).map((record) => record.dedupeKey ?? "");
          expect(keysA).toHaveLength(8);
          expect(keysA).toEqual(keysB);
          expect(new Set(keysA).size).toBe(8);
          expect(keysA.every((key) => /^dsh:[0-9a-f]{64}:\d+$/u.test(key))).toBe(true);
          const projectOneKey = recordsAtPath(sourceA!, projectOneTarget)[0]?.dedupeKey;
          const projectTwoKey = recordsAtPath(sourceA!, projectTwoTarget)[0]?.dedupeKey;
          expect(projectOneKey).not.toBe(projectTwoKey);
          const fallbackOne = recordsAtPath(sourceA!, fallbackOneTarget);
          const fallbackTwo = recordsAtPath(sourceA!, fallbackTwoTarget);
          expect(fallbackOne[0]?.sessionId).toBe(fallbackTwo[0]?.sessionId);
          expect(fallbackOne[0]?.dedupeKey).not.toBe(fallbackTwo[0]?.dedupeKey);

          const [otherRoot] = yield* scanDsh({
            instances: [dshInstance("dedupe-other-root", homeB)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir: path.join(root, "state-other-root"),
          });
          expect(recordsAtPath(otherRoot!, otherRootTarget)[0]?.dedupeKey).not.toBe(projectOneKey);

          const generationContent = sessionContent("generation-id", 30);
          const generationV3 = yield* writeSessionFile(
            fileSystem,
            path,
            homeC,
            "generation",
            "session",
            generationContent,
            "session.v3.jsonl",
          );
          const generationState = path.join(root, "state-generation");
          const [beforeRename] = yield* scanDsh({
            instances: [dshInstance("dedupe-generation", homeC)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir: generationState,
          });
          const beforeKeys = recordsAtPath(beforeRename!, generationV3).map(
            (record) => record.dedupeKey,
          );
          expect(beforeKeys).toHaveLength(2);
          yield* fileSystem.remove(generationV3);
          const generationV4 = yield* writeSessionFile(
            fileSystem,
            path,
            homeC,
            "generation",
            "session",
            generationContent,
            "session.v4.jsonl",
          );
          const [afterRename] = yield* scanDsh({
            instances: [dshInstance("dedupe-generation", homeC)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir: generationState,
          });
          expect(
            recordsAtPath(afterRename!, generationV4).map((record) => record.dedupeKey),
          ).toEqual(beforeKeys);
        }),
      ),
  );

  it.effect(
    "keeps session bodies, stream text, tool schemas, environment secrets, and malformed lines out of outputs and cache",
    () =>
      forPlatform(
        Effect.gen(function* () {
          const { fileSystem, path, home, stateDir } = yield* makeCase;
          const bodySecret = "PRIVATE_BODY_9f2c";
          const streamSecret = "PRIVATE_STREAM_TEXT_2b6c";
          const toolSecret = "PRIVATE_TOOL_SCHEMA_4a7b";
          const systemSecret = "PRIVATE_SYSTEM_PROMPT_7e1d";
          const malformedSecret = "PRIVATE_MALFORMED_LINE_8d3a";
          const envSecret = "sk-synthetic-PRIVATE_ENV_KEY_5c9e";
          const target = yield* writeSessionFile(
            fileSystem,
            path,
            home,
            "privacy-project",
            "privacy-session",
            [
              jsonLine(sessionHeader({ id: "privacy-session" })),
              jsonLine(eventLine(1, "model/selection", { provider: "deepseek", model: "chat" })),
              jsonLine(
                eventLine(2, "assistant/message", {
                  turn: 0,
                  step: 0,
                  usage: tokenUsage(1, 2),
                  message: {
                    content: bodySecret,
                    source: { kind: "model", provider: "deepseek", model: "chat" },
                  },
                  extra: bodySecret,
                }),
              ),
              jsonLine(
                eventLine(3, "assistant/attempt", {
                  turn: 0,
                  step: 1,
                  stream: [
                    { chunk: { type: "text", text: streamSecret } },
                    { chunk: { type: "usage", usage: tokenUsage(2, 3) } },
                  ],
                }),
              ),
              jsonLine(
                eventLine(4, "request/header", {
                  header: {
                    config: { provider: "gateway", model: "v3" },
                    tools: [{ name: toolSecret }],
                    system: systemSecret,
                  },
                }),
              ),
              jsonLine(
                eventLine(5, "assistant/attempt", {
                  turn: 0,
                  step: 2,
                  stream: [
                    { chunk: { type: "text", text: streamSecret } },
                    { chunk: { type: "usage", usage: tokenUsage(3, 4) } },
                  ],
                }),
              ),
              `${malformedSecret}\n`,
            ].join(""),
          );
          const [source] = yield* scanDsh({
            instances: [
              dshInstance("privacy-scan", home, dshSettings(), {
                [DSH_HOME_ENV]: home,
                [DSH_API_KEY_ENV]: envSecret,
              }),
            ],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir,
          });
          const records = recordsAtPath(source!, target);
          expect(records.map((record) => record.model)).toEqual([
            "deepseek/chat",
            "deepseek/chat",
            "gateway/v3",
          ]);
          const cacheRaw = yield* fileSystem.readFileString(
            path.join(stateDir, DSH_CACHE_FILE_NAME),
          );
          const combined = `${JSON.stringify(source)}\n${source?.message ?? ""}\n${cacheRaw}`;
          for (const secret of [
            bodySecret,
            streamSecret,
            toolSecret,
            systemSecret,
            malformedSecret,
            envSecret,
          ]) {
            expect(combined).not.toContain(secret);
          }
          expect(combined).not.toContain("Authorization");
          expect(combined).not.toContain("Bearer ");
        }),
      ),
  );

  it.effect("enforces the per-file frame count limit without decoding the overflow frame", () =>
    forPlatform(
      Effect.gen(function* () {
        const { fileSystem, path, home, stateDir } = yield* makeCase;
        const firstFrame = zstdFrame(
          jsonLine(sessionHeader({ id: "frame-limit" })) +
            jsonLine(
              eventLine(1, "assistant/attempt", {
                turn: 0,
                step: 0,
                stream: streamUsage(tokenUsage(4, 4)),
              }),
            ),
        );
        const secondFrame = zstdFrame(
          jsonLine(
            eventLine(2, "assistant/attempt", {
              turn: 0,
              step: 1,
              stream: streamUsage(tokenUsage(5, 5)),
            }),
          ),
        );
        const target = sessionFilePath(
          path,
          home,
          "frame-limit",
          "session",
          "session.v1.jsonl.zstd",
        );
        yield* writeSessionFile(
          fileSystem,
          path,
          home,
          "frame-limit",
          "session",
          firstFrame,
          "session.v1.jsonl.zstd",
        );
        const [initial] = yield* scanDsh({
          instances: [dshInstance("frame-limit", home)],
          windowStartMs: 0,
          retentionCutoffMs: 0,
          stateDir,
        });
        expect(sourceRecords(initial!).map((record) => record.totals.uncachedInputTokens)).toEqual([
          4,
        ]);
        const persisted = yield* readCache(fileSystem, path, stateDir);
        const originalInstance = persisted.instances["frame-limit"]!;
        const originalFile = originalInstance.files[target]!;
        const cappedStateDir = path.join(path.dirname(stateDir), "state-frame-cap");
        yield* writeCache(fileSystem, path, cappedStateDir, {
          ...persisted,
          instances: {
            ...persisted.instances,
            "frame-limit": {
              ...originalInstance,
              files: {
                ...originalInstance.files,
                [target]: { ...originalFile, frameCount: 100_000 },
              },
            },
          },
        });
        yield* appendSessionBytes(fileSystem, target, secondFrame);
        const [capped] = yield* scanDsh({
          instances: [dshInstance("frame-limit", home)],
          windowStartMs: 0,
          retentionCutoffMs: 0,
          stateDir: cappedStateDir,
        });
        expect(capped?.status).toBe("partial");
        expect(sourceRecords(capped!).map((record) => record.totals.uncachedInputTokens)).toEqual([
          4,
        ]);
        const cappedCache = yield* readCache(fileSystem, path, cappedStateDir);
        expect(cappedCache.instances["frame-limit"]?.files[target]?.stableError).toBe(
          "limitExceeded",
        );
      }),
    ),
  );
  it.effect("caps a source at the newest 100,000 usage records and reports the limit", () =>
    forPlatform(
      Effect.gen(function* () {
        const { fileSystem, path, home, stateDir } = yield* makeCase;
        const lines = [jsonLine(sessionHeader({ id: "record-limit" }))];
        for (let step = 0; step <= 100_000; step += 1) {
          lines.push(
            jsonLine(
              eventLine(step + 1, "assistant/message", {
                turn: 0,
                step,
                usage: tokenUsage(1, 1),
              }),
            ),
          );
        }
        yield* writeSessionFile(fileSystem, path, home, "record-limit", "session", lines.join(""));
        const [source] = yield* scanDsh({
          instances: [dshInstance("record-limit", home)],
          windowStartMs: 0,
          retentionCutoffMs: 0,
          stateDir,
        });
        expect(source?.status).toBe("partial");
        expect(source?.message).toContain("DSH usage was limited to 100000 records.");
        const records = sourceRecords(source!);
        expect(records).toHaveLength(100_000);
        expect(records[0]?.timestampMs).toBe(BASE_TIME + 2);
        expect(records[records.length - 1]?.timestampMs).toBe(BASE_TIME + 100_001);
      }),
    ),
  );

  it.effect("keeps the newest 100,000 records across path-sorted files", () =>
    forPlatform(
      Effect.gen(function* () {
        const { fileSystem, path, home, stateDir } = yield* makeCase;
        const oldLines = [jsonLine(sessionHeader({ id: "older-file" }))];
        const newLines = [jsonLine(sessionHeader({ id: "newer-file" }))];
        for (let step = 1; step <= 60_000; step += 1) {
          oldLines.push(
            jsonLine(
              eventLine(step, "assistant/message", {
                turn: 0,
                step: step - 1,
                usage: tokenUsage(1, 1),
              }),
            ),
          );
          newLines.push(
            jsonLine(
              eventLine(
                step,
                "assistant/message",
                { turn: 0, step: step - 1, usage: tokenUsage(1, 1) },
                BASE_TIME + 100_000 + step,
              ),
            ),
          );
        }
        yield* writeSessionFile(
          fileSystem,
          path,
          home,
          "z-project",
          "z-newer-session",
          newLines.join(""),
        );
        yield* writeSessionFile(
          fileSystem,
          path,
          home,
          "a-project",
          "a-older-session",
          oldLines.join(""),
        );

        const [source] = yield* scanDsh({
          instances: [dshInstance("record-recency", home)],
          windowStartMs: 0,
          retentionCutoffMs: 0,
          stateDir,
        });
        expect(source?.status).toBe("partial");
        expect(source?.message).toContain("DSH usage was limited to 100000 records.");
        const records = sourceRecords(source!);
        expect(records).toHaveLength(100_000);
        expect(new Set(records.map((record) => record.dedupeKey)).size).toBe(100_000);
        const older = records.filter((record) => record.sessionId === "older-file");
        const newer = records.filter((record) => record.sessionId === "newer-file");
        expect(older).toHaveLength(40_000);
        expect(newer).toHaveLength(60_000);
        expect(older[0]?.timestampMs).toBe(BASE_TIME + 20_001);
        expect(older[older.length - 1]?.timestampMs).toBe(BASE_TIME + 60_000);
        expect(newer[0]?.timestampMs).toBe(BASE_TIME + 100_001);
        expect(newer[newer.length - 1]?.timestampMs).toBe(BASE_TIME + 160_000);
      }),
    ),
  );

  it.effect("caps malformed timestamps across a source and stops at the limit", () =>
    forPlatform(
      Effect.gen(function* () {
        const { fileSystem, path, home, stateDir } = yield* makeCase;
        const badLines = `${jsonLine(sessionHeader({ id: "malformed-cap" }))}${"not-json\n".repeat(6_000)}`;
        yield* writeSessionFile(fileSystem, path, home, "a-project", "a-malformed", badLines);
        yield* writeSessionFile(fileSystem, path, home, "z-project", "z-malformed", badLines);

        const [source] = yield* scanDsh({
          instances: [dshInstance("malformed-source-cap", home)],
          windowStartMs: 0,
          retentionCutoffMs: 0,
          stateDir,
        });
        expect(source?.status).toBe("partial");
        expect(source?.message).toContain(
          "DSH usage scan reached its local resource limit; some records may be missing.",
        );
        expect(source?.message).toContain("10000 malformed DSH usage record(s) were skipped.");
        expect(sourceRecords(source!)).toEqual([]);
        expect(sourceMalformed(source!)).toHaveLength(10_000);
        const cache = yield* readCache(fileSystem, path, stateDir);
        const instance = cache.instances["malformed-source-cap"];
        expect(instance?.sourceLimitReached).toBe(true);
        expect(instance?.coverageComplete).toBe(false);
        expect(
          Object.values(instance?.files ?? {}).some((file) => file.stableError === "limitExceeded"),
        ).toBe(true);
      }),
    ),
  );

  it.effect("caps total lines scanned per source and marks the result partial", () =>
    forPlatform(
      Effect.gen(function* () {
        const { fileSystem, path, home, stateDir } = yield* makeCase;
        const content = `${jsonLine(sessionHeader({ id: "line-cap" }))}${"\n".repeat(1_000_001)}`;
        yield* writeSessionFile(fileSystem, path, home, "project", "line-cap", content);

        const [source] = yield* scanDsh({
          instances: [dshInstance("line-source-cap", home)],
          windowStartMs: 0,
          retentionCutoffMs: 0,
          stateDir,
        });
        expect(source?.status).toBe("partial");
        expect(source?.message).toContain(
          "DSH usage scan reached its local resource limit; some records may be missing.",
        );
        const cache = yield* readCache(fileSystem, path, stateDir);
        const instance = cache.instances["line-source-cap"];
        expect(instance?.sourceLimitReached).toBe(true);
        expect(instance?.coverageComplete).toBe(false);
        expect(Object.values(instance?.files ?? {})[0]?.stableError).toBe("limitExceeded");
      }),
    ),
  );

  it.effect("skips files beyond the per-source scanned byte budget", () =>
    forPlatform(
      Effect.gen(function* () {
        const { fileSystem, path, home, stateDir } = yield* makeCase;
        const target = yield* writeSessionFile(
          fileSystem,
          path,
          home,
          "project",
          "byte-cap",
          [
            jsonLine(sessionHeader({ id: "byte-cap" })),
            jsonLine(
              eventLine(1, "assistant/message", {
                turn: 0,
                step: 0,
                usage: tokenUsage(1, 1),
              }),
            ),
          ].join(""),
        );
        const hugeFileSystem = wrapFileSystem(fileSystem, {
          lstat: (targetPath: string) =>
            samePathForTest(targetPath, target)
              ? fileSystem.lstat(targetPath).pipe(
                  Effect.map((info) => ({
                    ...info,
                    size: ByteSize.bytes(1025 * 1024 * 1024),
                  })),
                )
              : fileSystem.lstat(targetPath),
        });

        const [source] = yield* scanDsh({
          instances: [dshInstance("byte-source-cap", home)],
          windowStartMs: 0,
          retentionCutoffMs: 0,
          stateDir,
        }).pipe(Effect.provideService(FileSystem.FileSystem, hugeFileSystem));
        expect(source?.status).toBe("partial");
        expect(source?.message).toContain(
          "DSH usage scan reached its local resource limit; some records may be missing.",
        );
        expect(source?.files).toEqual([]);
        const cache = yield* readCache(fileSystem, path, stateDir);
        const instance = cache.instances["byte-source-cap"];
        expect(instance?.sourceLimitReached).toBe(true);
        expect(instance?.coverageComplete).toBe(false);
        expect(instance?.files[target]).toBeUndefined();
      }),
    ),
  );

  it.effect("keeps the per-source byte budget sticky when one large file is cached", () =>
    forPlatform(
      Effect.gen(function* () {
        const { fileSystem, path, home, stateDir } = yield* makeCase;
        const sessionContent = (id: string, tokens: number) =>
          [
            jsonLine(sessionHeader({ id })),
            jsonLine(
              eventLine(1, "assistant/attempt", {
                turn: 0,
                step: 0,
                stream: streamUsage(tokenUsage(tokens, tokens)),
              }),
            ),
          ].join("");
        const first = yield* writeSessionFile(
          fileSystem,
          path,
          home,
          "a-project",
          "a-session",
          sessionContent("large-a", 1),
        );
        const second = yield* writeSessionFile(
          fileSystem,
          path,
          home,
          "z-project",
          "z-session",
          sessionContent("large-b", 2),
        );
        const largeSize = 600 * 1024 * 1024;
        const sizes = new Map<string, number>([
          [normalizePathForTest(first), largeSize],
          [normalizePathForTest(second), largeSize],
        ]);
        const sizedFs = wrapFileSystem(fileSystem, {
          lstat: (targetPath: string) =>
            fileSystem.lstat(targetPath).pipe(
              Effect.map((info) => {
                const size = sizes.get(normalizePathForTest(targetPath));
                return size === undefined ? info : { ...info, size: ByteSize.bytes(size) };
              }),
            ),
          open: ((filePath: string, options?: Parameters<FileSystem.FileSystem["open"]>[1]) => {
            const size = sizes.get(normalizePathForTest(filePath));
            return fileSystem.open(filePath, options).pipe(
              Effect.map((file) =>
                size === undefined
                  ? file
                  : new Proxy(file, {
                      get(target, property) {
                        if (property === "stat") {
                          return target.stat.pipe(
                            Effect.map((info) => ({ ...info, size: ByteSize.bytes(size) })),
                          );
                        }
                        return Reflect.get(target, property, target);
                      },
                    }),
              ),
            );
          }) as FileSystem.FileSystem["open"],
        });
        const scan = () =>
          scanDsh({
            instances: [dshInstance("byte-sticky", home)],
            windowStartMs: 0,
            retentionCutoffMs: 0,
            stateDir,
          }).pipe(Effect.provideService(FileSystem.FileSystem, sizedFs));

        const [firstSource] = yield* scan();
        expect(firstSource?.status).toBe("partial");
        expect(firstSource?.files).toHaveLength(1);
        const firstCache = yield* readCache(fileSystem, path, stateDir);
        const firstInstance = firstCache.instances["byte-sticky"];
        expect(firstInstance?.sourceLimitReached).toBe(true);
        expect(firstInstance?.coverageComplete).toBe(false);
        expect(Object.keys(firstInstance?.files ?? {})).toHaveLength(1);

        const [secondSource] = yield* scan();
        expect(secondSource?.status).toBe("partial");
        expect(secondSource?.files).toHaveLength(1);
        expect(secondSource?.message).toContain(
          "DSH usage scan reached its local resource limit; some records may be missing.",
        );
        const secondCache = yield* readCache(fileSystem, path, stateDir);
        const secondInstance = secondCache.instances["byte-sticky"];
        expect(secondInstance?.sourceLimitReached).toBe(true);
        expect(secondInstance?.coverageComplete).toBe(false);
        expect(Object.keys(secondInstance?.files ?? {})).toHaveLength(1);
      }),
    ),
  );

  it.effect("stops discovery when the source directory entry budget is exceeded", () =>
    forPlatform(
      Effect.gen(function* () {
        const { fileSystem, path, home, stateDir } = yield* makeCase;
        const sessionsDir = path.join(home, "sessions");
        yield* fileSystem.makeDirectory(sessionsDir, { recursive: true });
        const oversizedEntries = Array.from({ length: 250_000 }, (_, index) => ({
          name: `project-${index}`,
          type: "Directory" as const,
        }));
        const normalizedSessionsDir = normalizePathForTest(sessionsDir);
        const isWithinSessions = (targetPath: string) => {
          const normalized = normalizePathForTest(targetPath);
          return (
            normalized === normalizedSessionsDir ||
            normalized.startsWith(`${normalizedSessionsDir}/`)
          );
        };
        let discoveryLstats = 0;
        let discoveryRealPaths = 0;
        const cappedFs = wrapFileSystem(fileSystem, {
          readDirectoryEntries: (directory: string) =>
            samePathForTest(directory, sessionsDir)
              ? Effect.succeed(oversizedEntries)
              : fileSystem.readDirectoryEntries(directory),
          lstat: (targetPath: string) => {
            if (isWithinSessions(targetPath)) discoveryLstats += 1;
            return fileSystem.lstat(targetPath);
          },
          realPath: (targetPath: string) => {
            if (isWithinSessions(targetPath)) discoveryRealPaths += 1;
            return fileSystem.realPath(targetPath);
          },
        });
        const [source] = yield* scanDsh({
          instances: [dshInstance("entry-cap", home)],
          windowStartMs: 0,
          retentionCutoffMs: 0,
          stateDir,
        }).pipe(Effect.provideService(FileSystem.FileSystem, cappedFs));
        expect(source?.status).toBe("partial");
        expect(source?.message).toContain(
          "DSH usage scan reached its local resource limit; some records may be missing.",
        );
        expect(source?.files).toEqual([]);
        expect(discoveryLstats).toBe(2);
        expect(discoveryRealPaths).toBe(1);
        const cache = yield* readCache(fileSystem, path, stateDir);
        expect(cache.instances["entry-cap"]?.sourceLimitReached).toBe(true);
        expect(cache.instances["entry-cap"]?.coverageComplete).toBe(false);
      }),
    ),
  );

  it.effect("keeps at most 20,000 canonical files and stops at the next one", () =>
    forPlatform(
      Effect.gen(function* () {
        const { fileSystem, path, home, stateDir } = yield* makeCase;
        const sessionsDir = path.join(home, "sessions");
        const projectDir = path.join(sessionsDir, "project");
        yield* fileSystem.makeDirectory(projectDir, { recursive: true });
        const projectInfo = yield* fileSystem.lstat(projectDir);
        const fileCount = 20_001;
        const dirIndex = new Map<string, number>();
        const fileIndex = new Map<string, number>();
        const sessionEntries: Array<FileSystem.DirectoryEntry> = [];
        const fixedTime = new Date(BASE_TIME);
        for (let index = 0; index < fileCount; index += 1) {
          const dirName = `session-${index}`;
          const dirPath = path.join(projectDir, dirName);
          const filePath = path.join(dirPath, "session.v1.jsonl");
          dirIndex.set(normalizePathForTest(dirPath), index);
          fileIndex.set(normalizePathForTest(filePath), index);
          sessionEntries.push({ name: dirName, type: "Directory" });
        }
        const fakeDirectoryInfo = (index: number): FileSystem.File.Info => ({
          ...projectInfo,
          type: "Directory",
          ino: Option.some(BigInt(index + 1)),
          birthtime: Option.some(fixedTime),
          mtime: Option.some(fixedTime),
          size: ByteSize.bytes(0),
        });
        const fakeFileInfo = (index: number): FileSystem.File.Info => ({
          ...projectInfo,
          type: "File",
          ino: Option.some(BigInt(1_000_000 + index)),
          birthtime: Option.some(fixedTime),
          mtime: Option.some(fixedTime),
          size: ByteSize.bytes(128),
        });
        let candidateStats = 0;
        let openAttempts = 0;
        const fakeFs = wrapFileSystem(fileSystem, {
          lstat: (targetPath: string) => {
            const normalized = normalizePathForTest(targetPath);
            const dirEntryIndex = dirIndex.get(normalized);
            if (dirEntryIndex !== undefined)
              return Effect.succeed(fakeDirectoryInfo(dirEntryIndex));
            const fileEntryIndex = fileIndex.get(normalized);
            if (fileEntryIndex !== undefined) {
              candidateStats += 1;
              return Effect.succeed(fakeFileInfo(fileEntryIndex));
            }
            return fileSystem.lstat(targetPath);
          },
          realPath: (targetPath: string) => {
            const normalized = normalizePathForTest(targetPath);
            return dirIndex.has(normalized) || fileIndex.has(normalized)
              ? Effect.succeed(targetPath)
              : fileSystem.realPath(targetPath);
          },
          readDirectoryEntries: (directory: string) => {
            const normalized = normalizePathForTest(directory);
            if (samePathForTest(directory, projectDir)) return Effect.succeed(sessionEntries);
            if (dirIndex.has(normalized)) {
              return Effect.succeed([{ name: "session.v1.jsonl", type: "File" as const }]);
            }
            return fileSystem.readDirectoryEntries(directory);
          },
          open: ((filePath: string, options?: Parameters<FileSystem.FileSystem["open"]>[1]) => {
            if (fileIndex.has(normalizePathForTest(filePath))) {
              openAttempts += 1;
              return Effect.fail(platformFailure("NotFound", "open", filePath));
            }
            return fileSystem.open(filePath, options);
          }) as FileSystem.FileSystem["open"],
        });
        const [source] = yield* scanDsh({
          instances: [dshInstance("file-count-cap", home)],
          windowStartMs: 0,
          retentionCutoffMs: 0,
          stateDir,
        }).pipe(Effect.provideService(FileSystem.FileSystem, fakeFs));
        expect(candidateStats).toBe(fileCount);
        expect(openAttempts).toBe(20_000);
        expect(source?.status).toBe("partial");
        expect(source?.message).toContain(
          "DSH usage scan reached its local resource limit; some records may be missing.",
        );
        const cache = yield* readCache(fileSystem, path, stateDir);
        const instance = cache.instances["file-count-cap"];
        expect(instance?.sourceLimitReached).toBe(true);
        expect(instance?.coverageComplete).toBe(false);
      }),
    ),
  );
});
