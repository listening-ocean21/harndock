import * as Option from "effect/Option";

declare const __T3CODE_BUILD_DEFAULT_HOME_SUBDIR__: string | undefined;

export type JoinPath = (first: string, ...segments: string[]) => string;

function normalizeConfiguredBaseDir(t3Home: Option.Option<string>): Option.Option<string> {
  if (Option.isNone(t3Home)) {
    return Option.none();
  }
  const trimmed = t3Home.value.trim();
  return trimmed.length > 0 ? Option.some(trimmed) : Option.none();
}

export function resolveDesktopBaseDir(input: {
  readonly homeDirectory: string;
  readonly joinPath: JoinPath;
  readonly t3Home: Option.Option<string>;
}): string {
  return Option.getOrElse(normalizeConfiguredBaseDir(input.t3Home), () => {
    const configuredSubdir =
      typeof __T3CODE_BUILD_DEFAULT_HOME_SUBDIR__ === "string"
        ? __T3CODE_BUILD_DEFAULT_HOME_SUBDIR__.trim()
        : "";
    if (configuredSubdir.length > 0) {
      return input.joinPath(
        input.homeDirectory,
        ...configuredSubdir.split(/[\\/]+/).filter(Boolean),
      );
    }
    return input.joinPath(input.homeDirectory, ".t3");
  });
}

export function resolveDesktopStateDir(input: {
  readonly baseDir: string;
  readonly isDevelopment: boolean;
  readonly joinPath: JoinPath;
  readonly t3Home: Option.Option<string>;
}): string {
  const useDevSubdir =
    input.isDevelopment && Option.isNone(normalizeConfiguredBaseDir(input.t3Home));
  return input.joinPath(input.baseDir, useDevSubdir ? "dev" : "userdata");
}
