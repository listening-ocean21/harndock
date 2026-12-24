import { bytesToHex } from "@noble/hashes/utils";
import { sha256 } from "@noble/hashes/sha2";
import type {
  ServerProviderUsageBalance,
  ServerProviderUsageBalanceFailure,
  ServerProviderUsageLimits,
} from "@t3tools/contracts/providerUsageLimits";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ByteSize from "effect/ByteSize";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { isScalar, parseDocument } from "yaml";

import { DSH_API_KEY_ENV, readEnvironmentValue, resolveDshHomeLexical } from "./dshIdentity.ts";

const MAX_CREDENTIAL_FILE_BYTES = 64 * 1024;
const MAX_RESPONSE_BYTES = 256 * 1024;
const BALANCE_URL = "https://api.deepseek.com/user/balance";
const BALANCE_REQUEST_TIMEOUT = "10 seconds";
const BEARER_TOKEN = /^[A-Za-z0-9._~+\-/]+=*$/;
const DECIMAL_AMOUNT = /^-?\d+(?:\.\d+)?$/;

const NO_REDIRECT_REQUEST_INIT: RequestInit = { redirect: "error" };
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });
const BODY_TOO_LARGE = Symbol("DshBalanceBodyTooLarge");

export type DshUsageLimitsEnv = FileSystem.FileSystem | Path.Path | HttpClient.HttpClient;

type CredentialFileOutcome =
  | { readonly kind: "absent" }
  | { readonly kind: "invalid" }
  | { readonly kind: "text"; readonly text: string };

type CredentialResolution =
  | { readonly kind: "missing" }
  | { readonly kind: "invalid" }
  | { readonly kind: "valid"; readonly apiKey: string; readonly fingerprint: string };

type BalanceAttemptOutcome =
  | {
      readonly kind: "success";
      readonly totalBalance: string;
      readonly toppedUpBalance: string | null;
      readonly grantedBalance: string | null;
    }
  | { readonly kind: "failure"; readonly failure: "requestFailed" | "invalidResponse" };

interface StoredSuccess {
  readonly fingerprint: string;
  readonly totalBalance: string;
  readonly toppedUpBalance: string | null;
  readonly grantedBalance: string | null;
  readonly updatedAt: string;
}

interface CredentialFileSnapshot {
  readonly type: FileSystem.File.Type;
  readonly dev: string;
  readonly ino: string | null;
  readonly birthtimeMs: number | null;
  readonly mtimeMs: number;
  readonly size: bigint;
}

export interface DshUsageLimitsProbe {
  readonly check: Effect.Effect<ServerProviderUsageLimits>;
  readonly dispose: Effect.Effect<void>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function platformErrorTag(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("reason" in error)) return undefined;
  const reason = (error as { readonly reason?: unknown }).reason;
  if (typeof reason !== "object" || reason === null || !("_tag" in reason)) return undefined;
  const tag = (reason as { readonly _tag?: unknown })._tag;
  return typeof tag === "string" ? tag : undefined;
}

function credentialFileSnapshot(info: FileSystem.File.Info): CredentialFileSnapshot {
  const ino = Option.getOrUndefined(info.ino);
  const birthtime = Option.getOrUndefined(info.birthtime);
  const mtime = Option.getOrUndefined(info.mtime);
  return {
    type: info.type,
    dev: info.dev.toString(),
    ino: ino === undefined ? null : ino.toString(),
    birthtimeMs: birthtime === undefined ? null : birthtime.getTime(),
    mtimeMs: mtime === undefined ? 0 : mtime.getTime(),
    size: ByteSize.toBigInt(info.size),
  };
}

function sameCredentialFileSnapshot(
  left: CredentialFileSnapshot,
  right: CredentialFileSnapshot,
): boolean {
  return (
    left.type === "File" &&
    right.type === "File" &&
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.birthtimeMs === right.birthtimeMs &&
    left.mtimeMs === right.mtimeMs &&
    left.size === right.size
  );
}

function credentialFingerprint(apiKey: string): string {
  return bytesToHex(sha256(textEncoder.encode(`dsh-deepseek-official\u0000${apiKey}`)));
}

function parseTokenValue(value: unknown, blankKind: "missing" | "invalid"): CredentialResolution {
  if (typeof value !== "string") return { kind: "invalid" };
  const apiKey = value.trim();
  if (apiKey.length === 0) return { kind: blankKind };
  if (apiKey.length > 4096 || !BEARER_TOKEN.test(apiKey)) return { kind: "invalid" };
  return { kind: "valid", apiKey, fingerprint: credentialFingerprint(apiKey) };
}

