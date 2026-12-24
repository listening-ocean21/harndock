import { bytesToHex } from "@noble/hashes/utils";
import { sha256 } from "@noble/hashes/sha2";
import type { UsageProviderKind, UsageTokenTotals } from "@t3tools/contracts/usage";
import {
  type ProviderUsageInstance,
  type ProviderUsageReader,
  type ProviderUsageScan,
  type UsageRecord,
} from "@t3tools/provider-core/server/usage";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ByteSize from "effect/ByteSize";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type { PlatformError } from "effect/PlatformError";
import * as Result from "effect/Result";
import * as Semaphore from "effect/Semaphore";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Node's zstd decoder enforces bounded per-frame decompression.
import * as NodeZlib from "node:zlib";

import type { AcpRegistrySettings } from "../settings.ts";
import {
  DSH_CACHE_FILE_NAME,
  isDshAcpRegistrySettings,
  resolveDshHomeLexical,
} from "./dshIdentity.ts";

const PROVIDER: UsageProviderKind = "dsh";
const MIB = 1024 * 1024;
const READ_CHUNK_BYTES = MIB;
const FRAME_LIMIT_BYTES = 64 * MIB;
const LINE_LIMIT_BYTES = 16 * MIB;
const MAX_FRAMES_PER_FILE = 100_000;
const MAX_CACHE_BYTES = 32 * MIB;
const STALE_CACHE_TEMP_MS = 60 * 60 * 1000;
const MAX_FILES_PER_SOURCE = 20_000;
const MAX_DISCOVERY_ENTRIES_PER_SOURCE = 200_000;
const MAX_SCANNED_BYTES_PER_SOURCE = 1024 * MIB;
const MAX_LINES_PER_SOURCE = 1_000_000;
const MAX_RECORDS_PER_SOURCE = 100_000;
const MAX_MALFORMED_RECORDS_PER_FILE = 10_000;
const MAX_MALFORMED_RECORDS_PER_SOURCE = 10_000;
const MAX_FILE_CONCURRENCY = 2;
const MAX_FRAME_CONCURRENCY = 4;
const GLOBAL_FRAME_BUDGET_BYTES = 128 * MIB;
const GUARD_BYTES = 64;
const FRAME_MAGIC = 0xfd2fb528;
const MAX_ZSTD_BLOCK_BYTES = 128 * 1024;
const SESSION_FILE_PATTERN = /^session(?:\.v([1-9]\d*))?\.jsonl(\.zstd)?$/;
const SAFE_INTEGER_MAX = Number.MAX_SAFE_INTEGER;
const MAX_JAVASCRIPT_DATE_MS = 8_640_000_000_000_000;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });
const textDecoderLoose = new TextDecoder("utf-8");
const CACHE_WRITE_FAILURE_MESSAGE =
  "DSH usage cache could not be written; the next scan may be slower.";
const frameByteBudget = Semaphore.makeUnsafe(GLOBAL_FRAME_BUDGET_BYTES);
const NO_STATE_DIR_KEY = "<dsh-memory-cache>";

const stateDirLocks = new Map<string, Semaphore.Semaphore>();
const diskDocuments = new Map<string, CacheDocument>();
const loadedStateDirs = new Set<string>();
const memoryDocuments = new Map<string, CacheDocument>();
const rememberedRoots = new Map<string, { readonly lexical: string; readonly canonical: string }>();

type StableError = "headerInvalid" | "corruptFrame" | "limitExceeded";

interface CachedPair {
  readonly turn: number;
  readonly step: number;
}

interface CachedRoute {
  readonly provider: string | null;
  readonly model: string | null;
}

interface CachedHeader {
  readonly id: string;
  readonly createdAt: number;
  readonly isSeeded: boolean;
}

interface CachedSlot {
  readonly ordinal: number;
  readonly turn: number;
  readonly step: number;
  readonly lastSeq: number;
  readonly timestampMs: number;
  readonly provider: string | null;
  readonly model: string | null;
  readonly totals: UsageTokenTotals;
}

interface FileCacheState {
  readonly path: string;
  readonly projectDirName: string;
  readonly sessionDirName: string;
  readonly lastUsedAtMs: number;
  readonly generation: string;
  readonly compressed: boolean;
  readonly dev: string;
  readonly ino: string | null;
  readonly birthtimeMs: number | null;
  readonly size: number;
  readonly mtimeMs: number;
  readonly offset: number;
  readonly frameCount: number;
  readonly guard: string;
  readonly header: CachedHeader | null;
  readonly lastSeenSeq: number | null;
  readonly lastKnownTimeMs: number | null;
  readonly seedPassed: boolean;
  readonly inheritedCut: number | null;
  readonly retryOpenPair: CachedPair | null;
  readonly route: CachedRoute;
  readonly nextOrdinal: number;
  readonly finalized: readonly CachedSlot[];
  readonly pending: CachedSlot | null;
  readonly malformedRecords: readonly number[];
  readonly stableError: StableError | null;
}

interface InstanceCacheState {
  readonly root: string;
  readonly scannedAtMs: number | null;
  readonly lastWindowStartMs: number;
  readonly retainedFromMs: number;
  readonly coverageComplete: boolean;
  readonly sourceLimitReached: boolean;
  readonly sessionsMissing: boolean;
  readonly sessionsFailed: boolean;
  readonly files: Record<string, FileCacheState>;
}

interface CacheDocument {
  readonly version: 1;
  readonly instances: Record<string, InstanceCacheState>;
}

interface ProjectionState {
  header: CachedHeader | null;
  lastSeenSeq: number | null;
  lastKnownTimeMs: number | null;
  seedPassed: boolean;
  inheritedCut: number | null;
  retryOpenPair: CachedPair | null;
  route: CachedRoute;
  nextOrdinal: number;
  finalized: CachedSlot[];
  pending: CachedSlot | null;
  malformedRecords: number[];
}

interface FileIdentity {
  readonly type: FileSystem.File.Type;
  readonly dev: string;
  readonly ino: string | null;
  readonly birthtimeMs: number | null;
  readonly size: number;
  readonly mtimeMs: number;
}

interface DiscoveredFile {
  readonly path: string;
  readonly projectDirName: string;
  readonly sessionDirName: string;
  readonly generation: string;
  readonly compressed: boolean;
  readonly identity: FileIdentity;
  readonly sessionsIdentity: FileIdentity;
  readonly projectIdentity: FileIdentity;
  readonly sessionIdentity: FileIdentity;
}

interface DiscoveryResult {
  readonly kind: "ok";
  readonly files: readonly DiscoveredFile[];
  readonly coverage: boolean;
  readonly limitReached: boolean;
  readonly blockedScopes: ReadonlyArray<{
    readonly projectDirName: string;
    readonly sessionDirName: string;
  }>;
}

interface FileReadOutcome {
  readonly path: string;
  readonly state: FileCacheState | null;
  readonly coverage: boolean;
  readonly stableError: StableError | null;
  readonly limitReached: boolean;
}

interface ScanResult {
  readonly state: ProjectionState;
  readonly offset: number;
  readonly frameCount: number;
  readonly stableError: StableError | null;
  readonly limitReached: boolean;
}

interface SourceScanLimits {
  remainingLines: number;
  remainingMalformed: number;
  limited: boolean;
}

interface ZstdFrameMetadata {
  readonly startOffset: number;
  readonly byteLength: number;
  readonly endOffset: number;
  readonly outputUpperBound: number;
}

interface ZstdDecompressResult {
  readonly ok: boolean;
  readonly output?: Uint8Array;
  readonly error?: "corruptFrame" | "limitExceeded";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isSafeNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isTimestampMs(value: unknown): value is number {
  return isSafeNonNegativeInteger(value) && value <= MAX_JAVASCRIPT_DATE_MS;
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isRecordString(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const length = Array.from(value).length;
  return length >= 1 && length <= 256 && !/[\p{Cc}\p{Cf}]/u.test(value);
}

function isOptionalParentSession(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === "string" && Array.from(value).length >= 1 && Array.from(value).length <= 256)
  );
}

function saturateInteger(value: number): number {
  if (value === 0) return 0;
  return Math.min(SAFE_INTEGER_MAX, Math.trunc(value));
}

function hashHex(value: string | Uint8Array): string {
  const bytes = typeof value === "string" ? textEncoder.encode(value) : value;
  return bytesToHex(sha256(bytes));
}

function cleanSessionIdPart(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}]/gu, "_");
}

function fallbackSessionId(directoryName: string): string {
  const cleaned = Array.from(cleanSessionIdPart(directoryName)).slice(0, 247).join("") || "session";
  return `${cleaned}-${hashHex(directoryName).slice(0, 8)}`;
}

