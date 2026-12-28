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

let cachedWindowsDshPath: string | null | undefined;

async function probeWindowsDshInstallPath(): Promise<string | null> {
  if (cachedWindowsDshPath !== undefined) return cachedWindowsDshPath;
  try {
    const { execFile } = await import("node:child_process");
    const script = [
      "$candidates = New-Object System.Collections.Generic.List[string]",
      "$regPaths = @('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*')",
      "foreach ($rp in $regPaths) {",
      "  Get-ItemProperty $rp -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -match 'DeepSeek\\s*Harness' } | ForEach-Object {",
      "    if ($_.InstallLocation) { $candidates.Add($_.InstallLocation) }",
      "    if ($_.DisplayIcon) { $p = ($_.DisplayIcon -split ',')[0].Trim('\"'); if ($p) { $candidates.Add((Split-Path $p -Parent)) } }",
      "  }",
      "}",
      "$lnkDirs = @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('CommonPrograms'), [Environment]::GetFolderPath('Desktop'))",
      "$shell = New-Object -ComObject WScript.Shell",
      "foreach ($d in $lnkDirs) {",
      "  if ($d -and (Test-Path $d)) {",
      "    Get-ChildItem -Path $d -Filter '*DeepSeek Harness*.lnk' -Recurse -Depth 2 -ErrorAction SilentlyContinue | ForEach-Object {",
      "      try { $t = $shell.CreateShortcut($_.FullName).TargetPath; if ($t) { $candidates.Add((Split-Path $t -Parent)) } } catch {}",
      "    }",
      "  }",
      "}",
      "foreach ($root in ($candidates | Select-Object -Unique)) {",
      "  foreach ($rel in @('resources\\runtime\\cli\\bin\\dsh.cmd','resources\\runtime\\cli\\bin\\dsh.exe','dsh.cmd','dsh.exe')) {",
      "    $full = Join-Path $root $rel",
      "    if (Test-Path -LiteralPath $full) { Write-Output $full; exit 0 }",
      "  }",
      "}",
    ].join("\n");
    const found = await new Promise<string | null>((resolve) => {
      execFile(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script],
        { timeout: 3_500, windowsHide: true },
        (error, stdout) => {
          if (error) {
            resolve(null);
            return;
          }
          const line = stdout
            .split(/\r?\n/u)
            .map((entry) => entry.trim())
            .find((entry) => entry.length > 0);
          resolve(line ?? null);
        },
      );
    });
    cachedWindowsDshPath = found;
    return found;
  } catch {
    cachedWindowsDshPath = null;
    return null;
  }
}

export const discoverDshExecutable = Effect.fn("dshIdentity.discoverDshExecutable")(
  function* (input: {
    readonly environment: NodeJS.ProcessEnv;
    readonly fileSystem: FileSystem.FileSystem;
    readonly path: Path.Path;
    readonly platform: NodeJS.Platform;
    readonly homeDirectory: string;
  }) {
    const { environment, fileSystem, path, platform, homeDirectory } = input;

    const staticCandidates: string[] = [];
    if (platform === "win32") {
      const localAppData = readEnvironmentValue(environment, "LOCALAPPDATA", platform)?.trim();
      const programFiles = readEnvironmentValue(environment, "ProgramFiles", platform)?.trim();
      const programFilesX86 = readEnvironmentValue(
        environment,
        "ProgramFiles(x86)",
        platform,
      )?.trim();
      for (const base of [
        localAppData ? path.join(localAppData, "Programs", "DeepSeek Harness") : null,
        localAppData ? path.join(localAppData, "DeepSeek Harness") : null,
        programFiles ? path.join(programFiles, "DeepSeek Harness") : null,
        programFilesX86 ? path.join(programFilesX86, "DeepSeek Harness") : null,
      ]) {
        if (!base) continue;
        staticCandidates.push(
          path.join(base, "resources", "runtime", "cli", "bin", "dsh.cmd"),
          path.join(base, "resources", "runtime", "cli", "bin", "dsh.exe"),
        );
      }
    } else if (platform === "darwin") {
      staticCandidates.push(
        "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh",
        path.join(
          homeDirectory,
          "Applications",
          "DeepSeek Harness.app",
          "Contents",
          "Resources",
          "runtime",
          "cli",
          "bin",
          "dsh",
        ),
      );
    } else {
      staticCandidates.push(
        path.join(homeDirectory, ".local", "bin", "dsh"),
        "/usr/local/bin/dsh",
        "/opt/DeepSeek Harness/resources/runtime/cli/bin/dsh",
      );
    }

    for (const candidate of staticCandidates) {
      const stat = yield* fileSystem.stat(candidate).pipe(Effect.option);
      if (Option.isSome(stat) && stat.value.type === "File") {
        return candidate;
      }
    }

    if (platform === "win32") {
      const discovered = yield* Effect.promise(() => probeWindowsDshInstallPath());
      if (discovered) {
        const stat = yield* fileSystem.stat(discovered).pipe(Effect.option);
        if (Option.isSome(stat) && stat.value.type === "File") {
          return discovered;
        }
      }
    }

    return undefined;
  },
);

export const resolveDshHome = Effect.fn("dshIdentity.resolveDshHome")(function* (
  environment: NodeJS.ProcessEnv,
) {
  const lexical = yield* resolveDshHomeLexical(environment);
  const fileSystem = yield* FileSystem.FileSystem;
  const canonical = yield* fileSystem.realPath(lexical).pipe(Effect.option);
  return Option.isSome(canonical) ? canonical.value : lexical;
});