function parseCredentialYaml(text: string): CredentialResolution | { readonly kind: "fallback" } {
  try {
    const parseOptions = { prettyErrors: true, uniqueKeys: true, maxAliasCount: 20 } as const;
    const document = parseDocument(text, parseOptions);
    if (document.errors.length > 0) return { kind: "invalid" };
    const parsed: unknown = document.toJS({ maxAliasCount: 20 });
    if (!isPlainObject(parsed) || parsed.version !== 1 || !isPlainObject(parsed.refs)) {
      return { kind: "invalid" };
    }
    if (!Object.hasOwn(parsed.refs, DSH_API_KEY_ENV)) return { kind: "fallback" };
    const targetNode = document.getIn(["refs", DSH_API_KEY_ENV], true);
    if (
      !isScalar(targetNode) ||
      (targetNode.tag !== undefined && targetNode.tag !== "tag:yaml.org,2002:str")
    ) {
      return { kind: "invalid" };
    }
    return parseTokenValue(parsed.refs[DSH_API_KEY_ENV], "invalid");
  } catch {
    return { kind: "invalid" };
  }
}

function readCredentialFile(
  fileSystem: FileSystem.FileSystem,
  credentialPath: string,
  platform: NodeJS.Platform,
): Effect.Effect<CredentialFileOutcome> {
  return Effect.scoped(
    Effect.gen(function* () {
      const pathInfoResult = yield* fileSystem.lstat(credentialPath).pipe(Effect.result);
      if (Result.isFailure(pathInfoResult)) {
        return platformErrorTag(pathInfoResult.failure) === "NotFound"
          ? ({ kind: "absent" } as const)
          : ({ kind: "invalid" } as const);
      }
      const pathSnapshot = credentialFileSnapshot(pathInfoResult.success);
      if (pathSnapshot.type !== "File" || pathSnapshot.size > BigInt(MAX_CREDENTIAL_FILE_BYTES)) {
        return { kind: "invalid" } as const;
      }
      const openResult = yield* fileSystem
        .open(credentialPath, {
          flag: "r",
          ...(platform === "win32" ? {} : { noFollow: true }),
        })
        .pipe(Effect.result);
      if (Result.isFailure(openResult)) return { kind: "invalid" } as const;
      const file = openResult.success;
      const openedStatResult = yield* file.stat.pipe(Effect.result);
      if (Result.isFailure(openedStatResult)) return { kind: "invalid" } as const;
      const openedSnapshot = credentialFileSnapshot(openedStatResult.success);
      if (
        !sameCredentialFileSnapshot(openedSnapshot, pathSnapshot) ||
        openedSnapshot.size > BigInt(MAX_CREDENTIAL_FILE_BYTES)
      ) {
        return { kind: "invalid" } as const;
      }

      const chunks: Uint8Array[] = [];
      let total = 0;
      while (total <= MAX_CREDENTIAL_FILE_BYTES) {
        const wanted = Math.min(16 * 1024, MAX_CREDENTIAL_FILE_BYTES + 1 - total);
        if (wanted <= 0) break;
        const buffer = new Uint8Array(wanted);
        const readResult = yield* file
          .read(buffer, { position: BigInt(total) })
          .pipe(Effect.result);
        if (Result.isFailure(readResult)) return { kind: "invalid" } as const;
        if (readResult.success <= 0) break;
        total += readResult.success;
        if (total > MAX_CREDENTIAL_FILE_BYTES) return { kind: "invalid" } as const;
        chunks.push(buffer.subarray(0, readResult.success));
        yield* Effect.yieldNow;
      }

      const endStatResult = yield* file.stat.pipe(Effect.result);
      if (Result.isFailure(endStatResult)) return { kind: "invalid" } as const;
      const endSnapshot = credentialFileSnapshot(endStatResult.success);
      if (!sameCredentialFileSnapshot(endSnapshot, openedSnapshot)) {
        return { kind: "invalid" } as const;
      }
      const endPathResult = yield* fileSystem.lstat(credentialPath).pipe(Effect.result);
      if (Result.isFailure(endPathResult)) return { kind: "invalid" } as const;
      const endPathSnapshot = credentialFileSnapshot(endPathResult.success);
      if (!sameCredentialFileSnapshot(endPathSnapshot, openedSnapshot)) {
        return { kind: "invalid" } as const;
      }
      if (total === 0) return { kind: "absent" } as const;
      const bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      let text: string;
      try {
        text = textDecoder.decode(bytes);
      } catch {
        return { kind: "invalid" } as const;
      }
      return text.trim().length === 0
        ? ({ kind: "absent" } as const)
        : ({ kind: "text", text } as const);
    }).pipe(Effect.catch(() => Effect.succeed({ kind: "invalid" } as const))),
  );
}