function compareCodePoints(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function comparePair(left: CachedPair, right: CachedPair): number {
  return left.turn - right.turn || left.step - right.step;
}

function pairEquals(left: CachedPair, right: CachedPair): boolean {
  return left.turn === right.turn && left.step === right.step;
}

function cloneSlot(slot: CachedSlot): CachedSlot {
  return { ...slot, totals: { ...slot.totals } };
}

function cloneProjection(state: ProjectionState): ProjectionState {
  return {
    header: state.header === null ? null : { ...state.header },
    lastSeenSeq: state.lastSeenSeq,
    lastKnownTimeMs: state.lastKnownTimeMs,
    seedPassed: state.seedPassed,
    inheritedCut: state.inheritedCut,
    retryOpenPair: state.retryOpenPair === null ? null : { ...state.retryOpenPair },
    route: { ...state.route },
    nextOrdinal: state.nextOrdinal,
    finalized: state.finalized.map(cloneSlot),
    pending: state.pending === null ? null : cloneSlot(state.pending),
    malformedRecords: [...state.malformedRecords],
  };
}

function freshProjection(): ProjectionState {
  return {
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
  };
}

function projectionFromFile(file: FileCacheState): ProjectionState {
  return {
    header: file.header === null ? null : { ...file.header },
    lastSeenSeq: file.lastSeenSeq,
    lastKnownTimeMs: file.lastKnownTimeMs,
    seedPassed: file.seedPassed,
    inheritedCut: file.inheritedCut,
    retryOpenPair: file.retryOpenPair === null ? null : { ...file.retryOpenPair },
    route: { ...file.route },
    nextOrdinal: file.nextOrdinal,
    finalized: file.finalized.map(cloneSlot),
    pending: file.pending === null ? null : cloneSlot(file.pending),
    malformedRecords: [...file.malformedRecords],
  };
}

function parseTokenUsage(value: unknown): UsageTokenTotals | null {
  if (!isPlainObject(value)) return null;
  if (!isFiniteNonNegative(value.inputTokens) || !isFiniteNonNegative(value.outputTokens))
    return null;
  const optional = (key: string): number | null => {
    if (!Object.hasOwn(value, key)) return 0;
    const raw = value[key];
    return isFiniteNonNegative(raw) ? saturateInteger(raw) : null;
  };
  const cacheRead = optional("cacheReadTokens");
  const cacheWrite = optional("cacheWriteTokens");
  const reasoning = optional("reasoningTokens");
  if (cacheRead === null || cacheWrite === null || reasoning === null) return null;
  const input = saturateInteger(value.inputTokens);
  const output = saturateInteger(value.outputTokens);
  return {
    uncachedInputTokens: input,
    cachedInputTokens: cacheRead,
    cacheCreationTokens: cacheWrite,
    outputTokens: output,
    reasoningTokens: Math.min(output, reasoning),
  };
}

function parseSessionHeaderValue(
  value: Record<string, unknown>,
  directoryName: string,
): CachedHeader | null {
  if (value.type !== "session") return null;
  if (!isTimestampMs(value.createdAt)) return null;
  if (Object.hasOwn(value, "isSeeded") && typeof value.isSeeded !== "boolean") return null;
  if (Object.hasOwn(value, "parentSession") && !isOptionalParentSession(value.parentSession)) {
    return null;
  }
  const id = isRecordString(value.id) ? value.id : fallbackSessionId(directoryName);
  return { id, createdAt: value.createdAt, isSeeded: value.isSeeded === true };
}

function parseStreamUsage(data: Record<string, unknown>): UsageTokenTotals | "invalid" | "none" {
  if (!Object.hasOwn(data, "stream")) return "none";
  const stream = data.stream;
  if (!Array.isArray(stream)) return "invalid";
  let lastUsageChunk: Record<string, unknown> | null = null;
  for (const element of stream) {
    if (!isPlainObject(element)) return "invalid";
    const chunk = element.chunk;
    if (isPlainObject(chunk) && chunk.type === "usage") lastUsageChunk = chunk;
  }
  if (lastUsageChunk === null) return "none";
  const totals = parseTokenUsage(lastUsageChunk.usage);
  return totals === null ? "invalid" : totals;
}

function makeSlot(
  ordinal: number,
  turn: number,
  step: number,
  lastSeq: number,
  timestampMs: number,
  route: CachedRoute,
  totals: UsageTokenTotals,
): CachedSlot {
  return {
    ordinal,
    turn,
    step,
    lastSeq,
    timestampMs,
    provider: route.provider,
    model: route.model,
    totals: { ...totals },
  };
}

function applyUsage(
  state: ProjectionState,
  turn: number,
  step: number,
  seq: number,
  time: number,
  totals: UsageTokenTotals,
): boolean {
  if (state.header?.isSeeded === true && !state.seedPassed) return true;
  const pair = { turn, step };
  if (state.retryOpenPair !== null && pairEquals(state.retryOpenPair, pair)) {
    state.retryOpenPair = null;
    state.pending = makeSlot(state.nextOrdinal++, turn, step, seq, time, state.route, totals);
    return true;
  }
  if (state.retryOpenPair !== null) state.retryOpenPair = null;
  if (state.pending !== null && pairEquals(state.pending, pair)) {
    state.pending = makeSlot(state.pending.ordinal, turn, step, seq, time, state.route, totals);
    return true;
  }
  const lastFinalized = state.finalized[state.finalized.length - 1];
  if (lastFinalized !== undefined && comparePair(pair, lastFinalized) <= 0) return false;
  if (state.pending !== null) {
    if (comparePair(pair, state.pending) < 0) return false;
    state.finalized.push(state.pending);
    state.pending = makeSlot(state.nextOrdinal++, turn, step, seq, time, state.route, totals);
    return true;
  }
  state.pending = makeSlot(state.nextOrdinal++, turn, step, seq, time, state.route, totals);
  return true;
}

function applyRetryStarted(state: ProjectionState, pair: CachedPair): void {
  if (state.header?.isSeeded === true && !state.seedPassed) return;
  if (state.pending !== null && pairEquals(state.pending, pair)) {
    state.finalized.push(state.pending);
    state.pending = null;
    state.retryOpenPair = { ...pair };
    return;
  }
  state.retryOpenPair = null;
}

function applySeedCut(state: ProjectionState, cut: number): void {
  const effective = state.inheritedCut === null ? cut : Math.max(state.inheritedCut, cut);
  state.inheritedCut = effective;
  state.seedPassed = true;
  state.finalized = state.finalized.filter((slot) => slot.lastSeq > effective);
  if (state.pending !== null && state.pending.lastSeq <= effective) state.pending = null;
  state.retryOpenPair = null;
}

function validRoutePair(value: unknown, field: "provider" | "model"): string | null {
  const candidate = isPlainObject(value) ? value[field] : undefined;
  return isRecordString(candidate) ? candidate : null;
}

type LineResult = "ok" | "headerInvalid";

function makeSourceScanLimits(): SourceScanLimits {
  return {
    remainingLines: MAX_LINES_PER_SOURCE,
    remainingMalformed: MAX_MALFORMED_RECORDS_PER_SOURCE,
    limited: false,
  };
}

function recordMalformedRecord(
  state: ProjectionState,
  limits: SourceScanLimits,
  timestamp: number,
): void {
  if (
    limits.remainingMalformed <= 0 ||
    state.malformedRecords.length >= MAX_MALFORMED_RECORDS_PER_FILE
  ) {
    limits.limited = true;
    return;
  }
  limits.remainingMalformed -= 1;
  state.malformedRecords.push(timestamp);
}

function processLine(
  state: ProjectionState,
  lineBytes: Uint8Array,
  directoryName: string,
  limits: SourceScanLimits,
): LineResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(textDecoder.decode(lineBytes));
  } catch {
    if (state.header === null) return "headerInvalid";
    recordMalformedRecord(state, limits, state.lastKnownTimeMs ?? state.header.createdAt);
    return "ok";
  }
  if (!isPlainObject(parsed) || typeof parsed.type !== "string" || parsed.type.length === 0) {
    if (state.header === null) return "headerInvalid";
    recordMalformedRecord(state, limits, state.lastKnownTimeMs ?? state.header.createdAt);
    return "ok";
  }
  if (state.header === null) {
    const header = parseSessionHeaderValue(parsed, directoryName);
    if (header === null) return "headerInvalid";
    state.header = header;
    state.lastKnownTimeMs = header.createdAt;
    state.seedPassed = !header.isSeeded;
    return "ok";
  }
  const malformedTime = () => state.lastKnownTimeMs ?? state.header?.createdAt ?? 0;
  if (parsed.type === "session") {
    recordMalformedRecord(state, limits, malformedTime());
    return "ok";
  }
  const seq = parsed.seq;
  const time = parsed.time;
  const data = parsed.data;
  if (
    !isSafeNonNegativeInteger(seq) ||
    (state.lastSeenSeq !== null && seq <= state.lastSeenSeq) ||
    !isTimestampMs(time) ||
    !isPlainObject(data)
  ) {
    recordMalformedRecord(state, limits, malformedTime());
    return "ok";
  }
  state.lastSeenSeq = seq;
  state.lastKnownTimeMs = time;
  const malformed = () => {
    recordMalformedRecord(state, limits, time);
  };
  switch (parsed.type) {
    case "assistant/message": {
      const turn = data.turn;
      const step = data.step;
      if (!isSafeNonNegativeInteger(turn) || !isSafeNonNegativeInteger(step)) {
        malformed();
        return "ok";
      }
      if (Object.hasOwn(data, "stream") && !Array.isArray(data.stream)) {
        malformed();
        return "ok";
      }
      let totals: UsageTokenTotals | null = null;
      if (Object.hasOwn(data, "usage")) {
        totals = parseTokenUsage(data.usage);
        if (totals === null) {
          malformed();
          return "ok";
        }
      } else {
        const stream = parseStreamUsage(data);
        if (stream === "invalid") {
          malformed();
          return "ok";
        }
        if (stream !== "none") totals = stream;
      }
      const previousRoute = state.route;
      if (isPlainObject(data.message) && isPlainObject(data.message.source)) {
        const source = data.message.source;
        const provider = validRoutePair(source, "provider");
        const model = validRoutePair(source, "model");
        if (source.kind === "model" && provider !== null && model !== null) {
          state.route = { provider, model };
        }
      }
      if (totals !== null && !applyUsage(state, turn, step, seq, time, totals)) {
        state.route = previousRoute;
        malformed();
      }
      return "ok";
    }
    case "assistant/attempt": {
      const turn = data.turn;
      const step = data.step;
      if (!isSafeNonNegativeInteger(turn) || !isSafeNonNegativeInteger(step)) {
        malformed();
        return "ok";
      }
      if (Object.hasOwn(data, "stream") && !Array.isArray(data.stream)) {
        malformed();
        return "ok";
      }
      const stream = parseStreamUsage(data);
      if (stream === "invalid") {
        malformed();
        return "ok";
      }
      if (stream !== "none" && !applyUsage(state, turn, step, seq, time, stream)) malformed();
      return "ok";
    }
    case "llm/retry-started": {
      const turn = data.turn;
      const step = data.step;
      if (!isSafeNonNegativeInteger(turn) || !isSafeNonNegativeInteger(step)) {
        malformed();
        return "ok";
      }
      applyRetryStarted(state, { turn, step });
      return "ok";
    }
    case "session/end-seed": {
      if (data.inherited === true) applySeedCut(state, seq);
      return "ok";
    }
    case "model/selection":
    case "request/context": {
      const provider = validRoutePair(data, "provider");
      const model = validRoutePair(data, "model");
      if (provider === null || model === null) {
        malformed();
        return "ok";
      }
      state.route = { provider, model };
      return "ok";
    }
    case "request/header": {
      if (!isPlainObject(data.header) || !isPlainObject(data.header.config)) {
        malformed();
        return "ok";
      }
      const config = data.header.config;
      const provider = validRoutePair(config, "provider");
      const model = validRoutePair(config, "model");
      if (provider === null || model === null) {
        malformed();
        return "ok";
      }
      state.route = { provider, model };
      return "ok";
    }
    default:
      return "ok";
  }
}

function emptyCacheDocument(): CacheDocument {
  return { version: 1, instances: {} };
}

function platformErrorTag(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("reason" in error)) return undefined;
  const reason = (error as { readonly reason?: unknown }).reason;
  if (typeof reason !== "object" || reason === null || !("_tag" in reason)) return undefined;
  const tag = (reason as { readonly _tag?: unknown })._tag;
  return typeof tag === "string" ? tag : undefined;
}

function parseCachedRoute(value: unknown): CachedRoute | null {
  if (!isPlainObject(value)) return null;
  const provider = value.provider;
  const model = value.model;
  if (provider !== null && !isRecordString(provider)) return null;
  if (model !== null && !isRecordString(model)) return null;
  return { provider, model };
}

function parseCachedPair(value: unknown): CachedPair | null {
  if (!isPlainObject(value)) return null;
  if (!isSafeNonNegativeInteger(value.turn) || !isSafeNonNegativeInteger(value.step)) return null;
  return { turn: value.turn, step: value.step };
}

function parseCachedHeader(value: unknown): CachedHeader | null {
  if (!isPlainObject(value)) return null;
  if (!isRecordString(value.id) || !isTimestampMs(value.createdAt)) return null;
  if (typeof value.isSeeded !== "boolean") return null;
  return { id: value.id, createdAt: value.createdAt, isSeeded: value.isSeeded };
}

function parseCachedTotals(value: unknown): UsageTokenTotals | null {
  if (!isPlainObject(value)) return null;
  const keys = [
    "uncachedInputTokens",
    "cachedInputTokens",
    "cacheCreationTokens",
    "outputTokens",
    "reasoningTokens",
  ] as const;
  for (const key of keys) {
    if (!isSafeNonNegativeInteger(value[key])) return null;
  }
  const totals: UsageTokenTotals = {
    uncachedInputTokens: value.uncachedInputTokens as number,
    cachedInputTokens: value.cachedInputTokens as number,
    cacheCreationTokens: value.cacheCreationTokens as number,
    outputTokens: value.outputTokens as number,
    reasoningTokens: value.reasoningTokens as number,
  };
  return totals.reasoningTokens <= totals.outputTokens ? totals : null;
}

function parseCachedSlot(value: unknown): CachedSlot | null {
  if (!isPlainObject(value)) return null;
  if (
    !isSafeNonNegativeInteger(value.ordinal) ||
    !isSafeNonNegativeInteger(value.turn) ||
    !isSafeNonNegativeInteger(value.step) ||
    !isSafeNonNegativeInteger(value.lastSeq) ||
    !isTimestampMs(value.timestampMs)
  ) {
    return null;
  }
  if (value.provider !== null && !isRecordString(value.provider)) return null;
  if (value.model !== null && !isRecordString(value.model)) return null;
  const totals = parseCachedTotals(value.totals);
  if (totals === null) return null;
  return {
    ordinal: value.ordinal,
    turn: value.turn,
    step: value.step,
    lastSeq: value.lastSeq,
    timestampMs: value.timestampMs,
    provider: value.provider,
    model: value.model,
    totals,
  };
}

function isStableError(value: unknown): value is StableError {
  return value === "headerInvalid" || value === "corruptFrame" || value === "limitExceeded";
}

function parseFileCacheState(value: unknown): FileCacheState | null {
  if (!isPlainObject(value)) return null;
  if (
    typeof value.path !== "string" ||
    value.path.length === 0 ||
    typeof value.projectDirName !== "string" ||
    value.projectDirName.length === 0 ||
    typeof value.sessionDirName !== "string" ||
    value.sessionDirName.length === 0 ||
    !isFiniteNonNegative(value.lastUsedAtMs) ||
    typeof value.generation !== "string" ||
    !/^(?:0|[1-9]\d*)$/.test(value.generation) ||
    typeof value.compressed !== "boolean" ||
    typeof value.dev !== "string" ||
    !/^\d+$/.test(value.dev) ||
    (value.ino !== null && (typeof value.ino !== "string" || !/^\d+$/.test(value.ino))) ||
    (value.birthtimeMs !== null && !isFiniteNumber(value.birthtimeMs)) ||
    !isSafeNonNegativeInteger(value.size) ||
    !isFiniteNumber(value.mtimeMs) ||
    !isSafeNonNegativeInteger(value.offset) ||
    value.offset > value.size ||
    !isSafeNonNegativeInteger(value.frameCount) ||
    value.frameCount > MAX_FRAMES_PER_FILE ||
    typeof value.guard !== "string"
  ) {
    return null;
  }
  if (value.offset === 0 ? value.guard !== "" : !/^[0-9a-f]{64}$/.test(value.guard)) return null;
  let header: CachedHeader | null = null;
  if (value.header !== null) {
    header = parseCachedHeader(value.header);
    if (header === null) return null;
  }
  if (value.lastSeenSeq !== null && !isSafeNonNegativeInteger(value.lastSeenSeq)) return null;
  if (value.lastKnownTimeMs !== null && !isTimestampMs(value.lastKnownTimeMs)) return null;
  if (typeof value.seedPassed !== "boolean") return null;
  if (value.inheritedCut !== null && !isSafeNonNegativeInteger(value.inheritedCut)) return null;
  let retryOpenPair: CachedPair | null = null;
  if (value.retryOpenPair !== null) {
    retryOpenPair = parseCachedPair(value.retryOpenPair);
    if (retryOpenPair === null) return null;
  }
  const route = parseCachedRoute(value.route);
  if (route === null) return null;
  if (!isSafeNonNegativeInteger(value.nextOrdinal)) return null;
  if (!Array.isArray(value.finalized) || !Array.isArray(value.malformedRecords)) return null;
  const finalized: CachedSlot[] = [];
  let previousOrdinal = -1;
  for (const candidate of value.finalized) {
    const slot = parseCachedSlot(candidate);
    if (slot === null || slot.ordinal <= previousOrdinal || slot.ordinal >= value.nextOrdinal) {
      return null;
    }
    previousOrdinal = slot.ordinal;
    finalized.push(slot);
  }
  let pending: CachedSlot | null = null;
  if (value.pending !== null) {
    pending = parseCachedSlot(value.pending);
    if (
      pending === null ||
      pending.ordinal <= previousOrdinal ||
      pending.ordinal >= value.nextOrdinal
    ) {
      return null;
    }
  }
  const malformedRecords: number[] = [];
  for (const timestamp of value.malformedRecords) {
    if (!isTimestampMs(timestamp)) return null;
    malformedRecords.push(timestamp);
  }
  if (value.stableError !== null && !isStableError(value.stableError)) return null;
  if (
    header === null &&
    (value.seedPassed !== false ||
      finalized.length > 0 ||
      pending !== null ||
      malformedRecords.length > 0 ||
      value.lastSeenSeq !== null ||
      value.lastKnownTimeMs !== null ||
      value.nextOrdinal !== 0 ||
      value.inheritedCut !== null ||
      retryOpenPair !== null)
  ) {
    return null;
  }
  if (
    header !== null &&
    ((header.isSeeded && value.seedPassed && value.inheritedCut === null) ||
      (header.isSeeded && !value.seedPassed && value.inheritedCut !== null) ||
      (!header.isSeeded && !value.seedPassed))
  ) {
    return null;
  }
  if (
    header?.isSeeded === true &&
    !value.seedPassed &&
    (finalized.length > 0 || pending !== null || retryOpenPair !== null)
  ) {
    return null;
  }
  if (value.inheritedCut !== null) {
    if (value.lastSeenSeq === null || value.inheritedCut > value.lastSeenSeq) return null;
  }
  let previousFinalized: CachedSlot | null = null;
  for (const slot of finalized) {
    if (value.lastSeenSeq === null || slot.lastSeq > value.lastSeenSeq) return null;
    if (value.inheritedCut !== null && slot.lastSeq <= value.inheritedCut) return null;
    if (previousFinalized !== null) {
      if (comparePair(slot, previousFinalized) < 0) return null;
      if (slot.lastSeq <= previousFinalized.lastSeq) return null;
    }
    previousFinalized = slot;
  }
  if (pending !== null) {
    if (value.lastSeenSeq === null || pending.lastSeq > value.lastSeenSeq) return null;
    if (value.inheritedCut !== null && pending.lastSeq <= value.inheritedCut) return null;
    if (previousFinalized !== null) {
      if (comparePair(pending, previousFinalized) < 0) return null;
      if (pending.lastSeq <= previousFinalized.lastSeq) return null;
    }
  }
  if (retryOpenPair !== null) {
    if (
      pending !== null ||
      previousFinalized === null ||
      !pairEquals(retryOpenPair, previousFinalized)
    ) {
      return null;
    }
  }
  return {
    path: value.path,
    projectDirName: value.projectDirName,
    sessionDirName: value.sessionDirName,
    lastUsedAtMs: value.lastUsedAtMs,
    generation: value.generation,
    compressed: value.compressed,
    dev: value.dev,
    ino: value.ino,
    birthtimeMs: value.birthtimeMs,
    size: value.size,
    mtimeMs: value.mtimeMs,
    offset: value.offset,
    frameCount: value.frameCount,
    guard: value.guard,
    header,
    lastSeenSeq: value.lastSeenSeq,
    lastKnownTimeMs: value.lastKnownTimeMs,
    seedPassed: value.seedPassed,
    inheritedCut: value.inheritedCut,
    retryOpenPair,
    route,
    nextOrdinal: value.nextOrdinal,
    finalized,
    pending,
    malformedRecords,
    stableError: value.stableError,
  };
}

