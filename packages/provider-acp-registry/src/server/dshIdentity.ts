import type { AcpRegistrySettings } from "../settings.ts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as HostProcess from "@t3tools/shared/HostProcess";

export const DSH_HOME_ENV = "DSH_HOME";
export const DSH_API_KEY_ENV = "DEEPSEEK_OFFICIAL_API_KEY";
export const DSH_CACHE_FILE_NAME = "usage-dsh-cache-v1.json";

const DSH_EXECUTABLES = new Set(["dsh", "dsh.exe", "dsh.cmd", "dsh.bat"]);
const DSH_PACKAGE = "dsh-desktop-host";
const DSH_SCOPE = "@deepseek-ai";
const DSH_MODULE_EXTENSIONS = [".js", ".mjs", ".cjs"] as const;
const MODULE_LOADING_OPTIONS = new Set([
  "-r",
  "--require",
  "--import",
  "--loader",
  "--experimental-loader",
]);
const EVAL_OPTIONS = new Set(["-e", "--eval", "-p", "--print"]);
const NON_ENTRY_VALUE_OPTIONS = new Set([
  "--cwd",
  "--workdir",
  "--working-directory",
  "--data",
  "--data-dir",
  "--home",
  "--profile",
  "--config",
  "--settings",
  "--log-dir",
  "--logs-dir",
  "--state-dir",
  "--user-data-dir",
  "--cache-dir",
  "--root",
  "--dir",
  "--directory",
  "--project",
  "--project-dir",
  "--workspace",
  "--transcript",
  "--transcript-dir",
  "--sessions-dir",
]);

function stripWrappingQuotes(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && (trimmed[0] === '"' || trimmed[0] === "'")) {
    const quote = trimmed[0];
    if (trimmed[trimmed.length - 1] === quote) return trimmed.slice(1, -1);
  }
  return trimmed;
}