function resolveCredential(
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  dshHome: string,
  environment: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): Effect.Effect<CredentialResolution> {
  return Effect.gen(function* () {
    const fileOutcome = yield* readCredentialFile(
      fileSystem,
      path.join(dshHome, ".credentials.yaml"),
      platform,
    );
    if (fileOutcome.kind === "invalid") return { kind: "invalid" } as const;
    if (fileOutcome.kind === "text") {
      const parsed = parseCredentialYaml(fileOutcome.text);
      if (parsed.kind !== "fallback") return parsed;
    }
    const environmentValue = readEnvironmentValue(environment, DSH_API_KEY_ENV, platform);
    if (environmentValue === undefined) return { kind: "missing" } as const;
    return parseTokenValue(environmentValue, "missing");
  });
}

function failedBalance(
  failure: ServerProviderUsageBalanceFailure,
  lastAttemptAt: string,
): ServerProviderUsageBalance {
  return {
    source: "deepseekApiKey",
    currency: "CNY",
    status: "unavailable",
    totalBalance: null,
    toppedUpBalance: null,
    grantedBalance: null,
    updatedAt: null,
    lastAttemptAt,
    failure,
  };
}

function limitsWithBalance(
  checkedAt: string,
  balance: ServerProviderUsageBalance,
  needsUsageAccess = false,
): ServerProviderUsageLimits {
  return {
    checkedAt,
    windows: [],
    ...(needsUsageAccess ? { needsUsageAccess: true as const } : {}),
    balance,
  };
}