function parseInstanceCacheState(value: unknown): InstanceCacheState | null {
  if (!isPlainObject(value)) return null;
  if (
    typeof value.root !== "string" ||
    value.root.length === 0 ||
    (value.scannedAtMs !== null && !isFiniteNonNegative(value.scannedAtMs)) ||
    !isFiniteNumber(value.lastWindowStartMs) ||
    !isFiniteNonNegative(value.retainedFromMs) ||
    typeof value.coverageComplete !== "boolean" ||
    (value.sourceLimitReached !== undefined && typeof value.sourceLimitReached !== "boolean") ||
    typeof value.sessionsMissing !== "boolean" ||
    typeof value.sessionsFailed !== "boolean" ||
    !isPlainObject(value.files) ||
    (value.sessionsMissing && value.sessionsFailed) ||
    (value.sessionsMissing && Object.keys(value.files).length > 0)
  ) {
    return null;
  }
  const fileEntries: Array<[string, FileCacheState]> = [];
  for (const [path, candidate] of Object.entries(value.files)) {
    const state = parseFileCacheState(candidate);
    if (state === null || state.path !== path) return null;
    fileEntries.push([path, state]);
  }
  return {
    root: value.root,
    scannedAtMs: value.scannedAtMs,
    lastWindowStartMs: value.lastWindowStartMs,
    retainedFromMs: value.retainedFromMs,
    coverageComplete: value.coverageComplete,
    sourceLimitReached: value.sourceLimitReached === true,
    sessionsMissing: value.sessionsMissing,
    sessionsFailed: value.sessionsFailed === true,
    files: Object.fromEntries(fileEntries),
  };
}

function parseCacheDocument(bytes: Uint8Array): CacheDocument {
  let parsed: unknown;
  try {
    parsed = JSON.parse(textDecoderLoose.decode(bytes));
  } catch {
    return emptyCacheDocument();
  }
  if (!isPlainObject(parsed) || parsed.version !== 1 || !isPlainObject(parsed.instances)) {
    return emptyCacheDocument();
  }
  const entries: Array<[string, InstanceCacheState]> = [];
  for (const [instanceId, candidate] of Object.entries(parsed.instances)) {
    const state = parseInstanceCacheState(candidate);
    if (state !== null) entries.push([instanceId, state]);
  }
  return { version: 1, instances: Object.fromEntries(entries) };
}

