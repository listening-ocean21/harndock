import * as NodeServices from "@effect/platform-node/NodeServices";
import type { ServerProviderUsageLimits } from "@t3tools/contracts/providerUsageLimits";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import { FetchHttpClient, HttpClient } from "effect/http";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect, it } from "@effect/vitest";

import { DSH_API_KEY_ENV, DSH_HOME_ENV } from "./dshIdentity.ts";
import { makeDshUsageLimitsProbe, type DshUsageLimitsProbe } from "./dshUsageLimits.ts";

const BASE_TIME = 1_800_000_000_000;
const VALID_KEY = "sk-synthetic.deepseek_key-01=";
const BALANCE_URL = "https://api.deepseek.com/user/balance";
const iso = (ms: number) => new Date(ms).toISOString();

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const balanceBody = (
  overrides: Record<string, unknown> = {},
  infoOverrides: Record<string, unknown> = {},
) => ({
  is_available: true,
  balance_infos: [
    {
      currency: "CNY",
      total_balance: "12.3450",
      granted_balance: "2.00",
      topped_up_balance: "10.3450",
      ...infoOverrides,
    },
  ],
  ...overrides,
});

const mockHttp = (
  handler: (request: HttpClientRequest.HttpClientRequest) => Effect.Effect<Response, never>,
): HttpClient.HttpClient =>
  HttpClient.make((request) =>
    handler(request).pipe(Effect.map((response) => HttpClientResponse.fromWeb(request, response))),
  );

const systemErrorEffect = (tag: PlatformError.SystemErrorTag, method: string, path: string) =>
  Effect.fail(
    PlatformError.systemError({
      _tag: tag,
      module: "DshUsageLimitsTest",
      method,
      pathOrDescriptor: path,
    }),
  );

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

interface ProbeOptions {
  readonly environment: NodeJS.ProcessEnv;
  readonly home: string;
  readonly http?: HttpClient.HttpClient;
  readonly usageAccess?: Effect.Effect<boolean>;
  readonly platform?: NodeJS.Platform;
  readonly fileSystem?: FileSystem.FileSystem;
}

function withProbe<A, E>(
  options: ProbeOptions & { readonly http: HttpClient.HttpClient },
  use: (probe: DshUsageLimitsProbe) => Effect.Effect<A, E, never>,
): Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>;
function withProbe<A, E>(
  options: ProbeOptions,
  use: (probe: DshUsageLimitsProbe) => Effect.Effect<A, E, never>,
): Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | HttpClient.HttpClient>;
function withProbe<A, E>(
  options: ProbeOptions,
  use: (probe: DshUsageLimitsProbe) => Effect.Effect<A, E, never>,
) {
  const effect = Effect.gen(function* () {
    const probe = yield* makeDshUsageLimitsProbe({
      environment: options.environment,
      usageAccess: options.usageAccess ?? Effect.succeed(true),
    });
    return yield* use(probe);
  }).pipe(
    Effect.provideService(HostProcess.HomeDirectory, options.home),
    Effect.provideService(HostProcess.Platform, options.platform ?? process.platform),
    Effect.provideService(HostProcess.Environment, {}),
  );
  const withHttp =
    options.http === undefined
      ? effect
      : Effect.provideService(effect, HttpClient.HttpClient, options.http);
  return options.fileSystem === undefined
    ? withHttp
    : Effect.provideService(withHttp, FileSystem.FileSystem, options.fileSystem);
}

const runSingleCheck = (options: ProbeOptions & { readonly http: HttpClient.HttpClient }) =>
  withProbe(options, (probe) => probe.check);