function normalizeArgumentSegments(value: string): ReadonlyArray<string> {
  return stripWrappingQuotes(value)
    .replaceAll("\\", "/")
    .split("/")
    .map((segment) =>
      segment
        .trim()
        .replace(/^.*[=("'`]/u, "")
        .replace(/[)"'`}\]]+$/u, "")
        .toLowerCase(),
    )
    .filter((segment) => segment.length > 0 && segment !== ".");
}

function isDshExecutable(value: string): boolean {
  const segments = normalizeArgumentSegments(value);
  const basename = segments[segments.length - 1];
  return basename !== undefined && DSH_EXECUTABLES.has(basename);
}

function hasDshPackageSegment(value: string): boolean {
  const segments = normalizeArgumentSegments(value);
  for (const [index, segment] of segments.entries()) {
    if (segment === DSH_PACKAGE) return true;
    if (segment === DSH_SCOPE && segments[index + 1] === DSH_PACKAGE) return true;
  }
  return false;
}

function isDshScopedPackageSpecifier(value: string): boolean {
  const normalized = stripWrappingQuotes(value).replaceAll("\\", "/").toLowerCase();
  return (
    normalized === `${DSH_SCOPE}/${DSH_PACKAGE}` ||
    normalized.startsWith(`${DSH_SCOPE}/${DSH_PACKAGE}/`)
  );
}

function isDshModuleSpecifierValue(value: string): boolean {
  const normalized = stripWrappingQuotes(value).replaceAll("\\", "/").toLowerCase();
  return (
    normalized === DSH_PACKAGE ||
    normalized.startsWith(`${DSH_PACKAGE}/`) ||
    isDshScopedPackageSpecifier(normalized)
  );
}

function isDshModulePath(value: string): boolean {
  const normalized = stripWrappingQuotes(value).toLowerCase();
  return (
    DSH_MODULE_EXTENSIONS.some((extension) => normalized.endsWith(extension)) &&
    hasDshPackageSegment(normalized)
  );
}

function hasDshModuleSpecifier(code: string): boolean {
  return /(?:require(?:\.resolve)?\s*\(\s*|import\s*\(\s*|\bfrom\s+)(["'])(?:[^"']*\/)?(?:@deepseek-ai\/)?dsh-desktop-host(?:\/[^"']*)?\1/iu.test(
    code,
  );
}

function hasDshNodeInvocation(args: ReadonlyArray<string>): boolean {
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!.trim();
    if (argument.length === 0) continue;
    const equals = argument.indexOf("=");
    const name = (equals < 0 ? argument : argument.slice(0, equals)).toLowerCase();
    const inlineValue = equals < 0 ? undefined : stripWrappingQuotes(argument.slice(equals + 1));
    const takeValue = () => {
      if (inlineValue !== undefined) return inlineValue;
      index += 1;
      return args[index] === undefined ? undefined : stripWrappingQuotes(args[index]!);
    };
    if (EVAL_OPTIONS.has(name)) {
      const code = takeValue();
      if (code !== undefined && hasDshModuleSpecifier(code)) return true;
      continue;
    }
    if (MODULE_LOADING_OPTIONS.has(name)) {
      const value = takeValue();
      if (value !== undefined && (isDshModulePath(value) || isDshModuleSpecifierValue(value))) {
        return true;
      }
      continue;
    }
    if (NON_ENTRY_VALUE_OPTIONS.has(name)) {
      if (inlineValue === undefined) index += 1;
      continue;
    }
    if (argument.startsWith("-")) continue;
    if (isDshModulePath(argument) || isDshScopedPackageSpecifier(argument)) return true;
  }
  return false;
}

export function isDshAcpRegistrySettings(
  config: Pick<AcpRegistrySettings, "source" | "commandPath" | "commandArgs">,
): boolean {
  if (config.source !== "local") return false;
  if (isDshExecutable(config.commandPath)) return true;
  return hasDshNodeInvocation(config.commandArgs);
}

export function readEnvironmentValue(
  environment: NodeJS.ProcessEnv,
  name: string,
  platform: NodeJS.Platform,
): string | undefined {
  if (Object.hasOwn(environment, name) && environment[name] !== undefined) return environment[name];
  if (platform !== "win32") return undefined;
  const target = name.toUpperCase();
  for (const key of Object.keys(environment)) {
    if (key.toUpperCase() === target && environment[key] !== undefined) return environment[key];
  }
  return undefined;
}

export const resolveDshHomeLexical = Effect.fn("dshIdentity.resolveDshHomeLexical")(function* (
  environment: NodeJS.ProcessEnv,
) {
  const path = yield* Path.Path;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  const platform = yield* HostProcess.Platform;
  const configured = readEnvironmentValue(environment, DSH_HOME_ENV, platform)?.trim();
  const envHomeName = platform === "win32" ? "USERPROFILE" : "HOME";
  const envHome = readEnvironmentValue(environment, envHomeName, platform)?.trim();
  let resolvedHome: string;
  if (configured) {
    if (configured === "~") {
      resolvedHome = homeDirectory;
    } else if (configured.startsWith("~/") || configured.startsWith("~\\")) {
      const remainder = configured.slice(2);
      resolvedHome = remainder
        ? path.join(homeDirectory, ...remainder.split(/[\\/]/).filter(Boolean))
        : homeDirectory;
    } else {
      resolvedHome = configured;
    }
  } else {
    resolvedHome = path.join(envHome || homeDirectory, ".dsh");
  }
  return path.resolve(resolvedHome);
});

export const resolveDshHome = Effect.fn("dshIdentity.resolveDshHome")(function* (
  environment: NodeJS.ProcessEnv,
) {
  const lexical = yield* resolveDshHomeLexical(environment);
  const fileSystem = yield* FileSystem.FileSystem;
  const canonical = yield* fileSystem.realPath(lexical).pipe(Effect.option);
  return Option.isSome(canonical) ? canonical.value : lexical;
});