function concatByteChunks(chunks: readonly Uint8Array[], totalBytes: number): Uint8Array {
  const result = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

function readBoundedFile(
  fileSystem: FileSystem.FileSystem,
  filePath: string,
  maxBytes: number,
  platform: NodeJS.Platform,
): Effect.Effect<Uint8Array | null, never> {
  return Effect.scoped(
    Effect.gen(function* () {
      const pathInfoResult = yield* fileSystem.lstat(filePath).pipe(Effect.result);
      if (Result.isFailure(pathInfoResult)) return null;
      if (pathInfoResult.success.type !== "File") return null;
      const pathIdentity = fileIdentityFromInfo(pathInfoResult.success);
      if (pathIdentity === null) return null;
      const openResult = yield* fileSystem
        .open(filePath, {
          flag: "r",
          ...(platform === "win32" ? {} : { noFollow: true }),
        })
        .pipe(Effect.result);
      if (Result.isFailure(openResult)) return null;
      const file = openResult.success;
      const openedResult = yield* file.stat.pipe(Effect.result);
      if (Result.isFailure(openedResult)) return null;
      const opened = fileIdentityFromInfo(openedResult.success);
      if (opened === null || !sameFileSnapshot(opened, pathIdentity)) return null;
      if (opened.size > maxBytes) return null;
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (total <= maxBytes) {
        const wanted = Math.min(READ_CHUNK_BYTES, maxBytes + 1 - total);
        if (wanted <= 0) break;
        const buffer = new Uint8Array(wanted);
        const readResult = yield* file
          .read(buffer, { position: BigInt(total) })
          .pipe(Effect.result);
        if (Result.isFailure(readResult)) return null;
        const count = readResult.success;
        if (count <= 0) break;
        chunks.push(buffer.subarray(0, count));
        total += count;
        yield* Effect.yieldNow;
      }
      if (total > maxBytes) return null;
      const endHandleResult = yield* file.stat.pipe(Effect.result);
      if (Result.isFailure(endHandleResult)) return null;
      const endHandle = fileIdentityFromInfo(endHandleResult.success);
      if (endHandle === null || !sameFileSnapshot(endHandle, opened)) return null;
      const endPathResult = yield* fileSystem.lstat(filePath).pipe(Effect.result);
      if (Result.isFailure(endPathResult)) return null;
      const endPath = fileIdentityFromInfo(endPathResult.success);
      if (endPath === null || !sameFileSnapshot(endPath, opened)) return null;
      return concatByteChunks(chunks, total);
    }),
  );
}

function isCacheTempFileName(name: string): boolean {
  const prefix = `.${DSH_CACHE_FILE_NAME}.`;
  if (!name.startsWith(prefix) || !name.endsWith(".tmp")) return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(
    name.slice(prefix.length, -".tmp".length),
  );
}

function cleanupStaleCacheTemps(
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  stateDir: string,
  nowMs: number,
): Effect.Effect<void> {
  return Effect.gen(function* () {
    const listed = yield* fileSystem.readDirectoryEntries(stateDir).pipe(Effect.result);
    if (Result.isFailure(listed)) return;
    for (const entry of listed.success) {
      if (!isCacheTempFileName(entry.name)) continue;
      const candidate = path.join(stateDir, entry.name);
      const info = yield* fileSystem.lstat(candidate).pipe(Effect.result);
      if (Result.isFailure(info) || info.success.type !== "File") continue;
      const mtime = Option.getOrUndefined(info.success.mtime);
      if (mtime === undefined || nowMs - mtime.getTime() <= STALE_CACHE_TEMP_MS) continue;
      yield* fileSystem.remove(candidate).pipe(Effect.ignore);
    }
  });
}

function loadCacheDocument(
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  stateDir: string,
  platform: NodeJS.Platform,
  nowMs: number,
): Effect.Effect<CacheDocument> {
  const cachePath = path.join(stateDir, DSH_CACHE_FILE_NAME);
  return Effect.gen(function* () {
    const dirInfoResult = yield* fileSystem.lstat(stateDir).pipe(Effect.result);
    if (Result.isFailure(dirInfoResult) || dirInfoResult.success.type !== "Directory") {
      return emptyCacheDocument();
    }
    const realDir = yield* fileSystem.realPath(stateDir).pipe(Effect.result);
    if (Result.isFailure(realDir) || !samePath(realDir.success, stateDir, platform)) {
      return emptyCacheDocument();
    }
    yield* cleanupStaleCacheTemps(fileSystem, path, stateDir, nowMs);
    const bytes = yield* readBoundedFile(fileSystem, cachePath, MAX_CACHE_BYTES, platform);
    return bytes === null ? emptyCacheDocument() : parseCacheDocument(bytes);
  });
}

function trimFileStateForRetention(state: FileCacheState, cutoffMs: number): FileCacheState {
  if (cutoffMs <= 0) return state;
  const finalized = state.finalized.filter((slot) => slot.timestampMs >= cutoffMs);
  const malformedRecords = state.malformedRecords.filter((timestamp) => timestamp >= cutoffMs);
  const pending =
    state.pending !== null && state.pending.timestampMs >= cutoffMs ? state.pending : null;
  const lastFinalized = finalized[finalized.length - 1];
  const retryOpenPair =
    pending === null &&
    lastFinalized !== undefined &&
    state.retryOpenPair !== null &&
    lastFinalized.turn === state.retryOpenPair.turn &&
    lastFinalized.step === state.retryOpenPair.step
      ? state.retryOpenPair
      : null;
  if (
    finalized.length === state.finalized.length &&
    malformedRecords.length === state.malformedRecords.length &&
    pending === state.pending &&
    retryOpenPair === state.retryOpenPair
  ) {
    return state;
  }
  return { ...state, finalized, pending, malformedRecords, retryOpenPair };
}

function jsonByteLength(value: string): number {
  return textEncoder.encode(value).byteLength;
}

function cacheJsonLength(instances: Record<string, InstanceCacheState>): number {
  let total = jsonByteLength('{"version":1,"instances":{');
  let firstInstance = true;
  for (const [instanceId, instance] of Object.entries(instances)) {
    if (!firstInstance) total += 1;
    firstInstance = false;
    total += jsonByteLength(JSON.stringify(instanceId));
    total += jsonByteLength(
      `:{"root":${JSON.stringify(instance.root)},"scannedAtMs":${JSON.stringify(instance.scannedAtMs)},"lastWindowStartMs":${JSON.stringify(instance.lastWindowStartMs)},"retainedFromMs":${JSON.stringify(instance.retainedFromMs)},"coverageComplete":${JSON.stringify(instance.coverageComplete)},"sourceLimitReached":${JSON.stringify(instance.sourceLimitReached)},"sessionsMissing":${JSON.stringify(instance.sessionsMissing)},"sessionsFailed":${JSON.stringify(instance.sessionsFailed)},"files":{`,
    );
    let firstFile = true;
    for (const [filePath, fileState] of Object.entries(instance.files)) {
      if (!firstFile) total += 1;
      firstFile = false;
      total +=
        jsonByteLength(JSON.stringify(filePath)) + 1 + jsonByteLength(JSON.stringify(fileState));
    }
    total += 2;
  }
  total += 2;
  return total;
}

function assembleCacheJson(instances: Record<string, InstanceCacheState>): {
  readonly json: string;
  readonly length: number;
} {
  const pieces: string[] = ['{"version":1,"instances":{'];
  let firstInstance = true;
  for (const [instanceId, instance] of Object.entries(instances)) {
    if (!firstInstance) pieces.push(",");
    firstInstance = false;
    pieces.push(JSON.stringify(instanceId));
    pieces.push(
      `:{"root":${JSON.stringify(instance.root)},"scannedAtMs":${JSON.stringify(instance.scannedAtMs)},"lastWindowStartMs":${JSON.stringify(instance.lastWindowStartMs)},"retainedFromMs":${JSON.stringify(instance.retainedFromMs)},"coverageComplete":${JSON.stringify(instance.coverageComplete)},"sourceLimitReached":${JSON.stringify(instance.sourceLimitReached)},"sessionsMissing":${JSON.stringify(instance.sessionsMissing)},"sessionsFailed":${JSON.stringify(instance.sessionsFailed)},"files":{`,
    );
    let firstFile = true;
    for (const [filePath, fileState] of Object.entries(instance.files)) {
      if (!firstFile) pieces.push(",");
      firstFile = false;
      pieces.push(JSON.stringify(filePath), ":", JSON.stringify(fileState));
    }
    pieces.push("}}");
  }
  pieces.push("}}");
  const json = pieces.join("");
  return { json, length: jsonByteLength(json) };
}

function fitCacheDocument(document: CacheDocument): {
  readonly document: CacheDocument;
  readonly json: string;
  readonly evicted: boolean;
} {
  const instances: Record<string, InstanceCacheState> = Object.fromEntries(
    Object.entries(document.instances).map(([instanceId, instance]) => [
      instanceId,
      { ...instance, files: { ...instance.files } },
    ]),
  );
  const fileSizes = new Map<string, { readonly stateBytes: number; readonly keyBytes: number }>();
  const victims: Array<{
    readonly instanceId: string;
    readonly filePath: string;
    readonly fileCount: number;
    readonly lastUsedAtMs: number;
    readonly stateBytes: number;
    readonly keyBytes: number;
  }> = [];
  for (const [instanceId, instance] of Object.entries(instances)) {
    const fileCount = Object.keys(instance.files).length;
    for (const [filePath, state] of Object.entries(instance.files)) {
      const stateBytes = jsonByteLength(JSON.stringify(state));
      const keyBytes = jsonByteLength(JSON.stringify(filePath));
      fileSizes.set(`${instanceId}\0${filePath}`, { stateBytes, keyBytes });
      victims.push({
        instanceId,
        filePath,
        fileCount,
        lastUsedAtMs: state.lastUsedAtMs,
        stateBytes,
        keyBytes,
      });
    }
  }
  let total = cacheJsonLength(instances);
  victims.sort(
    (left, right) =>
      left.lastUsedAtMs - right.lastUsedAtMs ||
      right.stateBytes - left.stateBytes ||
      compareCodePoints(left.instanceId, right.instanceId) ||
      compareCodePoints(left.filePath, right.filePath),
  );
  let victimIndex = 0;
  let evicted = false;
  while (total > MAX_CACHE_BYTES && victimIndex < victims.length) {
    const victim = victims[victimIndex++]!;
    const instance = instances[victim.instanceId];
    if (instance === undefined || !Object.hasOwn(instance.files, victim.filePath)) continue;
    const current = instance.files[victim.filePath]!;
    if (current.lastUsedAtMs !== victim.lastUsedAtMs) continue;
    const files = { ...instance.files };
    delete files[victim.filePath];
    const entryBytes = victim.keyBytes + 1 + victim.stateBytes;
    total -= entryBytes + (victim.fileCount > 1 ? 1 : 0);
    instances[victim.instanceId] = { ...instance, coverageComplete: false, files };
    evicted = true;
  }
  let assembled = assembleCacheJson(instances);
  while (jsonByteLength(assembled.json) > MAX_CACHE_BYTES && victimIndex < victims.length) {
    const victim = victims[victimIndex++]!;
    const instance = instances[victim.instanceId];
    if (instance === undefined || !Object.hasOwn(instance.files, victim.filePath)) continue;
    const files = { ...instance.files };
    delete files[victim.filePath];
    instances[victim.instanceId] = { ...instance, coverageComplete: false, files };
    evicted = true;
    assembled = assembleCacheJson(instances);
  }
  if (jsonByteLength(assembled.json) > MAX_CACHE_BYTES) {
    const empty = emptyCacheDocument();
    return { document: empty, json: JSON.stringify(empty), evicted: true };
  }
  return { document: { version: 1, instances }, json: assembled.json, evicted };
}

interface LineBuffer {
  chunks: Uint8Array[];
  length: number;
}

interface ZstdApplyState {
  committed: ProjectionState;
  committedOffset: number;
  committedFrameCount: number;
  dirty: ProjectionState | null;
  dirtyFrameCount: number;
  line: LineBuffer;
  stableError: StableError | null;
}

function resetLineBuffer(line: LineBuffer): void {
  line.chunks = [];
  line.length = 0;
}

function fileIdentityFromInfo(info: FileSystem.File.Info): FileIdentity | null {
  const sizeBig = ByteSize.toBigInt(info.size);
  if (sizeBig < 0n || sizeBig > BigInt(SAFE_INTEGER_MAX)) return null;
  const inoOption = Option.getOrUndefined(info.ino);
  const mtimeOption = Option.getOrUndefined(info.mtime);
  const birthtimeOption = Option.getOrUndefined(info.birthtime);
  return {
    type: info.type,
    dev: info.dev.toString(),
    ino: inoOption === undefined || inoOption === 0n ? null : inoOption.toString(),
    birthtimeMs: birthtimeOption === undefined ? null : birthtimeOption.getTime(),
    size: Number(sizeBig),
    mtimeMs: mtimeOption === undefined ? 0 : mtimeOption.getTime(),
  };
}

function sameCoreIdentity(left: FileIdentity, right: FileIdentity): boolean {
  if (left.dev !== right.dev) return false;
  if (left.ino !== null || right.ino !== null) {
    if (left.ino === null || right.ino === null || left.ino !== right.ino) return false;
    if (left.birthtimeMs !== null || right.birthtimeMs !== null) {
      if (left.birthtimeMs === null || right.birthtimeMs === null) return false;
      if (left.birthtimeMs !== right.birthtimeMs) return false;
    }
    return true;
  }
  return (
    left.birthtimeMs !== null &&
    right.birthtimeMs !== null &&
    left.birthtimeMs === right.birthtimeMs
  );
}

function sameFileSnapshot(left: FileIdentity, right: FileIdentity): boolean {
  return (
    left.type === "File" &&
    right.type === "File" &&
    sameCoreIdentity(left, right) &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs
  );
}

function sameDirectorySnapshot(left: FileIdentity, right: FileIdentity): boolean {
  return (
    left.type === "Directory" &&
    right.type === "Directory" &&
    sameCoreIdentity(left, right) &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs
  );
}

function samePath(left: string, right: string, platform: NodeJS.Platform): boolean {
  const normalize = (value: string) => {
    let normalized = value.replaceAll("\\", "/");
    if (normalized.length > 1 && !/^[A-Za-z]:\/$/.test(normalized)) {
      normalized = normalized.replace(/\/+$/, "");
    }
    return platform === "win32" ? normalized.toLowerCase() : normalized;
  };
  return normalize(left) === normalize(right);
}

function compareGeneration(left: string, right: string): number {
  if (left.length !== right.length) return left.length - right.length;
  return compareCodePoints(left, right);
}

interface ZstdCursor {
  readonly file: FileSystem.File;
  limit: number;
  filePosition: number;
  pending: Uint8Array;
  pendingOffset: number;
  consumed: number;
}

function makeZstdCursor(file: FileSystem.File, startOffset: number, limit: number): ZstdCursor {
  return {
    file,
    limit,
    filePosition: startOffset,
    pending: new Uint8Array(0),
    pendingOffset: 0,
    consumed: startOffset,
  };
}

function cursorHasMore(cursor: ZstdCursor): boolean {
  return cursor.pendingOffset < cursor.pending.length || cursor.filePosition < cursor.limit;
}

const cursorFill = Effect.fnUntraced(function* (
  cursor: ZstdCursor,
): Effect.fn.Return<boolean, PlatformError> {
  if (cursor.pendingOffset < cursor.pending.length) return true;
  if (cursor.filePosition >= cursor.limit) return false;
  const wanted = Math.min(READ_CHUNK_BYTES, cursor.limit - cursor.filePosition);
  const buffer = new Uint8Array(wanted);
  const count = yield* cursor.file.read(buffer, { position: BigInt(cursor.filePosition) });
  if (count <= 0) {
    cursor.limit = cursor.filePosition;
    return false;
  }
  cursor.pending = count === wanted ? buffer : buffer.subarray(0, count);
  cursor.pendingOffset = 0;
  cursor.filePosition += count;
  yield* Effect.yieldNow;
  return true;
});

const cursorTakeBytes = Effect.fnUntraced(function* (
  cursor: ZstdCursor,
  length: number,
): Effect.fn.Return<Uint8Array | null, PlatformError> {
  if (length === 0) return new Uint8Array(0);
  const output = new Uint8Array(length);
  let written = 0;
  while (written < length) {
    if (cursor.pendingOffset >= cursor.pending.length) {
      const filled = yield* cursorFill(cursor);
      if (!filled) return null;
    }
    const available = cursor.pending.length - cursor.pendingOffset;
    const take = Math.min(length - written, available);
    output.set(cursor.pending.subarray(cursor.pendingOffset, cursor.pendingOffset + take), written);
    cursor.pendingOffset += take;
    cursor.consumed += take;
    written += take;
  }
  return output;
});

const cursorSkip = Effect.fnUntraced(function* (
  cursor: ZstdCursor,
  length: number,
): Effect.fn.Return<boolean, PlatformError> {
  let remaining = length;
  while (remaining > 0) {
    if (cursor.pendingOffset >= cursor.pending.length) {
      const filled = yield* cursorFill(cursor);
      if (!filled) return false;
    }
    const available = cursor.pending.length - cursor.pendingOffset;
    const take = Math.min(remaining, available);
    cursor.pendingOffset += take;
    cursor.consumed += take;
    remaining -= take;
  }
  return true;
});

function readLittleEndianUnsigned(bytes: Uint8Array): bigint {
  let value = 0n;
  for (let index = bytes.length - 1; index >= 0; index--) {
    value = (value << 8n) | BigInt(bytes[index]!);
  }
  return value;
}

type FrameReadResult =
  | { readonly kind: "frame"; readonly frame: ZstdFrameMetadata }
  | { readonly kind: "eof" }
  | { readonly kind: "torn" }
  | { readonly kind: "error"; readonly error: "corruptFrame" | "limitExceeded" };

const readOneZstdFrame = Effect.fnUntraced(function* (
  cursor: ZstdCursor,
): Effect.fn.Return<FrameReadResult, PlatformError> {
  if (!cursorHasMore(cursor)) return { kind: "eof" } as const;
  const startOffset = cursor.consumed;
  let length = 0;

  if (length + 4 > FRAME_LIMIT_BYTES) return { kind: "error", error: "limitExceeded" } as const;
  const magicBytes = yield* cursorTakeBytes(cursor, 4);
  if (magicBytes === null) return { kind: "torn" } as const;
  length += 4;
  const magic =
    (magicBytes[0]! | (magicBytes[1]! << 8) | (magicBytes[2]! << 16) | (magicBytes[3]! << 24)) >>>
    0;
  if (magic !== FRAME_MAGIC) return { kind: "error", error: "corruptFrame" } as const;

  if (length + 1 > FRAME_LIMIT_BYTES) return { kind: "error", error: "limitExceeded" } as const;
  const descriptorBytes = yield* cursorTakeBytes(cursor, 1);
  if (descriptorBytes === null) return { kind: "torn" } as const;
  length += 1;
  const descriptor = descriptorBytes[0]!;
  if ((descriptor & 0x18) !== 0) return { kind: "error", error: "corruptFrame" } as const;
  const dictionaryFlag = descriptor & 0x03;
  const checksumFlag = (descriptor & 0x04) !== 0;
  const singleSegment = (descriptor & 0x20) !== 0;
  const contentSizeFlag = (descriptor >>> 6) & 0x03;

  if (!singleSegment) {
    if (length + 1 > FRAME_LIMIT_BYTES) return { kind: "error", error: "limitExceeded" } as const;
    const windowBytes = yield* cursorTakeBytes(cursor, 1);
    if (windowBytes === null) return { kind: "torn" } as const;
    length += 1;
    const windowDescriptor = windowBytes[0]!;
    const windowLog = 10 + (windowDescriptor >>> 3);
    const mantissa = windowDescriptor & 0x07;
    if (windowLog > 31) return { kind: "error", error: "corruptFrame" } as const;
    const windowBase = 1n << BigInt(windowLog);
    const windowSize = windowBase + (windowBase >> 3n) * BigInt(mantissa);
    if (windowSize > BigInt(FRAME_LIMIT_BYTES)) {
      return { kind: "error", error: "corruptFrame" } as const;
    }
  }

  const dictionaryLength =
    dictionaryFlag === 0 ? 0 : dictionaryFlag === 1 ? 1 : dictionaryFlag === 2 ? 2 : 4;
  if (dictionaryLength > 0) {
    if (length + dictionaryLength > FRAME_LIMIT_BYTES) {
      return { kind: "error", error: "limitExceeded" } as const;
    }
    const dictionaryBytes = yield* cursorTakeBytes(cursor, dictionaryLength);
    if (dictionaryBytes === null) return { kind: "torn" } as const;
    length += dictionaryLength;
    if (readLittleEndianUnsigned(dictionaryBytes) !== 0n) {
      return { kind: "error", error: "corruptFrame" } as const;
    }
  }

  let outputUpperBound: number = FRAME_LIMIT_BYTES;
  let contentSizeLength = 0;
  if (contentSizeFlag === 0) {
    if (singleSegment) contentSizeLength = 1;
  } else if (contentSizeFlag === 1) {
    contentSizeLength = 2;
  } else if (contentSizeFlag === 2) {
    contentSizeLength = 4;
  } else {
    contentSizeLength = 8;
  }
  if (contentSizeLength > 0) {
    if (length + contentSizeLength > FRAME_LIMIT_BYTES) {
      return { kind: "error", error: "limitExceeded" } as const;
    }
    const contentSizeBytes = yield* cursorTakeBytes(cursor, contentSizeLength);
    if (contentSizeBytes === null) return { kind: "torn" } as const;
    length += contentSizeLength;
    let contentSize = readLittleEndianUnsigned(contentSizeBytes);
    if (contentSizeFlag === 1) contentSize += 256n;
    if (contentSize > BigInt(FRAME_LIMIT_BYTES)) {
      return { kind: "error", error: "limitExceeded" } as const;
    }
    outputUpperBound = Number(contentSize);
  }

  let lastBlock = false;
  while (!lastBlock) {
    if (length + 3 > FRAME_LIMIT_BYTES) return { kind: "error", error: "limitExceeded" } as const;
    const blockHeaderBytes = yield* cursorTakeBytes(cursor, 3);
    if (blockHeaderBytes === null) return { kind: "torn" } as const;
    length += 3;
    const first = blockHeaderBytes[0]!;
    const second = blockHeaderBytes[1]!;
    const third = blockHeaderBytes[2]!;
    lastBlock = (first & 0x01) !== 0;
    const blockType = (first >>> 1) & 0x03;
    const blockSize = (first >>> 3) | (second << 5) | (third << 13);
    if (blockType === 3) return { kind: "error", error: "corruptFrame" } as const;
    if (blockSize > MAX_ZSTD_BLOCK_BYTES) return { kind: "error", error: "corruptFrame" } as const;
    const payloadLength = blockType === 1 ? 1 : blockSize;
    if (length + payloadLength > FRAME_LIMIT_BYTES) {
      return { kind: "error", error: "limitExceeded" } as const;
    }
    if (payloadLength > 0) {
      const complete = yield* cursorSkip(cursor, payloadLength);
      if (!complete) return { kind: "torn" } as const;
      length += payloadLength;
    }
  }

  if (checksumFlag) {
    if (length + 4 > FRAME_LIMIT_BYTES) return { kind: "error", error: "limitExceeded" } as const;
    const checksumBytes = yield* cursorTakeBytes(cursor, 4);
    if (checksumBytes === null) return { kind: "torn" } as const;
    length += 4;
  }

  return {
    kind: "frame",
    frame: {
      startOffset,
      byteLength: length,
      endOffset: cursor.consumed,
      outputUpperBound,
    },
  } as const;
});

const readZstdFrameBytes = Effect.fnUntraced(function* (
  file: FileSystem.File,
  frame: ZstdFrameMetadata,
): Effect.fn.Return<Uint8Array | null, PlatformError> {
  const bytes = new Uint8Array(frame.byteLength);
  let read = 0;
  while (read < frame.byteLength) {
    const count = yield* file.read(bytes.subarray(read), {
      position: BigInt(frame.startOffset + read),
    });
    if (count <= 0) return null;
    read += count;
  }
  return bytes;
});

function decompressionError(error: unknown): "corruptFrame" | "limitExceeded" {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { readonly code?: unknown }).code;
    if (code === "ERR_BUFFER_TOO_LARGE") return "limitExceeded";
  }
  return "corruptFrame";
}