describe("DSH official DeepSeek balance probe", () => {
  it.effect(
    "prefers version 1 refs and falls back to the environment only when the file is absent, blank, or lacks the ref",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "dsh-limits-yaml-" });
        const credentialPath = path.join(home, ".credentials.yaml");
        const seen: Array<{ readonly url: string; readonly authorization: string | undefined }> =
          [];
        const http = mockHttp((request) =>
          Effect.sync(() => {
            seen.push({ url: request.url, authorization: request.headers.authorization });
            return jsonResponse(balanceBody());
          }),
        );

        yield* fileSystem.writeFileString(
          credentialPath,
          [
            "version: 1",
            "records:",
            "  - ignored",
            "refs:",
            `  ${DSH_API_KEY_ENV}: "  file-token_01=  "`,
            "  OTHER_REF: ignored",
            "unknownTopLevel: ignored",
            "",
          ].join("\n"),
        );
        const fromFile = yield* runSingleCheck({
          home,
          environment: { [DSH_HOME_ENV]: home, [DSH_API_KEY_ENV]: "env-token" },
          http,
        });
        expect(fromFile.balance?.status).toBe("fresh");
        expect(seen[0]).toEqual({
          url: BALANCE_URL,
          authorization: "Bearer file-token_01=",
        });

        for (const [name, content] of [
          ["blank", " \n\t\n"],
          ["missing-ref", "version: 1\nrefs:\n  OTHER_REF: other\n"],
        ] as const) {
          yield* fileSystem.writeFileString(credentialPath, content);
          yield* runSingleCheck({
            home,
            environment: { [DSH_HOME_ENV]: home, [DSH_API_KEY_ENV]: `${name}-token` },
            http,
          });
        }
        yield* fileSystem.remove(credentialPath);
        yield* runSingleCheck({
          home,
          environment: { [DSH_HOME_ENV]: home, [DSH_API_KEY_ENV]: "absent-token" },
          http,
        });
        expect(seen.slice(1).map((entry) => entry.authorization)).toEqual([
          "Bearer blank-token",
          "Bearer missing-ref-token",
          "Bearer absent-token",
        ]);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "treats malformed YAML, non-version-1 structures, and invalid target refs as credentialInvalid without fallback or secret leakage",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "dsh-limits-invalid-yaml-",
        });
        const credentialPath = path.join(home, ".credentials.yaml");
        const secretMarker = "SUPER_SECRET_YAML_MARKER_94721";
        const http = mockHttp(() => Effect.die("HTTP must not be called for invalid credentials"));
        const cases = [
          `version: 1\nrefs:\n  ${DSH_API_KEY_ENV}: [${secretMarker}\n`,
          `version: 2\nrefs:\n  ${DSH_API_KEY_ENV}: token\n`,
          "version: 1\nrefs:\n  - token\n",
          `refs:\n  ${DSH_API_KEY_ENV}: token\n`,
          "version: 1\nrecords: {}\n",
          `version: 1\nrefs:\n  ${DSH_API_KEY_ENV}: 123\n`,
          `version: 1\nrefs:\n  ${DSH_API_KEY_ENV}: "   "\n`,
          `version: 1\nrefs:\n  ${DSH_API_KEY_ENV}: "bad token"\n`,
          `version: 1\nrefs:\n  ${DSH_API_KEY_ENV}: "bad\\u007ftoken"\n`,
          `version: 1\nrefs:\n  ${DSH_API_KEY_ENV}: !custom ${secretMarker}\n`,
        ];

        for (const content of cases) {
          yield* fileSystem.writeFileString(credentialPath, content);
          const limits = yield* runSingleCheck({
            home,
            environment: { [DSH_HOME_ENV]: home, [DSH_API_KEY_ENV]: "fallback-token" },
            http,
          });
          expect(limits.balance).toMatchObject({
            status: "unavailable",
            totalBalance: null,
            failure: "credentialInvalid",
          });
          expect(JSON.stringify(limits)).not.toContain(secretMarker);
          expect(JSON.stringify(limits)).not.toContain("fallback-token");
        }
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "rejects unsafe, oversized, unreadable, or replaced credential files without env fallback",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "dsh-limits-file-" });
        const credentialPath = path.join(home, ".credentials.yaml");
        const http = mockHttp(() => Effect.die("HTTP must not be called for invalid credentials"));
        const environment = {
          [DSH_HOME_ENV]: home,
          [DSH_API_KEY_ENV]: "fallback-token",
        };

        yield* fileSystem.makeDirectory(credentialPath);
        const directoryLimits = yield* runSingleCheck({ home, environment, http });
        expect(directoryLimits.balance?.failure).toBe("credentialInvalid");
        yield* fileSystem.remove(credentialPath);

        yield* fileSystem.writeFileString(credentialPath, "x".repeat(64 * 1024 + 1));
        const oversized = yield* runSingleCheck({ home, environment, http });
        expect(oversized.balance?.failure).toBe("credentialInvalid");

        yield* fileSystem.writeFileString(
          credentialPath,
          `version: 1\nrefs:\n  ${DSH_API_KEY_ENV}: file-token\n`,
        );
        const openFailedFs = wrapFileSystem(fileSystem, {
          open: (target, options) =>
            target === credentialPath
              ? systemErrorEffect("PermissionDenied", "open", target)
              : fileSystem.open(target, options),
        });
        const openFailed = yield* runSingleCheck({
          home,
          environment,
          http,
          fileSystem: openFailedFs,
        });
        expect(openFailed.balance?.failure).toBe("credentialInvalid");

        const lstatDeniedFs = wrapFileSystem(fileSystem, {
          lstat: (target) =>
            target === credentialPath
              ? systemErrorEffect("PermissionDenied", "lstat", target)
              : fileSystem.lstat(target),
        });
        const lstatDenied = yield* runSingleCheck({
          home,
          environment,
          http,
          fileSystem: lstatDeniedFs,
        });
        expect(lstatDenied.balance?.failure).toBe("credentialInvalid");

        const replacedFs = wrapFileSystem(fileSystem, {
          lstat: (target) =>
            target === credentialPath
              ? fileSystem.lstat(target).pipe(
                  Effect.map((info) => ({
                    ...info,
                    ino: Option.some(Option.getOrElse(info.ino, () => 1n) + 1n),
                  })),
                )
              : fileSystem.lstat(target),
        });
        const replaced = yield* runSingleCheck({
          home,
          environment,
          http,
          fileSystem: replacedFs,
        });
        expect(replaced.balance?.failure).toBe("credentialInvalid");

        const symlinkFs = wrapFileSystem(fileSystem, {
          lstat: (target) =>
            target === credentialPath
              ? fileSystem
                  .lstat(target)
                  .pipe(Effect.map((info) => ({ ...info, type: "SymbolicLink" as const })))
              : fileSystem.lstat(target),
        });
        const symlink = yield* runSingleCheck({
          home,
          environment,
          http,
          fileSystem: symlinkFs,
        });
        expect(symlink.balance?.failure).toBe("credentialInvalid");
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "opens credentials without following links on non-Windows platforms and validates the opened stat",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "dsh-limits-nofollow-" });
        const credentialPath = path.join(home, ".credentials.yaml");
        yield* fileSystem.writeFileString(
          credentialPath,
          `version: 1\nrefs:\n  ${DSH_API_KEY_ENV}: token\n`,
        );
        let capturedOptions: unknown;
        const spyFs = wrapFileSystem(fileSystem, {
          open: (target, options) => {
            if (target === credentialPath) capturedOptions = options;
            return fileSystem.open(
              target,
              options?.noFollow === true ? { ...options, noFollow: false } : options,
            );
          },
        });
        const http = mockHttp(() => Effect.succeed(jsonResponse(balanceBody())));
        const limits = yield* runSingleCheck({
          home,
          environment: { [DSH_HOME_ENV]: home },
          http,
          platform: "linux",
          fileSystem: spyFs,
        });
        expect(capturedOptions).toMatchObject({ flag: "r", noFollow: true });
        expect(limits.balance?.status).toBe("fresh");
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "validates ASCII Bearer tokens, trims whitespace, and reads Windows environment names case-insensitively",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "dsh-limits-token-" });
        const seen: Array<string | undefined> = [];
        const http = mockHttp((request) =>
          Effect.sync(() => {
            seen.push(request.headers.authorization);
            return jsonResponse(balanceBody());
          }),
        );
        const validToken = "a".repeat(4096);
        const ok = yield* runSingleCheck({
          home,
          environment: { [DSH_HOME_ENV]: home, [DSH_API_KEY_ENV]: `  ${validToken}  ` },
          http,
          platform: "win32",
        });
        expect(ok.balance?.status).toBe("fresh");
        expect(seen[0]).toBe(`Bearer ${validToken}`);

        const windowsKey = yield* runSingleCheck({
          home,
          environment: { [DSH_HOME_ENV]: home, deepseek_official_api_key: "A-z0._~+/tail==" },
          http,
          platform: "win32",
        });
        expect(windowsKey.balance?.status).toBe("fresh");
        expect(seen[1]).toBe("Bearer A-z0._~+/tail==");

        const invalidTokens = [
          "",
          "   ",
          "a b",
          "a\tb",
          "a\nb",
          "a\u007fb",
          "é-token",
          "=leading",
          "a".repeat(4097),
        ];
        for (const token of invalidTokens) {
          const limits = yield* runSingleCheck({
            home,
            environment: { [DSH_HOME_ENV]: home, [DSH_API_KEY_ENV]: token },
            http,
          });
          expect(limits.balance).toMatchObject({
            status: "unavailable",
            failure: token.trim().length === 0 ? "credentialMissing" : "credentialInvalid",
          });
        }
        expect(seen).toHaveLength(2);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("uses a fixed HTTPS GET, requests redirect:error, and never follows a redirect", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "dsh-limits-fetch-" });
      const seen: Array<{ readonly url: string; readonly init: RequestInit | undefined }> = [];
      const fakeFetch: typeof fetch = (input, init) =>
        Promise.resolve().then(() => {
          const url =
            typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          seen.push({ url, init });
          return jsonResponse(balanceBody());
        });

      const success = yield* withProbe(
        {
          home,
          environment: { [DSH_HOME_ENV]: home, [DSH_API_KEY_ENV]: VALID_KEY },
        },
        (probe) => probe.check,
      ).pipe(
        Effect.provide(FetchHttpClient.layer),
        Effect.provideService(FetchHttpClient.Fetch, fakeFetch),
      );
      expect(success.balance?.status).toBe("fresh");

      const redirectCalls: Array<{
        readonly url: string;
        readonly redirect: RequestInit["redirect"];
      }> = [];
      const redirectFetch: typeof fetch = (input, init) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        redirectCalls.push({ url, redirect: init?.redirect });
        return Promise.resolve(
          new Response(null, {
            status: 302,
            headers: { location: "https://redirect.example/steal" },
          }),
        );
      };
      const redirect = yield* withProbe(
        {
          home,
          environment: { [DSH_HOME_ENV]: home, [DSH_API_KEY_ENV]: VALID_KEY },
        },
        (probe) => probe.check,
      ).pipe(
        Effect.provide(FetchHttpClient.layer),
        Effect.provideService(FetchHttpClient.Fetch, redirectFetch),
      );

      expect(seen).toHaveLength(1);
      const request = seen[0]!;
      expect(request.url).toBe(BALANCE_URL);
      expect(request.init?.method).toBe("GET");
      expect(request.init?.redirect).toBe("error");
      expect(
        (request.init as Record<string, unknown> | undefined)?.rejectUnauthorized,
      ).toBeUndefined();
      expect(request.init?.signal).toBeInstanceOf(AbortSignal);
      expect(new Headers(request.init?.headers).get("authorization")).toBe(`Bearer ${VALID_KEY}`);
      expect(redirectCalls).toEqual([{ url: BALANCE_URL, redirect: "error" }]);
      expect(redirect.balance).toMatchObject({
        status: "unavailable",
        totalBalance: null,
        failure: "requestFailed",
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("maps exact CNY amounts and classifies invalid responses and non-2xx statuses", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "dsh-limits-response-" });
      const environment = { [DSH_HOME_ENV]: home, [DSH_API_KEY_ENV]: VALID_KEY };
      const checkResponse = (response: () => Response) =>
        runSingleCheck({
          home,
          environment,
          http: mockHttp(() => Effect.sync(response)),
        });

      const zero = yield* checkResponse(() =>
        jsonResponse(
          balanceBody(
            { is_available: false },
            { total_balance: "0.00", granted_balance: "0", topped_up_balance: "-0.000" },
          ),
        ),
      );
      expect(zero.balance).toMatchObject({
        status: "fresh",
        currency: "CNY",
        totalBalance: "0.00",
        grantedBalance: "0",
        toppedUpBalance: "-0.000",
      });
      expect(zero.balance?.failure).toBeUndefined();

      const multiCurrency = yield* checkResponse(() =>
        jsonResponse({
          is_available: true,
          balance_infos: [
            { currency: "USD", total_balance: "not-a-number" },
            { currency: "CNY", total_balance: "-12345678901234567890.1234" },
            { currency: "CNY", total_balance: "999" },
          ],
        }),
      );
      expect(multiCurrency.balance).toMatchObject({
        status: "fresh",
        totalBalance: "-12345678901234567890.1234",
        grantedBalance: null,
        toppedUpBalance: null,
      });

      const invalidResponses: Array<() => Response> = [
        () => new Response("not json", { status: 200 }),
        () => new Response(`${JSON.stringify(balanceBody())} trailing`, { status: 200 }),
        () => jsonResponse({ is_available: "true", balance_infos: [] }),
        () => jsonResponse({ is_available: true }),
        () =>
          jsonResponse({
            is_available: true,
            balance_infos: [{ currency: "USD", total_balance: "1" }],
          }),
        () => jsonResponse(balanceBody({}, { total_balance: "1e3" })),
        () => jsonResponse(balanceBody({}, { total_balance: "1." })),
        () => jsonResponse(balanceBody({}, { total_balance: "1".repeat(65) })),
        () => jsonResponse(balanceBody({}, { granted_balance: null })),
        () => jsonResponse(balanceBody({}, { topped_up_balance: "NaN" })),
        () =>
          new Response(`${" ".repeat(256 * 1024 + 1)}${JSON.stringify(balanceBody())}`, {
            status: 200,
          }),
      ];
      for (const response of invalidResponses) {
        const limits = yield* checkResponse(response);
        expect(limits.balance).toMatchObject({
          status: "unavailable",
          totalBalance: null,
          failure: "invalidResponse",
        });
      }

      for (const status of [301, 302, 303, 307, 308, 401, 403, 500]) {
        const limits = yield* checkResponse(() => new Response(null, { status }));
        expect(limits.balance).toMatchObject({
          status: "unavailable",
          totalBalance: null,
          failure: "requestFailed",
        });
      }

      const brokenStream = yield* checkResponse(
        () =>
          new Response(
            new ReadableStream({
              pull(controller) {
                controller.error(new Error("connection reset"));
              },
            }),
            { status: 200 },
          ),
      );
      expect(brokenStream.balance?.failure).toBe("requestFailed");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("bounds the total request and body wait to ten seconds", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "dsh-limits-timeout-" });
      const started = yield* Deferred.make<void>();
      const http = mockHttp(() =>
        Deferred.succeed(started, undefined).pipe(
          Effect.andThen(
            Effect.succeed(
              new Response(
                new ReadableStream({
                  start() {},
                }),
                { status: 200 },
              ),
            ),
          ),
        ),
      );
      const fiber = yield* withProbe(
        {
          home,
          environment: { [DSH_HOME_ENV]: home, [DSH_API_KEY_ENV]: VALID_KEY },
          http,
        },
        (probe) => probe.check,
      ).pipe(Effect.forkChild);
      yield* Deferred.await(started);
      yield* Effect.yieldNow;
      yield* TestClock.adjust("10 seconds");
      const limits = yield* Fiber.join(fiber);
      expect(limits.balance).toMatchObject({
        status: "unavailable",
        failure: "requestFailed",
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "keeps same-key failures as stale and clears the balance on key changes or invalid credentials",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "dsh-limits-stale-" });
        const environment: NodeJS.ProcessEnv = {
          [DSH_HOME_ENV]: home,
          [DSH_API_KEY_ENV]: "token-a",
        };
        let mode: "success" | "failure" = "success";
        const http = mockHttp(() =>
          Effect.sync(() =>
            mode === "success"
              ? jsonResponse(balanceBody())
              : new Response(
                  new ReadableStream({
                    pull(controller) {
                      controller.error(new Error("network down"));
                    },
                  }),
                  { status: 200 },
                ),
          ),
        );

        yield* TestClock.setTime(BASE_TIME);
        yield* withProbe({ home, environment, http }, (probe) =>
          Effect.gen(function* () {
            const fresh = yield* probe.check;
            expect(fresh.balance).toMatchObject({
              status: "fresh",
              totalBalance: "12.3450",
              updatedAt: iso(BASE_TIME),
              lastAttemptAt: iso(BASE_TIME),
            });

            yield* TestClock.setTime(BASE_TIME + 60_000);
            mode = "failure";
            const stale = yield* probe.check;
            expect(stale.balance).toMatchObject({
              status: "stale",
              totalBalance: "12.3450",
              grantedBalance: "2.00",
              toppedUpBalance: "10.3450",
              updatedAt: iso(BASE_TIME),
              lastAttemptAt: iso(BASE_TIME + 60_000),
              failure: "requestFailed",
            });

            yield* TestClock.setTime(BASE_TIME + 120_000);
            mode = "success";
            yield* probe.check;
            yield* TestClock.setTime(BASE_TIME + 180_000);
            environment[DSH_API_KEY_ENV] = "token-b";
            mode = "failure";
            const otherKey = yield* probe.check;
            expect(otherKey.balance).toMatchObject({
              status: "unavailable",
              totalBalance: null,
              grantedBalance: null,
              toppedUpBalance: null,
              updatedAt: null,
              lastAttemptAt: iso(BASE_TIME + 180_000),
              failure: "requestFailed",
            });

            yield* TestClock.setTime(BASE_TIME + 240_000);
            mode = "success";
            const freshAgain = yield* probe.check;
            expect(freshAgain.balance).toMatchObject({
              status: "fresh",
              totalBalance: "12.3450",
              updatedAt: iso(BASE_TIME + 240_000),
            });

            yield* TestClock.setTime(BASE_TIME + 300_000);
            environment[DSH_API_KEY_ENV] = "bad key";
            const invalid = yield* probe.check;
            expect(invalid.balance).toMatchObject({
              status: "unavailable",
              totalBalance: null,
              failure: "credentialInvalid",
            });

            yield* TestClock.setTime(BASE_TIME + 360_000);
            mode = "failure";
            environment[DSH_API_KEY_ENV] = "token-b";
            const afterInvalid = yield* probe.check;
            expect(afterInvalid.balance).toMatchObject({
              status: "unavailable",
              totalBalance: null,
              failure: "requestFailed",
            });

            yield* TestClock.setTime(BASE_TIME + 420_000);
            delete environment[DSH_API_KEY_ENV];
            const missing = yield* probe.check;
            expect(missing.balance).toMatchObject({
              status: "unavailable",
              totalBalance: null,
              failure: "credentialMissing",
            });
          }),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("discards an in-flight success when the active credential rotates", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "dsh-limits-rotate-ok-" });
      const environment: NodeJS.ProcessEnv = {
        [DSH_HOME_ENV]: home,
        [DSH_API_KEY_ENV]: "token-a",
      };
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const seen: string[] = [];
      let calls = 0;
      const http = mockHttp((request) => {
        calls += 1;
        seen.push(request.headers.authorization ?? "");
        if (calls === 1) {
          return Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as(jsonResponse(balanceBody({}, { total_balance: "41.00" }))),
          );
        }
        return Effect.succeed(jsonResponse(balanceBody({}, { total_balance: "22.00" })));
      });

      yield* TestClock.setTime(BASE_TIME);
      yield* withProbe({ home, environment, http }, (probe) =>
        Effect.gen(function* () {
          const pending = yield* probe.check.pipe(Effect.forkChild);
          yield* Deferred.await(started);
          environment[DSH_API_KEY_ENV] = "token-b";
          yield* Deferred.succeed(release, undefined);
          const rotated = yield* Fiber.join(pending);
          expect(rotated.balance).toMatchObject({
            status: "unavailable",
            totalBalance: null,
            toppedUpBalance: null,
            grantedBalance: null,
            updatedAt: null,
            failure: "requestFailed",
          });

          const fresh = yield* probe.check;
          expect(fresh.balance).toMatchObject({
            status: "fresh",
            totalBalance: "22.00",
          });
          expect(seen).toEqual(["Bearer token-a", "Bearer token-b"]);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "clears cached balances when a credential rotates during an in-flight failure or timeout",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const home = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "dsh-limits-rotate-fail-",
        });
        const environment: NodeJS.ProcessEnv = {
          [DSH_HOME_ENV]: home,
          [DSH_API_KEY_ENV]: "token-a",
        };
        const startedFailure = yield* Deferred.make<void>();
        const releaseFailure = yield* Deferred.make<void>();
        const startedTimeout = yield* Deferred.make<void>();
        let mode: "success" | "hold-failure" | "failure" | "timeout" = "success";
        const failureResponse = () =>
          new Response(
            new ReadableStream({
              pull(controller) {
                controller.error(new Error("offline"));
              },
            }),
            { status: 200 },
          );
        const http = mockHttp(() => {
          if (mode === "hold-failure") {
            return Deferred.succeed(startedFailure, undefined).pipe(
              Effect.andThen(Deferred.await(releaseFailure)),
              Effect.as(failureResponse()),
            );
          }
          if (mode === "failure") return Effect.succeed(failureResponse());
          if (mode === "timeout") {
            return Deferred.succeed(startedTimeout, undefined).pipe(
              Effect.as(new Response(new ReadableStream({ start() {} }), { status: 200 })),
            );
          }
          return Effect.succeed(jsonResponse(balanceBody()));
        });

        yield* TestClock.setTime(BASE_TIME);
        yield* withProbe({ home, environment, http }, (probe) =>
          Effect.gen(function* () {
            expect((yield* probe.check).balance?.status).toBe("fresh");

            mode = "hold-failure";
            const pendingFailure = yield* probe.check.pipe(Effect.forkChild);
            yield* Deferred.await(startedFailure);
            environment[DSH_API_KEY_ENV] = "token-b";
            yield* Deferred.succeed(releaseFailure, undefined);
            expect((yield* Fiber.join(pendingFailure)).balance).toMatchObject({
              status: "unavailable",
              totalBalance: null,
              failure: "requestFailed",
            });

            mode = "failure";
            environment[DSH_API_KEY_ENV] = "token-a";
            expect((yield* probe.check).balance).toMatchObject({
              status: "unavailable",
              totalBalance: null,
              failure: "requestFailed",
            });

            mode = "success";
            expect((yield* probe.check).balance?.status).toBe("fresh");
            mode = "timeout";
            const pendingTimeout = yield* probe.check.pipe(Effect.forkChild);
            yield* Deferred.await(startedTimeout);
            environment[DSH_API_KEY_ENV] = "token-b";
            yield* Effect.yieldNow;
            yield* TestClock.adjust("10 seconds");
            expect((yield* Fiber.join(pendingTimeout)).balance).toMatchObject({
              status: "unavailable",
              totalBalance: null,
              failure: "requestFailed",
            });
          }),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("never reads credentials or calls HTTP when usage access is denied", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "dsh-limits-denied-" });
      const credentialPath = path.join(home, ".credentials.yaml");
      yield* fileSystem.writeFileString(
        credentialPath,
        `version: 1\nrefs:\n  ${DSH_API_KEY_ENV}: token\n`,
      );
      let credentialReads = 0;
      const spyFs = wrapFileSystem(fileSystem, {
        lstat: (target) => {
          if (target === credentialPath) credentialReads += 1;
          return fileSystem.lstat(target);
        },
        open: (target, options) => {
          if (target === credentialPath) credentialReads += 1;
          return fileSystem.open(target, options);
        },
      });
      let httpCalls = 0;
      const http = mockHttp(() =>
        Effect.sync(() => {
          httpCalls += 1;
          return jsonResponse(balanceBody());
        }),
      );
      const limits = yield* runSingleCheck({
        home,
        environment: { [DSH_HOME_ENV]: home, [DSH_API_KEY_ENV]: VALID_KEY },
        http,
        fileSystem: spyFs,
        usageAccess: Effect.succeed(false),
      });
      expect(limits).toMatchObject({
        windows: [],
        needsUsageAccess: true,
        balance: {
          status: "unavailable",
          totalBalance: null,
          failure: "usageAccessRequired",
        },
      });
      expect(credentialReads).toBe(0);
      expect(httpCalls).toBe(0);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "rechecks usage access after credential reads and after a response before persisting a balance",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "dsh-limits-auth-" });
        const credentialPath = path.join(home, ".credentials.yaml");
        yield* fileSystem.writeFileString(
          credentialPath,
          `version: 1\nrefs:\n  ${DSH_API_KEY_ENV}: token\n`,
        );

        const allowedDuringCredential = yield* Ref.make(true);
        let credentialReads = 0;
        const revokeOnCredentialFs = wrapFileSystem(fileSystem, {
          lstat: (target) => {
            if (target === credentialPath) credentialReads += 1;
            return fileSystem.lstat(target);
          },
          open: (target, options) => {
            if (target === credentialPath) credentialReads += 1;
            return fileSystem
              .open(target, options)
              .pipe(Effect.tap(() => Ref.set(allowedDuringCredential, false)));
          },
        });
        let deniedHttpCalls = 0;
        const deniedHttp = mockHttp(() =>
          Effect.sync(() => {
            deniedHttpCalls += 1;
            return jsonResponse(balanceBody());
          }),
        );
        const denied = yield* runSingleCheck({
          home,
          environment: { [DSH_HOME_ENV]: home, [DSH_API_KEY_ENV]: VALID_KEY },
          http: deniedHttp,
          fileSystem: revokeOnCredentialFs,
          usageAccess: Ref.get(allowedDuringCredential),
        });
        expect(denied.needsUsageAccess).toBe(true);
        expect(denied.balance?.failure).toBe("usageAccessRequired");
        expect(credentialReads).toBeGreaterThan(0);
        expect(deniedHttpCalls).toBe(0);

        const allowedOnResponse = yield* Ref.make(true);
        let mode: "revokeOnSuccess" | "fail" = "revokeOnSuccess";
        let responseHttpCalls = 0;
        const responseHttp = mockHttp(() =>
          Effect.gen(function* () {
            responseHttpCalls += 1;
            if (mode === "revokeOnSuccess") {
              yield* Ref.set(allowedOnResponse, false);
              return jsonResponse(balanceBody());
            }
            return new Response(
              new ReadableStream({
                pull(controller) {
                  controller.error(new Error("offline"));
                },
              }),
              { status: 200 },
            );
          }),
        );
        yield* withProbe(
          {
            home,
            environment: { [DSH_HOME_ENV]: home, [DSH_API_KEY_ENV]: VALID_KEY },
            http: responseHttp,
            usageAccess: Ref.get(allowedOnResponse),
          },
          (probe) =>
            Effect.gen(function* () {
              const revoked = yield* probe.check;
              expect(revoked).toMatchObject({
                needsUsageAccess: true,
                balance: { status: "unavailable", failure: "usageAccessRequired" },
              });
              yield* Ref.set(allowedOnResponse, true);
              mode = "fail";
              const afterReauth = yield* probe.check;
              expect(afterReauth.balance).toMatchObject({
                status: "unavailable",
                totalBalance: null,
                failure: "requestFailed",
              });
              expect(responseHttpCalls).toBe(2);
            }),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "aborts revoked in-flight work, blocks queued fetches, serializes checks, and clears state on dispose",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const home = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "dsh-limits-concurrency-",
        });
        const environment = { [DSH_HOME_ENV]: home, [DSH_API_KEY_ENV]: VALID_KEY };

        const allowed = yield* Ref.make(true);
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        let calls = 0;
        let active = 0;
        let maxActive = 0;
        let aborted = false;
        const mode: { value: "hold" | "fail" } = { value: "hold" };
        const http = mockHttp(() => {
          const call = ++calls;
          active += 1;
          maxActive = Math.max(maxActive, active);
          const finish = Effect.sync(() => {
            active -= 1;
            return mode.value === "fail"
              ? new Response(
                  new ReadableStream({
                    pull(controller) {
                      controller.error(new Error("offline"));
                    },
                  }),
                  { status: 200 },
                )
              : jsonResponse(balanceBody());
          });
          return call === 1
            ? Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Deferred.await(release)),
                Effect.andThen(finish),
                Effect.onInterrupt(() =>
                  Effect.sync(() => {
                    aborted = true;
                    active -= 1;
                  }),
                ),
              )
            : finish;
        });

        yield* withProbe({ home, environment, http, usageAccess: Ref.get(allowed) }, (probe) =>
          Effect.gen(function* () {
            const first = yield* probe.check.pipe(Effect.forkChild);
            yield* Deferred.await(started);
            const queued = yield* probe.check.pipe(Effect.forkChild);
            yield* Effect.yieldNow;
            expect(calls).toBe(1);
            yield* Ref.set(allowed, false);
            const revoked = yield* probe.check;
            expect(revoked.needsUsageAccess).toBe(true);
            const firstResult = yield* Fiber.join(first);
            const queuedResult = yield* Fiber.join(queued);
            expect(firstResult.needsUsageAccess).toBe(true);
            expect(queuedResult.needsUsageAccess).toBe(true);
            expect(calls).toBe(1);
            expect(maxActive).toBe(1);
            expect(aborted).toBe(true);
            yield* Deferred.succeed(release, undefined);

            yield* Ref.set(allowed, true);
            mode.value = "fail";
            const afterReauth = yield* probe.check;
            expect(afterReauth.balance).toMatchObject({
              status: "unavailable",
              totalBalance: null,
              failure: "requestFailed",
            });
            expect(calls).toBe(2);
          }),
        );

        const serialStarted = yield* Deferred.make<void>();
        const serialRelease = yield* Deferred.make<void>();
        let serialCalls = 0;
        let serialActive = 0;
        let serialMaxActive = 0;
        const serialHttp = mockHttp(() => {
          const call = ++serialCalls;
          serialActive += 1;
          serialMaxActive = Math.max(serialMaxActive, serialActive);
          const finish = Effect.sync(() => {
            serialActive -= 1;
            return jsonResponse(balanceBody());
          });
          return call === 1
            ? Deferred.succeed(serialStarted, undefined).pipe(
                Effect.andThen(Deferred.await(serialRelease)),
                Effect.andThen(finish),
              )
            : finish;
        });
        yield* withProbe(
          { home, environment, http: serialHttp, usageAccess: Effect.succeed(true) },
          (probe) =>
            Effect.gen(function* () {
              const first = yield* probe.check.pipe(Effect.forkChild);
              yield* Deferred.await(serialStarted);
              const second = yield* probe.check.pipe(Effect.forkChild);
              yield* Effect.yieldNow;
              expect(serialCalls).toBe(1);
              yield* Deferred.succeed(serialRelease, undefined);
              const firstResult = yield* Fiber.join(first);
              const secondResult = yield* Fiber.join(second);
              expect(firstResult.balance?.status).toBe("fresh");
              expect(secondResult.balance?.status).toBe("fresh");
              expect(serialCalls).toBe(2);
              expect(serialMaxActive).toBe(1);
            }),
        );

        const disposeStarted = yield* Deferred.make<void>();
        const disposeAborted = yield* Ref.make(false);
        const disposeHttp = mockHttp(() =>
          Deferred.succeed(disposeStarted, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Ref.set(disposeAborted, true)),
          ),
        );
        yield* withProbe(
          { home, environment, http: disposeHttp, usageAccess: Effect.succeed(true) },
          (probe) =>
            Effect.gen(function* () {
              const inFlight = yield* probe.check.pipe(Effect.forkChild);
              yield* Deferred.await(disposeStarted);
              yield* probe.dispose;
              const result = yield* Fiber.join(inFlight);
              expect(result).toMatchObject({
                needsUsageAccess: true,
                balance: { status: "unavailable", failure: "usageAccessRequired" },
              });
              expect(yield* Ref.get(disposeAborted)).toBe(true);
            }),
        );

        let lastSuccessCalls = 0;
        const lastSuccessHttp = mockHttp(() =>
          Effect.sync(() => {
            lastSuccessCalls += 1;
            return lastSuccessCalls === 1
              ? jsonResponse(balanceBody())
              : new Response(
                  new ReadableStream({
                    pull(controller) {
                      controller.error(new Error("offline"));
                    },
                  }),
                  { status: 200 },
                );
          }),
        );
        yield* withProbe(
          { home, environment, http: lastSuccessHttp, usageAccess: Effect.succeed(true) },
          (probe) =>
            Effect.gen(function* () {
              expect((yield* probe.check).balance?.status).toBe("fresh");
              yield* probe.dispose;
              const afterDispose = yield* probe.check;
              expect(afterDispose.balance).toMatchObject({
                status: "unavailable",
                totalBalance: null,
                failure: "requestFailed",
              });
            }),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps shared-key probe instances independently serialized and isolated", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const home = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "dsh-limits-shared-key-",
      });
      const environment = { [DSH_HOME_ENV]: home, [DSH_API_KEY_ENV]: VALID_KEY };
      const firstStarted = yield* Deferred.make<void>();
      const releaseFirst = yield* Deferred.make<void>();
      let calls = 0;
      let active = 0;
      let maxActive = 0;
      const http = mockHttp(() => {
        const call = ++calls;
        active += 1;
        maxActive = Math.max(maxActive, active);
        if (call === 1) {
          return Deferred.succeed(firstStarted, undefined).pipe(
            Effect.andThen(Deferred.await(releaseFirst)),
            Effect.andThen(
              Effect.sync(() => {
                active -= 1;
                return jsonResponse(balanceBody());
              }),
            ),
          );
        }
        if (call === 2) {
          return Effect.sync(() => {
            active -= 1;
            return jsonResponse(balanceBody());
          });
        }
        return Effect.sync(() => {
          active -= 1;
          return new Response(
            new ReadableStream({
              pull(controller) {
                controller.error(new Error("offline"));
              },
            }),
            { status: 200 },
          );
        });
      });
      const buildProbe = () =>
        makeDshUsageLimitsProbe({
          environment,
          usageAccess: Effect.succeed(true),
        }).pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
          Effect.provideService(HostProcess.Platform, process.platform),
          Effect.provideService(HostProcess.Environment, {}),
          Effect.provideService(HttpClient.HttpClient, http),
        );
      const probeA = yield* buildProbe();
      const probeB = yield* buildProbe();

      const first = yield* probeA.check.pipe(Effect.forkChild);
      yield* Deferred.await(firstStarted);
      const queued = yield* probeA.check.pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      expect(calls).toBe(1);
      yield* Deferred.succeed(releaseFirst, undefined);
      const firstResult = yield* Fiber.join(first);
      const queuedResult = yield* Fiber.join(queued);
      expect(firstResult.balance?.status).toBe("fresh");
      expect(queuedResult.balance?.status).toBe("fresh");
      expect(calls).toBe(2);
      expect(maxActive).toBe(1);

      const bFailed = yield* probeB.check;
      expect(bFailed.balance).toMatchObject({
        status: "unavailable",
        totalBalance: null,
        failure: "requestFailed",
      });
      const aStale = yield* probeA.check;
      expect(aStale.balance).toMatchObject({
        status: "stale",
        totalBalance: "12.3450",
        failure: "requestFailed",
      });

      yield* probeB.dispose;
      const afterDisposeB = yield* probeA.check;
      expect(afterDisposeB.balance?.status).toBe("stale");
      expect(calls).toBe(5);
      expect(maxActive).toBe(1);
      yield* probeA.dispose;
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