export const makeDshUsageLimitsProbe = Effect.fn("DshUsageLimitsProbe.make")(function* (input: {
  readonly environment: NodeJS.ProcessEnv;
  readonly usageAccess: Effect.Effect<boolean>;
}): Effect.fn.Return<DshUsageLimitsProbe, never, DshUsageLimitsEnv> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const lexicalDshHome = yield* resolveDshHomeLexical(input.environment);
  const client = yield* HttpClient.HttpClient;
  const lock = yield* Semaphore.make(1);

  let resolvedDshHome: string | null = null;
  let authorizationEpoch = 0;
  let attemptSeq = 0;
  let activeAbortController: AbortController | null = null;
  let lastSuccess: StoredSuccess | null = null;

  const resolveHome = () => {
    if (resolvedDshHome !== null) return Effect.succeed(resolvedDshHome);
    return fileSystem.realPath(lexicalDshHome).pipe(
      Effect.option,
      Effect.map((canonical) => {
        const home = Option.getOrUndefined(canonical) ?? lexicalDshHome;
        resolvedDshHome = home;
        return home;
      }),
    );
  };

  const revoke = () => {
    authorizationEpoch += 1;
    attemptSeq += 1;
    lastSuccess = null;
    const active = activeAbortController;
    activeAbortController = null;
    active?.abort();
  };

  const currentTime = Effect.map(DateTime.now, DateTime.formatIso);
  const unauthorizedResult = Effect.gen(function* () {
    const now = yield* currentTime;
    return limitsWithBalance(now, failedBalance("usageAccessRequired", now), true);
  });

  const makeAbortEffect = (controller: AbortController) =>
    Effect.callback<"aborted">((resume) => {
      const onAbort = () => resume(Effect.succeed("aborted" as const));
      if (controller.signal.aborted) {
        onAbort();
        return;
      }
      controller.signal.addEventListener("abort", onAbort, { once: true });
      return Effect.sync(() => controller.signal.removeEventListener("abort", onAbort));
    });

  const parseBalanceResponse = (bytes: Uint8Array): BalanceAttemptOutcome => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(textDecoder.decode(bytes));
    } catch {
      return { kind: "failure", failure: "invalidResponse" };
    }
    if (!isPlainObject(parsed) || typeof parsed.is_available !== "boolean") {
      return { kind: "failure", failure: "invalidResponse" };
    }
    if (!Array.isArray(parsed.balance_infos)) {
      return { kind: "failure", failure: "invalidResponse" };
    }
    const cny = parsed.balance_infos.find(
      (entry): entry is Record<string, unknown> => isPlainObject(entry) && entry.currency === "CNY",
    );
    if (cny === undefined || typeof cny.total_balance !== "string") {
      return { kind: "failure", failure: "invalidResponse" };
    }
    const validAmount = (value: unknown): value is string =>
      typeof value === "string" && value.length <= 64 && DECIMAL_AMOUNT.exec(value)?.[0] === value;
    if (!validAmount(cny.total_balance)) {
      return { kind: "failure", failure: "invalidResponse" };
    }
    const optionalAmount = (
      key: "granted_balance" | "topped_up_balance",
    ): string | null | false => {
      if (!Object.hasOwn(cny, key)) return null;
      const value = cny[key];
      return validAmount(value) ? value : false;
    };
    const grantedBalance = optionalAmount("granted_balance");
    const toppedUpBalance = optionalAmount("topped_up_balance");
    if (grantedBalance === false || toppedUpBalance === false) {
      return { kind: "failure", failure: "invalidResponse" };
    }
    return {
      kind: "success",
      totalBalance: cny.total_balance,
      toppedUpBalance,
      grantedBalance,
    };
  };

  const readBalance = (
    apiKey: string,
    abortEffect: Effect.Effect<"aborted">,
  ): Effect.Effect<BalanceAttemptOutcome | "aborted"> =>
    Effect.gen(function* () {
      const request = HttpClientRequest.get(BALANCE_URL).pipe(
        HttpClientRequest.bearerToken(apiKey),
      );
      const exchange = Effect.scoped(
        Effect.gen(function* () {
          const response: HttpClientResponse.HttpClientResponse =
            yield* HttpClient.withScope(client).execute(request);
          if (response.status < 200 || response.status >= 300) {
            return { kind: "failure", failure: "requestFailed" } as const;
          }
          const chunks: Uint8Array[] = [];
          let total = 0;
          const body = yield* Stream.runForEach(response.stream, (chunk) =>
            total + chunk.byteLength > MAX_RESPONSE_BYTES
              ? Effect.fail(BODY_TOO_LARGE)
              : Effect.sync(() => {
                  chunks.push(chunk);
                  total += chunk.byteLength;
                }),
          ).pipe(Effect.result);
          if (Result.isFailure(body)) {
            return body.failure === BODY_TOO_LARGE
              ? ({ kind: "failure", failure: "invalidResponse" } as const)
              : ({ kind: "failure", failure: "requestFailed" } as const);
          }
          const bytes = new Uint8Array(total);
          let offset = 0;
          for (const chunk of chunks) {
            bytes.set(chunk, offset);
            offset += chunk.byteLength;
          }
          return parseBalanceResponse(bytes);
        }),
      ).pipe(
        Effect.provideService(FetchHttpClient.RequestInit, NO_REDIRECT_REQUEST_INIT),
        Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.catch(() => Effect.succeed({ kind: "failure", failure: "requestFailed" } as const)),
        Effect.timeoutOrElse({
          duration: BALANCE_REQUEST_TIMEOUT,
          orElse: () => Effect.succeed({ kind: "failure", failure: "requestFailed" } as const),
        }),
      );
      const result = yield* Effect.raceFirst(
        exchange.pipe(Effect.map((outcome) => ({ kind: "outcome" as const, outcome }))),
        abortEffect.pipe(Effect.map(() => ({ kind: "aborted" as const }))),
      );
      return result.kind === "aborted" ? "aborted" : result.outcome;
    });

  const check = Effect.fn("DshUsageLimitsProbe.check")(function* () {
    const initiallyAllowed = yield* input.usageAccess;
    if (!initiallyAllowed) {
      yield* Effect.sync(revoke);
      return yield* unauthorizedResult;
    }
    const entryEpoch = authorizationEpoch;

    return yield* lock.withPermit(
      Effect.gen(function* () {
        const allowedAtStart = yield* input.usageAccess;
        if (!allowedAtStart) {
          yield* Effect.sync(revoke);
          return yield* unauthorizedResult;
        }
        if (authorizationEpoch !== entryEpoch) return yield* unauthorizedResult;

        const dshHome = yield* resolveHome();
        const allowedAfterHome = yield* input.usageAccess;
        if (!allowedAfterHome) {
          yield* Effect.sync(revoke);
          return yield* unauthorizedResult;
        }
        if (authorizationEpoch !== entryEpoch) return yield* unauthorizedResult;

        const credential = yield* resolveCredential(
          fileSystem,
          path,
          dshHome,
          input.environment,
          platform,
        );
        const allowedAfterCredential = yield* input.usageAccess;
        if (!allowedAfterCredential) {
          yield* Effect.sync(revoke);
          return yield* unauthorizedResult;
        }
        if (authorizationEpoch !== entryEpoch) return yield* unauthorizedResult;
        if (credential.kind !== "valid") {
          lastSuccess = null;
          const now = yield* currentTime;
          return limitsWithBalance(
            now,
            failedBalance(
              credential.kind === "missing" ? "credentialMissing" : "credentialInvalid",
              now,
            ),
          );
        }

        const allowedBeforeRequest = yield* input.usageAccess;
        if (!allowedBeforeRequest) {
          yield* Effect.sync(revoke);
          return yield* unauthorizedResult;
        }
        if (authorizationEpoch !== entryEpoch) return yield* unauthorizedResult;

        const attempt = ++attemptSeq;
        const capturedEpoch = authorizationEpoch;
        // oxlint-disable-next-line effecttsgo/abort-controller-in-effect -- revoking usage access must interrupt a request already in flight before the next poll.
        const controller = new AbortController();
        activeAbortController = controller;
        const outcome = yield* readBalance(credential.apiKey, makeAbortEffect(controller)).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (activeAbortController === controller) activeAbortController = null;
            }),
          ),
        );

        const allowedAfterResponse = yield* input.usageAccess;
        if (!allowedAfterResponse) {
          yield* Effect.sync(revoke);
          return yield* unauthorizedResult;
        }
        if (authorizationEpoch !== capturedEpoch || attemptSeq !== attempt) {
          return yield* unauthorizedResult;
        }

        const now = yield* currentTime;
        const currentCredential = yield* resolveCredential(
          fileSystem,
          path,
          dshHome,
          input.environment,
          platform,
        );
        const allowedAfterRecheck = yield* input.usageAccess;
        if (!allowedAfterRecheck) {
          yield* Effect.sync(revoke);
          return yield* unauthorizedResult;
        }
        if (authorizationEpoch !== capturedEpoch || attemptSeq !== attempt) {
          return yield* unauthorizedResult;
        }
        if (currentCredential.kind !== "valid") {
          lastSuccess = null;
          return limitsWithBalance(
            now,
            failedBalance(
              currentCredential.kind === "missing" ? "credentialMissing" : "credentialInvalid",
              now,
            ),
          );
        }
        if (currentCredential.fingerprint !== credential.fingerprint) {
          lastSuccess = null;
          return limitsWithBalance(now, failedBalance("requestFailed", now));
        }
        if (outcome === "aborted") {
          return limitsWithBalance(now, failedBalance("requestFailed", now));
        }
        if (outcome.kind === "success") {
          lastSuccess = {
            fingerprint: credential.fingerprint,
            totalBalance: outcome.totalBalance,
            toppedUpBalance: outcome.toppedUpBalance,
            grantedBalance: outcome.grantedBalance,
            updatedAt: now,
          };
          return limitsWithBalance(now, {
            source: "deepseekApiKey",
            currency: "CNY",
            status: "fresh",
            totalBalance: outcome.totalBalance,
            toppedUpBalance: outcome.toppedUpBalance,
            grantedBalance: outcome.grantedBalance,
            updatedAt: now,
            lastAttemptAt: now,
          });
        }
        if (lastSuccess !== null && lastSuccess.fingerprint === credential.fingerprint) {
          return limitsWithBalance(now, {
            source: "deepseekApiKey",
            currency: "CNY",
            status: "stale",
            totalBalance: lastSuccess.totalBalance,
            toppedUpBalance: lastSuccess.toppedUpBalance,
            grantedBalance: lastSuccess.grantedBalance,
            updatedAt: lastSuccess.updatedAt,
            lastAttemptAt: now,
            failure: outcome.failure,
          });
        }
        lastSuccess = null;
        return limitsWithBalance(now, failedBalance(outcome.failure, now));
      }),
    );
  })();

  return {
    check,
    dispose: Effect.sync(revoke),
  };
});