function decompressZstdFrame(bytes: Uint8Array): Effect.Effect<ZstdDecompressResult> {
  return Effect.callback<ZstdDecompressResult>((resume) => {
    let settled = false;
    let stream: NodeZlib.ZstdDecompress | null = null;
    let onData: ((chunk: Uint8Array) => void) | null = null;
    let onError: (error: Error) => void = () => {};
    const onEnd: () => void = () => {
      finish({
        ok: true,
        output: concatByteChunks(chunks, total),
      });
    };
    const cleanup = () => {
      if (stream === null) return;
      if (onData !== null) stream.off("data", onData);
      stream.off("error", onError);
      stream.off("end", onEnd);
      if (!stream.destroyed) stream.destroy();
    };
    const finish = (result: ZstdDecompressResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resume(Effect.succeed(result));
    };
    const chunks: Uint8Array[] = [];
    let total = 0;
    onError = (error) => {
      finish({ ok: false, error: decompressionError(error) });
    };
    try {
      stream = NodeZlib.createZstdDecompress({ maxOutputLength: FRAME_LIMIT_BYTES });
      onData = (chunk) => {
        if (settled) return;
        total += chunk.byteLength;
        if (total > FRAME_LIMIT_BYTES) {
          finish({ ok: false, error: "limitExceeded" });
          return;
        }
        chunks.push(chunk);
      };
      stream.on("data", onData);
      stream.once("error", onError);
      stream.once("end", onEnd);
      stream.end(bytes);
    } catch (error) {
      finish({ ok: false, error: decompressionError(error) });
    }
    return Effect.sync(() => {
      if (settled) return;
      settled = true;
      cleanup();
    });
  });
}

function outputLineMetrics(
  output: Uint8Array,
  existingLength: number,
): { readonly tooLong: boolean; readonly completeLines: number } {
  let currentLength = existingLength;
  let segmentStart = 0;
  let completeLines = 0;
  while (segmentStart < output.length) {
    const newline = output.indexOf(10, segmentStart);
    if (newline < 0) break;
    if (currentLength + (newline - segmentStart) > LINE_LIMIT_BYTES) {
      return { tooLong: true, completeLines };
    }
    currentLength = 0;
    completeLines += 1;
    segmentStart = newline + 1;
  }
  return {
    tooLong: currentLength + (output.length - segmentStart) > LINE_LIMIT_BYTES,
    completeLines,
  };
}

function consumeOutputLines(
  state: ProjectionState,
  output: Uint8Array,
  directoryName: string,
  line: LineBuffer,
  limits: SourceScanLimits,
): "ok" | "headerInvalid" {
  let cursor = 0;
  while (cursor < output.length) {
    const newline = output.indexOf(10, cursor);
    if (newline < 0) {
      const segment = output.subarray(cursor);
      if (segment.length > 0) {
        line.chunks.push(segment);
        line.length += segment.length;
      }
      return "ok";
    }
    const segment = output.subarray(cursor, newline);
    if (segment.length > 0) {
      line.chunks.push(segment);
      line.length += segment.length;
    }
    if (line.length > 0) {
      let lineBytes =
        line.chunks.length === 1 ? line.chunks[0]! : concatByteChunks(line.chunks, line.length);
      if (lineBytes.byteLength > 0 && lineBytes[lineBytes.byteLength - 1] === 13) {
        lineBytes = lineBytes.subarray(0, lineBytes.byteLength - 1);
      }
      if (lineBytes.byteLength > 0) {
        const result = processLine(state, lineBytes, directoryName, limits);
        if (result === "headerInvalid") return "headerInvalid";
      }
    }
    resetLineBuffer(line);
    cursor = newline + 1;
  }
  return "ok";
}

function applyZstdFrameOutput(
  state: ZstdApplyState,
  output: Uint8Array,
  frameEndOffset: number,
  directoryName: string,
  limits: SourceScanLimits,
): void {
  const endsClean =
    output.length === 0 ? state.line.length === 0 : output[output.length - 1] === 10;
  const metrics = outputLineMetrics(output, state.line.length);
  if (metrics.tooLong) {
    state.stableError = "limitExceeded";
    state.dirty = null;
    state.dirtyFrameCount = state.committedFrameCount;
    resetLineBuffer(state.line);
    return;
  }
  if (metrics.completeLines > limits.remainingLines) {
    limits.limited = true;
    state.stableError = "limitExceeded";
    state.dirty = null;
    state.dirtyFrameCount = state.committedFrameCount;
    resetLineBuffer(state.line);
    return;
  }
  limits.remainingLines -= metrics.completeLines;
  let working: ProjectionState;
  if (state.dirty !== null) {
    working = state.dirty;
  } else if (endsClean) {
    if (state.committed.header === null) {
      working = cloneProjection(state.committed);
    } else {
      working = state.committed;
    }
  } else {
    state.dirty = cloneProjection(state.committed);
    state.dirtyFrameCount = state.committedFrameCount;
    working = state.dirty;
  }
  const baseFrameCount = state.dirty !== null ? state.dirtyFrameCount : state.committedFrameCount;
  const result = consumeOutputLines(working, output, directoryName, state.line, limits);
  if (result === "headerInvalid") {
    state.committed = freshProjection();
    state.committedOffset = 0;
    state.committedFrameCount = 0;
    state.dirty = null;
    state.dirtyFrameCount = 0;
    state.stableError = "headerInvalid";
    resetLineBuffer(state.line);
    return;
  }
  const nextFrameCount = baseFrameCount + 1;
  if (endsClean) {
    state.committed = working;
    state.committedOffset = frameEndOffset;
    state.committedFrameCount = nextFrameCount;
    state.dirty = null;
    state.dirtyFrameCount = nextFrameCount;
  } else {
    state.dirty = working;
    state.dirtyFrameCount = nextFrameCount;
  }
  if (limits.limited) {
    state.stableError = "limitExceeded";
    state.dirty = null;
    state.dirtyFrameCount = state.committedFrameCount;
    resetLineBuffer(state.line);
  }
}

const scanZstdContent = Effect.fnUntraced(function* (
  file: FileSystem.File,
  snapshotSize: number,
  startOffset: number,
  startState: ProjectionState,
  startFrameCount: number,
  directoryName: string,
  limits: SourceScanLimits,
): Effect.fn.Return<ScanResult, PlatformError> {
  const cursor = makeZstdCursor(file, startOffset, snapshotSize);
  const state: ZstdApplyState = {
    committed: startState,
    committedOffset: startOffset,
    committedFrameCount: startFrameCount,
    dirty: null,
    dirtyFrameCount: startFrameCount,
    line: { chunks: [], length: 0 },
    stableError: null,
  };
  let pendingFrame: ZstdFrameMetadata | null = null;
  let sawCompleteFrame = false;
  let limitReached = false;

  while (state.stableError === null) {
    if (limits.limited && (pendingFrame !== null || cursorHasMore(cursor))) {
      state.stableError = "limitExceeded";
      limitReached = true;
      break;
    }
    const frames: ZstdFrameMetadata[] = [];
    let weight = 0;
    let terminal:
      | { readonly kind: "eof" | "torn" }
      | { readonly kind: "error"; readonly error: "corruptFrame" | "limitExceeded" }
      | null = null;
    if (pendingFrame !== null) {
      const appliedFrames =
        state.dirty !== null ? state.dirtyFrameCount : state.committedFrameCount;
      if (appliedFrames + frames.length >= MAX_FRAMES_PER_FILE) {
        terminal = { kind: "error", error: "limitExceeded" };
      } else {
        frames.push(pendingFrame);
        weight += pendingFrame.byteLength + pendingFrame.outputUpperBound;
      }
      pendingFrame = null;
    }
    while (frames.length < MAX_FRAME_CONCURRENCY && terminal === null) {
      const read = yield* readOneZstdFrame(cursor);
      if (read.kind === "eof" || read.kind === "torn") {
        terminal = { kind: read.kind };
        break;
      }
      if (read.kind === "error") {
        terminal = { kind: "error", error: read.error };
        break;
      }
      const appliedFrames =
        state.dirty !== null ? state.dirtyFrameCount : state.committedFrameCount;
      if (appliedFrames + frames.length >= MAX_FRAMES_PER_FILE) {
        terminal = { kind: "error", error: "limitExceeded" };
        break;
      }
      const frameWeight = read.frame.byteLength + read.frame.outputUpperBound;
      if (weight + frameWeight > GLOBAL_FRAME_BUDGET_BYTES && frames.length > 0) {
        pendingFrame = read.frame;
        break;
      }
      frames.push(read.frame);
      weight += frameWeight;
    }

    if (frames.length > 0 && limits.limited) {
      state.stableError = "limitExceeded";
      limitReached = true;
      break;
    }
    if (frames.length > 0) {
      yield* frameByteBudget.withPermits(weight)(
        Effect.gen(function* () {
          const frameBytes = yield* Effect.forEach(
            frames,
            (frame) => readZstdFrameBytes(file, frame),
            {
              concurrency: MAX_FRAME_CONCURRENCY,
            },
          );
          if (frameBytes.some((bytes) => bytes === null)) {
            state.stableError = "corruptFrame";
            return;
          }
          const results = yield* Effect.forEach(
            frameBytes,
            (bytes) => decompressZstdFrame(bytes!),
            {
              concurrency: MAX_FRAME_CONCURRENCY,
            },
          );
          for (let index = 0; index < frames.length; index++) {
            const result = results[index]!;
            const frame = frames[index]!;
            if (limits.limited) {
              state.stableError = "limitExceeded";
              limitReached = true;
              break;
            }
            if (!result.ok || result.output === undefined) {
              state.stableError = result.error ?? "corruptFrame";
              break;
            }
            sawCompleteFrame = true;
            applyZstdFrameOutput(state, result.output, frame.endOffset, directoryName, limits);
            if (limits.limited) limitReached = true;
            if (state.stableError !== null) break;
          }
        }),
      );
    } else if (terminal?.kind === "error") {
      state.stableError = terminal.error;
    }

    if (state.stableError !== null) break;
    if (terminal !== null) {
      if (terminal.kind === "error") state.stableError = terminal.error;
      break;
    }
    if (frames.length === 0) break;
  }

  if (state.stableError === null && state.committed.header === null) {
    if (snapshotSize === 0 || sawCompleteFrame || state.committedFrameCount > startFrameCount) {
      state.committed = freshProjection();
      state.committedOffset = 0;
      state.committedFrameCount = 0;
      state.stableError = "headerInvalid";
    }
  }
  if (state.stableError !== null || state.dirty !== null || state.line.length > 0) {
    state.dirty = null;
    state.dirtyFrameCount = state.committedFrameCount;
    resetLineBuffer(state.line);
  }
  return {
    state: state.committed,
    offset: state.committedOffset,
    frameCount: state.committedFrameCount,
    stableError: state.stableError,
    limitReached,
  };
});

function processBufferedLine(
  state: ProjectionState,
  line: LineBuffer,
  directoryName: string,
  limits: SourceScanLimits,
): LineResult {
  if (line.length === 0) return "ok";
  let bytes =
    line.chunks.length === 1 ? line.chunks[0]! : concatByteChunks(line.chunks, line.length);
  if (bytes.byteLength > 0 && bytes[bytes.byteLength - 1] === 13) {
    bytes = bytes.subarray(0, bytes.byteLength - 1);
  }
  return bytes.byteLength === 0 ? "ok" : processLine(state, bytes, directoryName, limits);
}

const scanPlainContent = Effect.fnUntraced(function* (
  file: FileSystem.File,
  snapshotSize: number,
  startOffset: number,
  startState: ProjectionState,
  startFrameCount: number,
  directoryName: string,
  limits: SourceScanLimits,
): Effect.fn.Return<ScanResult, PlatformError> {
  const state = startState;
  const line: LineBuffer = { chunks: [], length: 0 };
  let offset = startOffset;
  let stableError: StableError | null = null;
  let limitReached = false;
  let position = startOffset;
  while (position < snapshotSize && stableError === null) {
    if (limits.limited) {
      stableError = "limitExceeded";
      limitReached = true;
      break;
    }
    const wanted = Math.min(READ_CHUNK_BYTES, snapshotSize - position);
    const buffer = new Uint8Array(wanted);
    const count = yield* file.read(buffer, { position: BigInt(position) });
    if (count <= 0) break;
    const chunk = count === wanted ? buffer : buffer.subarray(0, count);
    yield* Effect.yieldNow;
    let cursor = 0;
    while (cursor < chunk.length && stableError === null) {
      const newline = chunk.indexOf(10, cursor);
      const segmentEnd = newline < 0 ? chunk.length : newline;
      const segmentLength = segmentEnd - cursor;
      if (line.length + segmentLength > LINE_LIMIT_BYTES) {
        stableError = "limitExceeded";
        resetLineBuffer(line);
        break;
      }
      if (segmentLength > 0) {
        line.chunks.push(chunk.subarray(cursor, segmentEnd));
        line.length += segmentLength;
      }
      if (newline < 0) break;
      if (limits.limited || limits.remainingLines <= 0) {
        limits.limited = true;
        stableError = "limitExceeded";
        limitReached = true;
        resetLineBuffer(line);
        break;
      }
      limits.remainingLines -= 1;
      const result = processBufferedLine(state, line, directoryName, limits);
      resetLineBuffer(line);
      if (result === "headerInvalid") {
        Object.assign(state, freshProjection());
        offset = 0;
        stableError = "headerInvalid";
        break;
      }
      offset = position + newline + 1;
      cursor = newline + 1;
      if (limits.limited) {
        stableError = "limitExceeded";
        limitReached = true;
        break;
      }
    }
    position += chunk.length;
  }
  if (stableError === null && state.header === null) {
    Object.assign(state, freshProjection());
    offset = 0;
    stableError = "headerInvalid";
  }
  return {
    state,
    offset,
    frameCount: startFrameCount,
    stableError,
    limitReached,
  };
});

const readTailGuard = Effect.fnUntraced(function* (
  file: FileSystem.File,
  offset: number,
): Effect.fn.Return<string | null, PlatformError> {
  if (offset <= 0) return "";
  const start = Math.max(0, offset - GUARD_BYTES);
  const length = offset - start;
  const bytes = new Uint8Array(length);
  let read = 0;
  while (read < length) {
    const buffer = new Uint8Array(length - read);
    const count = yield* file.read(buffer, { position: BigInt(start + read) });
    if (count <= 0) return null;
    bytes.set(buffer.subarray(0, count), read);
    read += count;
  }
  return hashHex(bytes);
});

function cachedFileMatchesDiscovery(
  state: FileCacheState | undefined,
  file: DiscoveredFile,
): state is FileCacheState {
  return (
    state !== undefined &&
    state.path === file.path &&
    state.projectDirName === file.projectDirName &&
    state.sessionDirName === file.sessionDirName &&
    state.generation === file.generation &&
    state.compressed === file.compressed
  );
}

function identityFromCacheState(state: FileCacheState): FileIdentity {
  return {
    type: "File",
    dev: state.dev,
    ino: state.ino,
    birthtimeMs: state.birthtimeMs,
    size: state.size,
    mtimeMs: state.mtimeMs,
  };
}

function makeFileCacheState(
  file: DiscoveredFile,
  identity: FileIdentity,
  scan: ScanResult,
  guard: string,
  nowMs: number,
): FileCacheState {
  const projection = scan.state;
  return {
    path: file.path,
    projectDirName: file.projectDirName,
    sessionDirName: file.sessionDirName,
    lastUsedAtMs: nowMs,
    generation: file.generation,
    compressed: file.compressed,
    dev: identity.dev,
    ino: identity.ino,
    birthtimeMs: identity.birthtimeMs,
    size: identity.size,
    mtimeMs: identity.mtimeMs,
    offset: scan.offset,
    frameCount: scan.frameCount,
    guard,
    header: projection.header === null ? null : { ...projection.header },
    lastSeenSeq: projection.lastSeenSeq,
    lastKnownTimeMs: projection.lastKnownTimeMs,
    seedPassed: projection.seedPassed,
    inheritedCut: projection.inheritedCut,
    retryOpenPair: projection.retryOpenPair === null ? null : { ...projection.retryOpenPair },
    route: { ...projection.route },
    nextOrdinal: projection.nextOrdinal,
    finalized: projection.finalized.map(cloneSlot),
    pending: projection.pending === null ? null : cloneSlot(projection.pending),
    malformedRecords: [...projection.malformedRecords],
    stableError: scan.stableError,
  };
}

const readSessionFile = Effect.fnUntraced(function* (
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  file: DiscoveredFile,
  previousCandidate: FileCacheState | undefined,
  forceReset: boolean,
  nowMs: number,
  limits: SourceScanLimits,
): Effect.fn.Return<FileReadOutcome> {
  const previous = cachedFileMatchesDiscovery(previousCandidate, file)
    ? previousCandidate
    : undefined;
  if (
    !forceReset &&
    previous !== undefined &&
    sameFileSnapshot(identityFromCacheState(previous), file.identity)
  ) {
    return {
      path: file.path,
      state: { ...previous, lastUsedAtMs: nowMs },
      coverage: true,
      stableError: previous.stableError,
      limitReached: false,
    };
  }

  const platform = yield* HostProcess.Platform;
  const sessionPath = path.dirname(file.path);
  const projectPath = path.dirname(sessionPath);
  const sessionsPath = path.dirname(projectPath);
  const verifyLocation = () =>
    Effect.gen(function* () {
      for (const [directoryPath, expectedIdentity] of [
        [sessionPath, file.sessionIdentity],
        [projectPath, file.projectIdentity],
        [sessionsPath, file.sessionsIdentity],
      ] as const) {
        const stat = yield* fileSystem.lstat(directoryPath).pipe(Effect.result);
        if (Result.isFailure(stat)) return false;
        const current = fileIdentityFromInfo(stat.success);
        if (
          current === null ||
          current.type !== "Directory" ||
          expectedIdentity.type !== "Directory" ||
          !sameCoreIdentity(current, expectedIdentity)
        ) {
          return false;
        }
      }
      const canonical = yield* fileSystem.realPath(file.path).pipe(Effect.result);
      return Result.isSuccess(canonical) && samePath(canonical.success, file.path, platform);
    });
  const failed: FileReadOutcome = {
    path: file.path,
    state: previous ?? null,
    coverage: false,
    stableError: previous?.stableError ?? null,
    limitReached: false,
  };
  if (!(yield* verifyLocation())) return failed;

  const opened = yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* fileSystem.open(file.path, {
        flag: "r",
        ...(platform === "win32" ? {} : { noFollow: true }),
      });
      const initial = fileIdentityFromInfo(yield* handle.stat);
      if (initial === null || !sameFileSnapshot(initial, file.identity)) {
        return { kind: "unstable" as const };
      }
      const openedCanonical = yield* fileSystem.realPath(file.path).pipe(Effect.result);
      if (
        Result.isFailure(openedCanonical) ||
        !samePath(openedCanonical.success, file.path, platform)
      ) {
        return { kind: "unstable" as const };
      }
      let startState = freshProjection();
      let startOffset = 0;
      let startFrameCount = 0;
      if (!forceReset && previous !== undefined) {
        const cachedIdentity = identityFromCacheState(previous);
        if (
          sameCoreIdentity(initial, cachedIdentity) &&
          initial.size > previous.size &&
          initial.mtimeMs >= previous.mtimeMs
        ) {
          const guard = yield* readTailGuard(handle, previous.offset);
          if (guard !== null && guard === previous.guard) {
            startState = projectionFromFile(previous);
            startOffset = previous.offset;
            startFrameCount = previous.frameCount;
          }
        }
      }
      const scan = file.compressed
        ? yield* scanZstdContent(
            handle,
            initial.size,
            startOffset,
            startState,
            startFrameCount,
            file.sessionDirName,
            limits,
          )
        : yield* scanPlainContent(
            handle,
            initial.size,
            startOffset,
            startState,
            startFrameCount,
            file.sessionDirName,
            limits,
          );
      const guard = yield* readTailGuard(handle, scan.offset);
      if (guard === null) return { kind: "unstable" as const };
      const endIdentity = fileIdentityFromInfo(yield* handle.stat);
      if (endIdentity === null || !sameFileSnapshot(endIdentity, initial)) {
        return { kind: "unstable" as const };
      }
      if (!(yield* verifyLocation())) return { kind: "unstable" as const };
      const pathStat = yield* fileSystem.lstat(file.path).pipe(Effect.result);
      if (Result.isFailure(pathStat)) return { kind: "unstable" as const };
      const endPathIdentity = fileIdentityFromInfo(pathStat.success);
      if (endPathIdentity === null || !sameFileSnapshot(endPathIdentity, initial)) {
        return { kind: "unstable" as const };
      }
      return {
        kind: "ok" as const,
        state: makeFileCacheState(file, initial, scan, guard, nowMs),
        stableError: scan.stableError,
        limitReached: scan.limitReached,
      };
    }),
  ).pipe(Effect.result);

  if (Result.isFailure(opened) || opened.success.kind !== "ok") {
    return failed;
  }
  return {
    path: file.path,
    state: opened.success.state,
    coverage: true,
    stableError: opened.success.stableError,
    limitReached: opened.success.limitReached,
  };
});

interface DirectorySnapshot {
  readonly entries: ReadonlyArray<FileSystem.DirectoryEntry>;
  readonly identity: FileIdentity;
}

const readDirectorySnapshot = Effect.fnUntraced(function* (
  fileSystem: FileSystem.FileSystem,
  directory: string,
  maxEntriesToSort: number = MAX_DISCOVERY_ENTRIES_PER_SOURCE,
): Effect.fn.Return<DirectorySnapshot, PlatformError> {
  const entries = yield* fileSystem.readDirectoryEntries(directory);
  const info = fileIdentityFromInfo(yield* fileSystem.lstat(directory));
  return {
    entries:
      entries.length > maxEntriesToSort
        ? entries
        : [...entries].sort((left, right) => compareCodePoints(left.name, right.name)),
    identity: info ?? {
      type: "Unknown",
      dev: "",
      ino: null,
      birthtimeMs: null,
      size: 0,
      mtimeMs: 0,
    },
  };
});

function sameDirectoryEntries(
  left: ReadonlyArray<FileSystem.DirectoryEntry>,
  right: ReadonlyArray<FileSystem.DirectoryEntry>,
): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const leftEntry = left[index]!;
    const rightEntry = right[index]!;
    if (leftEntry.name !== rightEntry.name || leftEntry.type !== rightEntry.type) return false;
  }
  return true;
}

const directoryChanged = Effect.fnUntraced(function* (
  fileSystem: FileSystem.FileSystem,
  directory: string,
  initial: DirectorySnapshot,
): Effect.fn.Return<boolean> {
  const current = yield* readDirectorySnapshot(fileSystem, directory, initial.entries.length).pipe(
    Effect.result,
  );
  if (Result.isFailure(current)) return true;
  return (
    !sameDirectorySnapshot(initial.identity, current.success.identity) ||
    !sameDirectoryEntries(initial.entries, current.success.entries)
  );
});

function isSafeDirectoryEntryName(name: string): boolean {
  return (
    name.length > 0 &&
    name !== "." &&
    name !== ".." &&
    !name.includes("/") &&
    !name.includes("\\") &&
    !name.includes("\u0000")
  );
}

type DiscoveryOutcome =
  | { readonly kind: "missing" }
  | { readonly kind: "failed" }
  | DiscoveryResult;

const discoverSessionFiles = Effect.fnUntraced(function* (
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  platform: NodeJS.Platform,
  root: string,
): Effect.fn.Return<DiscoveryOutcome> {
  const sessionsPath = path.join(root, "sessions");
  const sessionsStat = yield* fileSystem.lstat(sessionsPath).pipe(Effect.result);
  if (Result.isFailure(sessionsStat)) {
    return platformErrorTag(sessionsStat.failure) === "NotFound"
      ? ({ kind: "missing" } as const)
      : ({ kind: "failed" } as const);
  }
  const sessionsInfo = fileIdentityFromInfo(sessionsStat.success);
  if (sessionsInfo === null || sessionsInfo.type !== "Directory") {
    return { kind: "failed" } as const;
  }
  const sessionsReal = yield* fileSystem.realPath(sessionsPath).pipe(Effect.result);
  if (Result.isFailure(sessionsReal) || !samePath(sessionsReal.success, sessionsPath, platform)) {
    return { kind: "failed" } as const;
  }
  const sessionsSnapshot = yield* readDirectorySnapshot(
    fileSystem,
    sessionsPath,
    MAX_DISCOVERY_ENTRIES_PER_SOURCE - 1,
  ).pipe(Effect.result);
  if (Result.isFailure(sessionsSnapshot)) return { kind: "failed" } as const;
  if (!sameDirectorySnapshot(sessionsInfo, sessionsSnapshot.success.identity)) {
    return { kind: "failed" } as const;
  }

  const files: DiscoveredFile[] = [];
  const blockedScopes: Array<{
    readonly projectDirName: string;
    readonly sessionDirName: string;
  }> = [];
  let coverage = true;
  let limitReached = false;
  let enumerated = 0;
  let remainingDiscoveryWork = MAX_DISCOVERY_ENTRIES_PER_SOURCE;
  const reserveDiscoveryWork = (amount: number): boolean => {
    if (amount > remainingDiscoveryWork) {
      coverage = false;
      limitReached = true;
      return false;
    }
    remainingDiscoveryWork -= amount;
    return true;
  };
  if (!reserveDiscoveryWork(1 + sessionsSnapshot.success.entries.length)) {
    return { kind: "ok", files, coverage, limitReached, blockedScopes };
  }

  projects: for (const projectEntry of sessionsSnapshot.success.entries) {
    if (remainingDiscoveryWork <= 0) {
      coverage = false;
      limitReached = true;
      break;
    }
    enumerated += 1;
    if (enumerated % 256 === 0) yield* Effect.yieldNow;
    if (!isSafeDirectoryEntryName(projectEntry.name)) continue;
    if (projectEntry.type !== "Directory" && projectEntry.type !== "Unknown") continue;
    const projectPath = path.join(sessionsPath, projectEntry.name);
    const projectStatResult = yield* fileSystem.lstat(projectPath).pipe(Effect.result);
    if (Result.isFailure(projectStatResult)) {
      coverage = false;
      continue;
    }
    const projectInfo = fileIdentityFromInfo(projectStatResult.success);
    if (projectInfo === null || projectInfo.type !== "Directory") continue;
    const projectReal = yield* fileSystem.realPath(projectPath).pipe(Effect.result);
    if (Result.isFailure(projectReal)) {
      coverage = false;
      continue;
    }
    if (!samePath(projectReal.success, projectPath, platform)) continue;
    const projectSnapshot = yield* readDirectorySnapshot(
      fileSystem,
      projectPath,
      remainingDiscoveryWork - 1,
    ).pipe(Effect.result);
    if (Result.isFailure(projectSnapshot)) {
      coverage = false;
      continue;
    }
    if (!sameDirectorySnapshot(projectInfo, projectSnapshot.success.identity)) {
      coverage = false;
      continue;
    }
    if (!reserveDiscoveryWork(1 + projectSnapshot.success.entries.length)) {
      break projects;
    }

    for (const sessionEntry of projectSnapshot.success.entries) {
      if (remainingDiscoveryWork <= 0) {
        coverage = false;
        limitReached = true;
        break projects;
      }
      enumerated += 1;
      if (enumerated % 256 === 0) yield* Effect.yieldNow;
      if (!isSafeDirectoryEntryName(sessionEntry.name)) continue;
      if (sessionEntry.type !== "Directory" && sessionEntry.type !== "Unknown") continue;
      const sessionPath = path.join(projectPath, sessionEntry.name);
      const sessionStatResult = yield* fileSystem.lstat(sessionPath).pipe(Effect.result);
      if (Result.isFailure(sessionStatResult)) {
        coverage = false;
        continue;
      }
      const sessionInfo = fileIdentityFromInfo(sessionStatResult.success);
      if (sessionInfo === null || sessionInfo.type !== "Directory") continue;
      const sessionReal = yield* fileSystem.realPath(sessionPath).pipe(Effect.result);
      if (Result.isFailure(sessionReal)) {
        coverage = false;
        continue;
      }
      if (!samePath(sessionReal.success, sessionPath, platform)) continue;
      const sessionSnapshot = yield* readDirectorySnapshot(
        fileSystem,
        sessionPath,
        remainingDiscoveryWork - 1,
      ).pipe(Effect.result);
      if (Result.isFailure(sessionSnapshot)) {
        coverage = false;
        continue;
      }
      if (!sameDirectorySnapshot(sessionInfo, sessionSnapshot.success.identity)) {
        coverage = false;
        continue;
      }
      if (!reserveDiscoveryWork(1 + sessionSnapshot.success.entries.length)) {
        break projects;
      }

      const candidates: Array<{
        readonly path: string;
        readonly generation: string;
        readonly compressed: boolean;
      }> = [];
      for (const fileEntry of sessionSnapshot.success.entries) {
        enumerated += 1;
        if (enumerated % 256 === 0) yield* Effect.yieldNow;
        if (!isSafeDirectoryEntryName(fileEntry.name)) continue;
        const match = SESSION_FILE_PATTERN.exec(fileEntry.name);
        if (match === null || match[0] !== fileEntry.name) continue;
        if (fileEntry.type !== "File" && fileEntry.type !== "Unknown") continue;
        candidates.push({
          path: path.join(sessionPath, fileEntry.name),
          generation: match[1] ?? "0",
          compressed: match[2] !== undefined,
        });
      }
      candidates.sort(
        (left, right) =>
          compareGeneration(right.generation, left.generation) ||
          Number(right.compressed) - Number(left.compressed) ||
          compareCodePoints(left.path, right.path),
      );
      for (const candidate of candidates) {
        const fileStatResult = yield* fileSystem.lstat(candidate.path).pipe(Effect.result);
        if (Result.isFailure(fileStatResult)) {
          coverage = false;
          blockedScopes.push({
            projectDirName: projectEntry.name,
            sessionDirName: sessionEntry.name,
          });
          break;
        }
        const identity = fileIdentityFromInfo(fileStatResult.success);
        if (identity === null || identity.type !== "File") continue;
        if (files.length >= MAX_FILES_PER_SOURCE) {
          coverage = false;
          limitReached = true;
          break projects;
        }
        files.push({
          ...candidate,
          projectDirName: projectEntry.name,
          sessionDirName: sessionEntry.name,
          identity,
          sessionsIdentity: sessionsInfo,
          projectIdentity: projectInfo,
          sessionIdentity: sessionInfo,
        });
        break;
      }
      if (yield* directoryChanged(fileSystem, sessionPath, sessionSnapshot.success)) {
        coverage = false;
      }
    }
    if (yield* directoryChanged(fileSystem, projectPath, projectSnapshot.success)) {
      coverage = false;
    }
  }
  if (
    !limitReached &&
    (yield* directoryChanged(fileSystem, sessionsPath, sessionsSnapshot.success))
  ) {
    coverage = false;
  }
  files.sort((left, right) => compareCodePoints(left.path, right.path));
  return { kind: "ok", files, coverage, limitReached, blockedScopes };
});

const DSH_SESSIONS_MISSING_MESSAGE = "DSH sessions directory is missing.";
const DSH_SESSIONS_FAILED_MESSAGE = "DSH sessions could not be read.";
const DSH_SCAN_INCOMPLETE_MESSAGE = "Some DSH session history could not be scanned completely.";
const DSH_SOURCE_LIMIT_MESSAGE =
  "DSH usage scan reached its local resource limit; some records may be missing.";
const DSH_RECORD_LIMIT_MESSAGE = `DSH usage was limited to ${MAX_RECORDS_PER_SOURCE} records.`;
const DSH_MALFORMED_LIMIT_MESSAGE = `DSH malformed record details were limited to ${MAX_MALFORMED_RECORDS_PER_SOURCE} entries.`;

interface BuiltUsageScan {
  readonly scan: ProviderUsageScan;
  readonly recordLimitReached: boolean;
}

function recordModelForSlot(slot: CachedSlot): string {
  if (slot.provider !== null && slot.model !== null) return `${slot.provider}/${slot.model}`;
  if (slot.model !== null) return slot.model;
  if (slot.provider !== null) return `${slot.provider}/unknown`;
  return "unknown";
}

function scopeHexFor(
  root: string,
  projectDirName: string,
  sessionDirName: string,
  platform: NodeJS.Platform,
): string {
  const normalize = (value: string) => (platform === "win32" ? value.toLowerCase() : value);
  return hashHex(
    `${normalize(root)}\u0000${normalize(projectDirName)}\u0000${normalize(sessionDirName)}`,
  );
}

function usageRecordForSlot(
  state: FileCacheState,
  slot: CachedSlot,
  scopeHex: string,
): UsageRecord {
  return {
    provider: PROVIDER,
    timestampMs: slot.timestampMs,
    model: recordModelForSlot(slot),
    ...(slot.model === null ? {} : { rateModel: slot.model }),
    sessionId: state.header?.id ?? fallbackSessionId(state.sessionDirName),
    totals: { ...slot.totals },
    reportedCostUsd: null,
    speed: "standard",
    dedupeKey: `dsh:${scopeHex}:${slot.ordinal}`,
  };
}

interface UsageCandidate {
  readonly fileIndex: number;
  readonly slotIndex: number;
  readonly timestampMs: number;
  readonly ordinal: number;
}

interface MalformedCandidate {
  readonly fileIndex: number;
  readonly entryIndex: number;
  readonly timestampMs: number;
}

function compareUsageCandidates(left: UsageCandidate, right: UsageCandidate): number {
  return (
    left.timestampMs - right.timestampMs ||
    left.ordinal - right.ordinal ||
    left.fileIndex - right.fileIndex ||
    left.slotIndex - right.slotIndex
  );
}

function compareMalformedCandidates(left: MalformedCandidate, right: MalformedCandidate): number {
  return (
    left.timestampMs - right.timestampMs ||
    left.entryIndex - right.entryIndex ||
    left.fileIndex - right.fileIndex
  );
}

function pushNewestCandidate<T>(
  heap: T[],
  candidate: T,
  limit: number,
  compare: (left: T, right: T) => number,
): void {
  if (heap.length < limit) {
    heap.push(candidate);
    let index = heap.length - 1;
    while (index > 0) {
      const parent = (index - 1) >>> 1;
      if (compare(heap[parent]!, heap[index]!) <= 0) break;
      const moved = heap[parent]!;
      heap[parent] = heap[index]!;
      heap[index] = moved;
      index = parent;
    }
    return;
  }
  if (compare(candidate, heap[0]!) <= 0) return;
  heap[0] = candidate;
  let index = 0;
  while (true) {
    const left = index * 2 + 1;
    if (left >= heap.length) break;
    const right = left + 1;
    let smallest = left;
    if (right < heap.length && compare(heap[right]!, heap[left]!) < 0) smallest = right;
    if (compare(heap[index]!, heap[smallest]!) <= 0) break;
    const moved = heap[index]!;
    heap[index] = heap[smallest]!;
    heap[smallest] = moved;
    index = smallest;
  }
}

function buildInstanceUsageScan(
  instance: InstanceCacheState,
  root: string,
  windowStartMs: number,
  platform: NodeJS.Platform,
  refreshing: boolean,
): BuiltUsageScan {
  if (instance.sessionsMissing) {
    return {
      recordLimitReached: false,
      scan: {
        dir: root,
        status: "missing",
        message: DSH_SESSIONS_MISSING_MESSAGE,
        files: null,
        ...(refreshing ? { refreshing: true as const } : {}),
      },
    };
  }
  if (instance.sessionsFailed) {
    return {
      recordLimitReached: false,
      scan: {
        dir: root,
        status: "failed",
        message: DSH_SESSIONS_FAILED_MESSAGE,
        files: null,
        ...(refreshing ? { refreshing: true as const } : {}),
      },
    };
  }

  const orderedFiles = Object.values(instance.files).sort((left, right) =>
    compareCodePoints(left.path, right.path),
  );
  const recordCandidates: UsageCandidate[] = [];
  const malformedCandidates: MalformedCandidate[] = [];
  let totalEligibleRecords = 0;
  let totalEligibleMalformed = 0;
  let stableErrorCount = 0;
  let pendingSeedCount = 0;

  for (let fileIndex = 0; fileIndex < orderedFiles.length; fileIndex += 1) {
    const state = orderedFiles[fileIndex]!;
    const slotCount = state.finalized.length + (state.pending === null ? 0 : 1);
    for (let slotIndex = 0; slotIndex < slotCount; slotIndex += 1) {
      const slot =
        slotIndex < state.finalized.length ? state.finalized[slotIndex]! : state.pending!;
      if (slot.timestampMs < windowStartMs) continue;
      totalEligibleRecords += 1;
      pushNewestCandidate(
        recordCandidates,
        {
          fileIndex,
          slotIndex,
          timestampMs: slot.timestampMs,
          ordinal: slot.ordinal,
        },
        MAX_RECORDS_PER_SOURCE,
        compareUsageCandidates,
      );
    }
    for (let entryIndex = 0; entryIndex < state.malformedRecords.length; entryIndex += 1) {
      const timestampMs = state.malformedRecords[entryIndex]!;
      if (timestampMs < windowStartMs) continue;
      totalEligibleMalformed += 1;
      pushNewestCandidate(
        malformedCandidates,
        { fileIndex, entryIndex, timestampMs },
        MAX_MALFORMED_RECORDS_PER_SOURCE,
        compareMalformedCandidates,
      );
    }
    if (state.stableError !== null) stableErrorCount += 1;
    if (state.header?.isSeeded === true && !state.seedPassed) pendingSeedCount += 1;
  }

  const recordLimitReached = totalEligibleRecords > MAX_RECORDS_PER_SOURCE;
  const malformedLimitReached = totalEligibleMalformed > MAX_MALFORMED_RECORDS_PER_SOURCE;
  const selectedSlots = orderedFiles.map(() => [] as UsageCandidate[]);
  for (const candidate of recordCandidates) selectedSlots[candidate.fileIndex]!.push(candidate);
  for (const candidates of selectedSlots) {
    candidates.sort((left, right) => left.slotIndex - right.slotIndex);
  }
  const selectedMalformed = orderedFiles.map(() => [] as MalformedCandidate[]);
  for (const candidate of malformedCandidates) {
    selectedMalformed[candidate.fileIndex]!.push(candidate);
  }
  for (const candidates of selectedMalformed) {
    candidates.sort((left, right) => left.entryIndex - right.entryIndex);
  }
  const files = orderedFiles.map((state, fileIndex) => {
    const scopeHex = scopeHexFor(root, state.projectDirName, state.sessionDirName, platform);
    const records = selectedSlots[fileIndex]!.map((candidate) => {
      const slot =
        candidate.slotIndex < state.finalized.length
          ? state.finalized[candidate.slotIndex]!
          : state.pending!;
      return usageRecordForSlot(state, slot, scopeHex);
    });
    return {
      path: state.path,
      records,
      malformedRecords: selectedMalformed[fileIndex]!.map((candidate) => candidate.timestampMs),
    };
  });

  const partial =
    !instance.coverageComplete ||
    instance.sourceLimitReached ||
    stableErrorCount > 0 ||
    pendingSeedCount > 0 ||
    recordLimitReached ||
    malformedLimitReached;
  const messageParts: string[] = [];
  if (!instance.coverageComplete) messageParts.push(DSH_SCAN_INCOMPLETE_MESSAGE);
  if (instance.sourceLimitReached) messageParts.push(DSH_SOURCE_LIMIT_MESSAGE);
  if (stableErrorCount > 0) {
    messageParts.push(`${stableErrorCount} DSH session file(s) could not be read completely.`);
  }
  if (pendingSeedCount > 0) {
    messageParts.push(
      `${pendingSeedCount} seeded DSH session(s) are waiting for their inheritance boundary.`,
    );
  }
  if (recordLimitReached) messageParts.push(DSH_RECORD_LIMIT_MESSAGE);
  if (malformedLimitReached) messageParts.push(DSH_MALFORMED_LIMIT_MESSAGE);
  if (totalEligibleMalformed > 0) {
    messageParts.push(`${totalEligibleMalformed} malformed DSH usage record(s) were skipped.`);
  }
  const message = messageParts.join(" ");
  return {
    recordLimitReached,
    scan: {
      dir: root,
      status: partial ? "partial" : "ok",
      files,
      ...(message.length > 0 ? { message } : {}),
      ...(refreshing ? { refreshing: true as const } : {}),
    },
  };
}

function emptyRefreshingUsageScan(root: string): ProviderUsageScan {
  return { dir: root, status: "ok", files: [], refreshing: true };
}

function cloneCacheDocument(document: CacheDocument): CacheDocument {
  return {
    version: 1,
    instances: Object.fromEntries(
      Object.entries(document.instances).map(([instanceId, instance]) => [
        instanceId,
        { ...instance, files: { ...instance.files } },
      ]),
    ),
  };
}

function rootMemoryKey(stateKey: string, instanceId: string): string {
  return `${stateKey}\u0000${instanceId}`;
}

function trimCachedFiles(
  files: Record<string, FileCacheState>,
  cutoffMs: number,
): Record<string, FileCacheState> {
  if (cutoffMs <= 0) return files;
  return Object.fromEntries(
    Object.entries(files).map(([filePath, state]) => [
      filePath,
      trimFileStateForRetention(state, cutoffMs),
    ]),
  );
}

function writeCacheAtomically(
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  stateDir: string,
  cachePath: string,
  json: string,
  platform: NodeJS.Platform,
): Effect.Effect<boolean> {
  return Effect.gen(function* () {
    const dirInfoResult = yield* fileSystem.lstat(stateDir).pipe(Effect.result);
    if (Result.isFailure(dirInfoResult)) {
      if (platformErrorTag(dirInfoResult.failure) !== "NotFound") return false;
      const created = yield* fileSystem
        .makeDirectory(stateDir, { recursive: true, mode: 0o700 })
        .pipe(Effect.result);
      if (Result.isFailure(created)) return false;
    }
    const verifiedDir = yield* fileSystem.lstat(stateDir).pipe(Effect.result);
    if (Result.isFailure(verifiedDir) || verifiedDir.success.type !== "Directory") return false;
    const realDir = yield* fileSystem.realPath(stateDir).pipe(Effect.result);
    if (Result.isFailure(realDir) || !samePath(realDir.success, stateDir, platform)) return false;
    const targetResult = yield* fileSystem.lstat(cachePath).pipe(Effect.result);
    if (Result.isSuccess(targetResult)) {
      if (targetResult.success.type !== "File") return false;
    } else if (platformErrorTag(targetResult.failure) !== "NotFound") {
      return false;
    }

    const tempPath = path.join(
      stateDir,
      `.${DSH_CACHE_FILE_NAME}.${SecureRandom.uuidV4Unsafe()}.tmp`,
    );
    return yield* Effect.gen(function* () {
      const written = yield* Effect.scoped(
        Effect.gen(function* () {
          const opened = yield* fileSystem
            .open(tempPath, {
              flag: "wx",
              mode: 0o600,
              ...(platform === "win32" ? {} : { noFollow: true }),
            })
            .pipe(Effect.result);
          if (Result.isFailure(opened)) return false;
          const wrote = yield* opened.success
            .writeAll(textEncoder.encode(json))
            .pipe(Effect.result);
          if (Result.isFailure(wrote)) return false;
          const synced = yield* opened.success.sync.pipe(Effect.result);
          return Result.isSuccess(synced);
        }),
      );
      if (!written) return false;

      const finalDir = yield* fileSystem.lstat(stateDir).pipe(Effect.result);
      if (Result.isFailure(finalDir) || finalDir.success.type !== "Directory") return false;
      const finalRealDir = yield* fileSystem.realPath(stateDir).pipe(Effect.result);
      if (Result.isFailure(finalRealDir) || !samePath(finalRealDir.success, stateDir, platform)) {
        return false;
      }
      const finalTarget = yield* fileSystem.lstat(cachePath).pipe(Effect.result);
      if (Result.isSuccess(finalTarget)) {
        if (finalTarget.success.type !== "File") return false;
      } else if (platformErrorTag(finalTarget.failure) !== "NotFound") {
        return false;
      }
      const renamed = yield* fileSystem.rename(tempPath, cachePath).pipe(Effect.result);
      return Result.isSuccess(renamed);
    }).pipe(Effect.ensuring(fileSystem.remove(tempPath).pipe(Effect.ignore)));
  });
}

export type DshUsageReaderEnv = FileSystem.FileSystem | Path.Path;

export const dshUsageReader: ProviderUsageReader<AcpRegistrySettings, DshUsageReaderEnv> = {
  kind: "scan",
  provider: "dsh",
  appliesToInstance: (instance) =>
    instance.config !== undefined && isDshAcpRegistrySettings(instance.config),
  awaitPersisted: () => Effect.void,
  scan: Effect.fn("dshUsageReader.scan")(function* ({
    instances,
    windowStartMs,
    retentionCutoffMs,
    fromMemory,
    maxStaleMs,
    stateDir,
  }) {
    const path = yield* Path.Path;
    const platform = yield* HostProcess.Platform;
    const nowMs = yield* Clock.currentTimeMillis;
    const cutoff =
      Number.isFinite(retentionCutoffMs) && retentionCutoffMs > 0 ? retentionCutoffMs : 0;
    const resolvedStateDir = stateDir === undefined ? undefined : path.resolve(stateDir);
    const stateKey =
      resolvedStateDir === undefined
        ? NO_STATE_DIR_KEY
        : platform === "win32"
          ? resolvedStateDir.toLowerCase()
          : resolvedStateDir;
    let stateLock = stateDirLocks.get(stateKey);
    if (stateLock === undefined) {
      stateLock = Semaphore.makeUnsafe(1);
      stateDirLocks.set(stateKey, stateLock);
    }

    if (fromMemory === true) {
      return yield* stateLock.withPermits(1)(
        Effect.gen(function* () {
          const document =
            memoryDocuments.get(stateKey) ?? diskDocuments.get(stateKey) ?? emptyCacheDocument();
          const sources: ProviderUsageScan[] = [];
          for (const instance of instances) {
            const lexical = yield* resolveDshHomeLexical(instance.environment);
            const remembered = rememberedRoots.get(rootMemoryKey(stateKey, instance.instanceId));
            if (
              remembered === undefined ||
              (!samePath(remembered.lexical, lexical, platform) &&
                !samePath(remembered.canonical, lexical, platform))
            ) {
              sources.push(emptyRefreshingUsageScan(remembered?.canonical ?? lexical));
              continue;
            }
            const root = remembered.canonical;
            const cached = document.instances[instance.instanceId];
            if (
              cached === undefined ||
              !samePath(cached.root, root, platform) ||
              cached.retainedFromMs > cutoff
            ) {
              sources.push(emptyRefreshingUsageScan(root));
              continue;
            }
            sources.push(buildInstanceUsageScan(cached, root, windowStartMs, platform, true).scan);
          }
          return sources;
        }),
      );
    }

    const fileSystem = yield* FileSystem.FileSystem;
    return yield* stateLock.withPermits(1)(
      Effect.gen(function* () {
        if (resolvedStateDir !== undefined && !loadedStateDirs.has(stateKey)) {
          const loaded = yield* loadCacheDocument(
            fileSystem,
            path,
            resolvedStateDir,
            platform,
            nowMs,
          );
          diskDocuments.set(stateKey, loaded);
          memoryDocuments.set(stateKey, loaded);
          loadedStateDirs.add(stateKey);
        }
        const baseDocument =
          memoryDocuments.get(stateKey) ?? diskDocuments.get(stateKey) ?? emptyCacheDocument();
        const nextInstances = { ...cloneCacheDocument(baseDocument).instances };
        const sources: ProviderUsageScan[] = [];
        const scannedSourceIndexes: number[] = [];

        for (const instance of instances) {
          const lexical = yield* resolveDshHomeLexical(instance.environment);
          const realRoot = yield* fileSystem.realPath(lexical).pipe(Effect.result);
          const root = Result.isSuccess(realRoot) ? realRoot.success : lexical;
          rememberedRoots.set(rootMemoryKey(stateKey, instance.instanceId), {
            lexical,
            canonical: root,
          });
          const cachedCandidate = baseDocument.instances[instance.instanceId];
          const previous =
            cachedCandidate !== undefined && samePath(cachedCandidate.root, root, platform)
              ? cachedCandidate
              : undefined;

          if (
            maxStaleMs !== undefined &&
            previous !== undefined &&
            previous.coverageComplete &&
            previous.retainedFromMs <= cutoff &&
            previous.scannedAtMs !== null
          ) {
            const age = nowMs - previous.scannedAtMs;
            if (age >= 0 && age <= maxStaleMs) {
              sources.push(
                buildInstanceUsageScan(previous, root, windowStartMs, platform, false).scan,
              );
              continue;
            }
          }

          scannedSourceIndexes.push(sources.length);
          const discovery = yield* discoverSessionFiles(fileSystem, path, platform, root);
          let nextInstance: InstanceCacheState;

          if (discovery.kind === "missing") {
            nextInstance = {
              root,
              scannedAtMs: nowMs,
              lastWindowStartMs: windowStartMs,
              retainedFromMs: cutoff,
              coverageComplete: true,
              sourceLimitReached: false,
              sessionsMissing: true,
              sessionsFailed: false,
              files: {},
            };
          } else if (discovery.kind === "failed") {
            const retainedFromMs =
              previous !== undefined && previous.retainedFromMs <= cutoff
                ? Math.max(previous.retainedFromMs, cutoff)
                : (previous?.retainedFromMs ?? 0);
            nextInstance = {
              root,
              scannedAtMs: previous?.scannedAtMs ?? null,
              lastWindowStartMs: windowStartMs,
              retainedFromMs,
              coverageComplete: false,
              sourceLimitReached: false,
              sessionsMissing: false,
              sessionsFailed: true,
              files: trimCachedFiles(previous?.files ?? {}, retainedFromMs),
            };
          } else {
            const previousFiles = previous?.files ?? {};
            const forceReset = previous !== undefined && previous.retainedFromMs > cutoff;
            const limits = makeSourceScanLimits();
            let remainingScanBytes = MAX_SCANNED_BYTES_PER_SOURCE;
            let byteLimitReached = false;
            const scanOrder = [...discovery.files].sort(
              (left, right) =>
                right.identity.mtimeMs - left.identity.mtimeMs ||
                compareCodePoints(left.path, right.path),
            );
            const scanPlan: DiscoveredFile[] = [];
            for (const file of scanOrder) {
              const reservation = file.identity.size + GUARD_BYTES * 2;
              if (reservation > remainingScanBytes) {
                byteLimitReached = true;
                continue;
              }
              remainingScanBytes -= reservation;
              scanPlan.push(file);
            }
            const outcomes = yield* Effect.forEach(
              scanPlan,
              (file) =>
                readSessionFile(
                  fileSystem,
                  path,
                  file,
                  previousFiles[file.path],
                  forceReset,
                  nowMs,
                  limits,
                ),
              { concurrency: MAX_FILE_CONCURRENCY },
            );
            const outcomeByPath = new Map(
              outcomes.map((outcome) => [outcome.path, outcome] as const),
            );
            const sourceLimitReached =
              discovery.limitReached ||
              byteLimitReached ||
              limits.limited ||
              (previous?.sourceLimitReached === true &&
                outcomes.some((outcome) => outcome.state?.stableError === "limitExceeded"));
            const coverageComplete =
              discovery.coverage &&
              !sourceLimitReached &&
              outcomes.every((outcome) => outcome.coverage);
            const retainedFromMs = forceReset
              ? coverageComplete
                ? cutoff
                : (previous?.retainedFromMs ?? 0)
              : Math.max(previous?.retainedFromMs ?? 0, cutoff);
            const nextFiles: Record<string, FileCacheState> = { ...previousFiles };
            if (discovery.coverage) {
              const discoveredPaths = new Set(discovery.files.map((file) => file.path));
              for (const existingPath of Object.keys(nextFiles)) {
                if (!discoveredPaths.has(existingPath)) delete nextFiles[existingPath];
              }
            }
            for (const [existingPath, existingState] of Object.entries(nextFiles)) {
              if (
                discovery.blockedScopes.some(
                  (scope) =>
                    scope.projectDirName === existingState.projectDirName &&
                    scope.sessionDirName === existingState.sessionDirName,
                )
              ) {
                delete nextFiles[existingPath];
              }
            }
            for (let index = 0; index < discovery.files.length; index += 1) {
              const file = discovery.files[index]!;
              const outcome = outcomeByPath.get(file.path);
              if (outcome === undefined) continue;
              for (const [existingPath, existingState] of Object.entries(nextFiles)) {
                if (
                  existingPath !== file.path &&
                  existingState.projectDirName === file.projectDirName &&
                  existingState.sessionDirName === file.sessionDirName
                ) {
                  delete nextFiles[existingPath];
                }
              }
              if (outcome.state === null) delete nextFiles[file.path];
              else nextFiles[file.path] = outcome.state;
            }
            nextInstance = {
              root,
              scannedAtMs: coverageComplete ? nowMs : (previous?.scannedAtMs ?? null),
              lastWindowStartMs: windowStartMs,
              retainedFromMs,
              coverageComplete,
              sourceLimitReached,
              sessionsMissing: false,
              sessionsFailed: false,
              files: trimCachedFiles(nextFiles, retainedFromMs),
            };
          }

          nextInstances[instance.instanceId] = nextInstance;
          sources.push(
            buildInstanceUsageScan(nextInstance, root, windowStartMs, platform, false).scan,
          );
        }

        const fitted = fitCacheDocument({ version: 1, instances: nextInstances });
        const priorJson = assembleCacheJson(baseDocument.instances).json;
        const dirty = fitted.json !== priorJson;
        memoryDocuments.set(stateKey, fitted.document);
        let cacheWriteFailed = false;
        if (resolvedStateDir !== undefined && dirty) {
          const cachePath = path.join(resolvedStateDir, DSH_CACHE_FILE_NAME);
          cacheWriteFailed = !(yield* writeCacheAtomically(
            fileSystem,
            path,
            resolvedStateDir,
            cachePath,
            fitted.json,
            platform,
          ));
          if (!cacheWriteFailed) diskDocuments.set(stateKey, fitted.document);
        }
        if (cacheWriteFailed) {
          for (const index of scannedSourceIndexes) {
            const source = sources[index]!;
            sources[index] = {
              ...source,
              message:
                source.message === undefined
                  ? CACHE_WRITE_FAILURE_MESSAGE
                  : `${source.message} ${CACHE_WRITE_FAILURE_MESSAGE}`,
            };
          }
        }
        return sources;
      }),
    );
  }),
};
