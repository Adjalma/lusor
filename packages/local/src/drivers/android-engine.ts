import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { formatElements, type StructuredNode } from "@lusor/format";
import type { CaptureOutcome, CaptureReply, CaptureRequest } from "../device-driver.js";
import { AdbDriver } from "./adb.js";

const REMOTE_DEX = "/data/local/tmp/lusor-android-engine.dex";
const ENGINE_MAIN = "com.lusor.agent.LocalMain";
const ENGINE_DEFAULT_TIMEOUT_MS = 12_000;
const PUSH_DEX_TIMEOUT_MS = 30_000;
const SHUTDOWN_GRACE_MS = 250;
const PACKAGE_RESOURCE_ID = /^([A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+):id\//;

export interface AndroidEngineDriverOptions {
  dexPath?: string;
  requestTimeoutMs?: number;
  pushTimeoutMs?: number;
  shutdownTimeoutMs?: number;
}

interface PendingRequest {
  readonly id: string;
  readonly resolve: (reply: Record<string, unknown>) => void;
  readonly reject: (error: unknown) => void;
  readonly cleanup: () => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isExistingFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new Error("aborted");
}

function waitWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortReason(signal));
  return new Promise<T>((resolveValue, rejectValue) => {
    const onAbort = () => rejectValue(abortReason(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolveValue(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        rejectValue(error);
      },
    );
  });
}

function isStructuredNode(value: unknown): value is StructuredNode {
  if (!isRecord(value)) return false;
  if (typeof value.stable_id !== "string" || typeof value.class_name !== "string") return false;
  if (value.resource_id !== null && typeof value.resource_id !== "string") return false;
  if (value.text !== null && typeof value.text !== "string") return false;
  if (value.content_desc !== null && typeof value.content_desc !== "string") return false;
  if (typeof value.depth !== "number" || !Number.isFinite(value.depth)) return false;
  if (typeof value.visibility_pct !== "number" || !Number.isFinite(value.visibility_pct)) return false;
  if (!isRecord(value.bounds)) return false;
  const { left, top, right, bottom } = value.bounds;
  if (
    typeof left !== "number" || !Number.isFinite(left)
    || typeof top !== "number" || !Number.isFinite(top)
    || typeof right !== "number" || !Number.isFinite(right)
    || typeof bottom !== "number" || !Number.isFinite(bottom)
  ) {
    return false;
  }
  if (!isRecord(value.flags)) return false;
  return (
    typeof value.flags.clickable === "boolean"
    && typeof value.flags.focusable === "boolean"
    && typeof value.flags.checkable === "boolean"
    && typeof value.flags.scrollable === "boolean"
    && typeof value.flags.long_clickable === "boolean"
    && typeof value.flags.focused === "boolean"
    && typeof value.flags.enabled === "boolean"
  );
}

/** The bundled engine path, from LUSOR_ANDROID_ENGINE_DEX or this repo's build output. */
export function androidEngineDexPath(env: Record<string, string | undefined> = process.env): string | undefined {
  const configured = env.LUSOR_ANDROID_ENGINE_DEX?.trim();
  if (configured) return isExistingFile(configured) ? resolve(configured) : undefined;
  const here = dirname(fileURLToPath(import.meta.url));
  for (const candidate of [
    resolve(here, "../../../../apps/android-engine/out/classes.dex"),
    resolve(process.cwd(), "apps/android-engine/out/classes.dex"),
  ]) {
    if (isExistingFile(candidate)) return candidate;
  }
  return undefined;
}

/** Android package ids appear as the prefix of `resource_id` values; the most common one names the app. */
export function packageFromEngineNodes(nodes: readonly StructuredNode[]): string | undefined {
  const counts = new Map<string, number>();
  let systemUiCount = 0;
  for (const node of nodes) {
    const match = PACKAGE_RESOURCE_ID.exec(node.resource_id ?? "");
    if (!match) continue;
    const pkg = match[1]!;
    if (pkg === "com.android.systemui") {
      systemUiCount += 1;
      continue;
    }
    counts.set(pkg, (counts.get(pkg) ?? 0) + 1);
  }
  let best: string | undefined;
  let bestCount = 0;
  for (const [pkg, count] of counts) {
    if (count > bestCount) {
      best = pkg;
      bestCount = count;
    }
  }
  return best ?? (systemUiCount > 0 ? "com.android.systemui" : undefined);
}

function pushDex(
  adbPath: string,
  serial: string,
  dexPath: string,
  signal?: AbortSignal,
  timeoutMs = PUSH_DEX_TIMEOUT_MS,
): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortReason(signal));
  return new Promise((resolvePush, rejectPush) => {
    execFile(
      adbPath,
      ["-s", serial, "push", dexPath, REMOTE_DEX],
      { timeout: timeoutMs, signal },
      (error, _stdout, stderr) => {
        if (signal?.aborted) {
          rejectPush(abortReason(signal));
          return;
        }
        if (error) {
          rejectPush(new Error(stderr.trim() || error.message));
          return;
        }
        resolvePush();
      },
    );
  });
}

class EngineProcess {
  private current: PendingRequest | undefined;
  private chain: Promise<unknown> = Promise.resolve();
  private dead = false;
  private stopped = false;
  private nextRequestId = 0;
  private readonly lines: ReturnType<typeof createInterface>;
  private readonly exitPromise: Promise<void>;

  private constructor(private readonly child: ChildProcessWithoutNullStreams) {
    this.exitPromise = new Promise<void>((resolveExit) => {
      if (child.exitCode !== null) {
        resolveExit();
        return;
      }
      child.once("close", () => resolveExit());
      child.once("error", () => resolveExit());
    });

    this.lines = createInterface({ input: child.stdout });
    this.lines.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith("{")) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        return;
      }
      if (!isRecord(parsed)) return;
      const pending = this.current;
      if (!pending) return;

      const rawId = parsed.id;
      const replyId = typeof rawId === "string" ? rawId : typeof rawId === "number" ? String(rawId) : undefined;
      if (replyId === undefined && typeof parsed.event === "string") return;

      this.current = undefined;
      pending.cleanup();
      if (replyId !== undefined && replyId !== pending.id) {
        this.stop();
        pending.reject(new Error(`engine reply id mismatch: expected ${pending.id}, got ${replyId}`));
        return;
      }
      pending.resolve(parsed);
    });

    const fail = (error: Error) => {
      this.dead = true;
      const pending = this.current;
      if (!pending) return;
      this.current = undefined;
      pending.cleanup();
      pending.reject(error);
    };

    child.on("error", (error) => fail(error instanceof Error ? error : new Error(String(error))));
    child.on("close", (code, signal) => fail(new Error(`engine exited (${signal ?? code ?? "unknown"})`)));
    child.stderr.on("data", () => {});
    child.stdin.on("error", () => {});
  }

  static async start(
    adbPath: string,
    serial: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<EngineProcess> {
    if (signal?.aborted) throw abortReason(signal);
    const child = spawn(
      adbPath,
      [
        "-s",
        serial,
        "shell",
        `CLASSPATH=${REMOTE_DEX} /system/bin/app_process /system/bin ${ENGINE_MAIN} --serve --stdio`,
      ],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    const engine = new EngineProcess(child);
    try {
      const ping = await engine.rawRequest({ op: "ping" }, timeoutMs, signal);
      if (ping.ok !== true) {
        throw new Error(typeof ping.error === "string" && ping.error ? ping.error : "engine ping failed");
      }
      return engine;
    } catch (error) {
      engine.stop();
      throw error;
    }
  }

  private nextId(): string {
    this.nextRequestId += 1;
    return String(this.nextRequestId);
  }

  alive(): boolean {
    return !this.dead && this.child.exitCode === null && !this.child.killed;
  }

  private writeShutdownLine(): void {
    if (this.child.stdin.destroyed || this.child.stdin.writableEnded) return;
    try {
      this.child.stdin.write(`${JSON.stringify({ id: this.nextId(), op: "shutdown" })}\n`);
      this.child.stdin.end();
    } catch {}
  }

  private rejectPending(reason: Error): void {
    const pending = this.current;
    if (!pending) return;
    this.current = undefined;
    pending.cleanup();
    pending.reject(reason);
  }

  stop(): void {
    this.dead = true;
    this.rejectPending(new Error("engine stopped"));
    if (this.stopped) return;
    this.stopped = true;
    this.writeShutdownLine();
    try {
      this.lines.close();
    } catch {}
    try {
      this.child.kill();
    } catch {}
  }

  async shutdown(graceMs = SHUTDOWN_GRACE_MS): Promise<void> {
    this.dead = true;
    this.rejectPending(new Error("engine stopped"));
    if (this.stopped || this.child.exitCode !== null) {
      this.stopped = true;
      try {
        this.lines.close();
      } catch {}
      return;
    }
    this.stopped = true;
    this.writeShutdownLine();
    if (graceMs > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        this.exitPromise,
        new Promise<void>((resolveWait) => {
          timer = setTimeout(resolveWait, graceMs);
          timer.unref?.();
        }),
      ]);
      if (timer !== undefined) clearTimeout(timer);
    }
    try {
      this.lines.close();
    } catch {}
    if (this.child.exitCode === null && !this.child.killed) {
      try {
        this.child.kill();
      } catch {}
    }
  }

  request(
    payload: Record<string, unknown>,
    timeoutMs = ENGINE_DEFAULT_TIMEOUT_MS,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    if (signal?.aborted) return Promise.reject(abortReason(signal));
    const run = () => this.rawRequest(payload, timeoutMs, signal);
    const next = this.chain.then(run, run);
    this.chain = next.catch(() => undefined);
    return waitWithAbort(next, signal);
  }

  private rawRequest(
    payload: Record<string, unknown>,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    if (signal?.aborted) return Promise.reject(abortReason(signal));
    if (!this.alive()) return Promise.reject(new Error("engine is not running"));
    const id = this.nextId();
    const wire = { id, ...payload };

    return new Promise<Record<string, unknown>>((resolveReply, rejectReply) => {
      let pending: PendingRequest;

      const onAbort = signal
        ? () => {
            if (this.current !== pending) return;
            this.current = undefined;
            pending.cleanup();
            // INVARIANT: stop the daemon when an in-flight request is aborted so no late reply can match a later request.
            this.stop();
            rejectReply(abortReason(signal));
          }
        : undefined;

      const timer = setTimeout(() => {
        if (this.current !== pending) return;
        this.current = undefined;
        pending.cleanup();
        // INVARIANT: stop the daemon on timeout so a late reply can never match a later request.
        this.stop();
        rejectReply(new Error(`engine request ${String(payload.op)} timed out`));
      }, timeoutMs);

      const cleanup = () => {
        clearTimeout(timer);
        if (signal && onAbort) signal.removeEventListener("abort", onAbort);
      };

      pending = { id, resolve: resolveReply, reject: rejectReply, cleanup };
      this.current = pending;
      if (signal && onAbort) signal.addEventListener("abort", onAbort, { once: true });

      try {
        this.child.stdin.write(`${JSON.stringify(wire)}\n`);
      } catch (error) {
        if (this.current === pending) {
          this.current = undefined;
          pending.cleanup();
          this.stop();
          rejectReply(error instanceof Error ? error : new Error(String(error)));
        }
      }
    });
  }
}

/**
 * AdbDriver with an opt-in persistent on-device engine (`LocalMain --serve --stdio`) for tree captures.
 * Every other action still goes through AdbDriver. Falls back to the adb capture whenever the engine is
 * unavailable. Enable with LUSOR_ANDROID_ENGINE=1 (and optionally LUSOR_ANDROID_ENGINE_DEX=<classes.dex>).
 */
export class AndroidEngineDriver extends AdbDriver {
  private engine: EngineProcess | undefined;
  private starting: Promise<EngineProcess | undefined> | undefined;
  private closeGeneration = 0;
  private warned = false;
  private readonly dexOverride: string | undefined;
  private readonly requestTimeoutMs: number;
  private readonly pushTimeoutMs: number;
  private readonly shutdownTimeoutMs: number;

  constructor(
    serial: string,
    artifactDir: string,
    private readonly adbExe = "adb",
    options: AndroidEngineDriverOptions = {},
  ) {
    super(serial, artifactDir, adbExe);
    this.dexOverride = options.dexPath;
    this.requestTimeoutMs = options.requestTimeoutMs ?? ENGINE_DEFAULT_TIMEOUT_MS;
    this.pushTimeoutMs = options.pushTimeoutMs ?? PUSH_DEX_TIMEOUT_MS;
    this.shutdownTimeoutMs = options.shutdownTimeoutMs ?? SHUTDOWN_GRACE_MS;
  }

  private async ensureEngine(signal?: AbortSignal): Promise<EngineProcess | undefined> {
    if (signal?.aborted) throw abortReason(signal);
    if (this.engine) {
      if (this.engine.alive()) return this.engine;
      this.engine = undefined;
    }
    if (this.starting) {
      const shared = await waitWithAbort(this.starting.catch(() => undefined), signal);
      if (signal?.aborted) throw abortReason(signal);
      if (shared?.alive()) return shared;
    }

    const dex = this.dexOverride !== undefined
      ? (isExistingFile(this.dexOverride) ? resolve(this.dexOverride) : undefined)
      : androidEngineDexPath();
    if (!dex) {
      this.warn("engine DEX not found; using adb");
      return undefined;
    }

    const gen = this.closeGeneration;
    const startPromise = (async (): Promise<EngineProcess | undefined> => {
      try {
        await pushDex(this.adbExe, this.serial, dex, signal, this.pushTimeoutMs);
        const started = await EngineProcess.start(this.adbExe, this.serial, this.requestTimeoutMs, signal);
        if (this.closeGeneration !== gen) {
          await started.shutdown(this.shutdownTimeoutMs);
          return undefined;
        }
        this.engine = started;
        return started;
      } catch (error) {
        if (signal?.aborted) throw abortReason(signal);
        this.warn(`engine unavailable (${error instanceof Error ? error.message : String(error)}); using adb`);
        return undefined;
      }
    })();

    this.starting = startPromise;
    try {
      return await startPromise;
    } finally {
      if (this.starting === startPromise) this.starting = undefined;
    }
  }

  private warn(reason: string): void {
    if (this.warned) return;
    this.warned = true;
    console.warn(`[android-engine] ${reason}`);
  }

  async close(): Promise<void> {
    this.closeGeneration += 1;
    const active = this.engine;
    this.engine = undefined;
    const pending = this.starting;
    this.starting = undefined;
    if (active) await active.shutdown(this.shutdownTimeoutMs);
    if (pending) {
      const started = await pending.catch(() => undefined);
      if (started && started !== active) await started.shutdown(this.shutdownTimeoutMs);
    }
  }

  override async capture(request: CaptureRequest, signal?: AbortSignal): Promise<CaptureOutcome> {
    if (signal?.aborted) throw abortReason(signal);
    const engine = await this.ensureEngine(signal);
    if (!engine) return super.capture(request, signal);
    try {
      const reply = await engine.request({ op: "capture" }, this.requestTimeoutMs, signal);
      const data = isRecord(reply.data) ? reply.data : undefined;
      const rawCapture = isRecord(data?.capture) ? data.capture : isRecord(reply.capture) ? reply.capture : undefined;
      if (reply.ok !== true || !rawCapture || !Array.isArray(rawCapture.nodes) || !rawCapture.nodes.every(isStructuredNode)) {
        const message = typeof reply.error === "string" && reply.error ? reply.error : "capture failed";
        throw new Error(message);
      }
      const nodes = rawCapture.nodes;
      const { elements, element_count } = formatElements(nodes);
      const dims = isRecord(rawCapture.screen_dimensions) ? rawCapture.screen_dimensions : undefined;
      const width = Number(dims?.width ?? 0);
      const height = Number(dims?.height ?? 0);
      const packageName = packageFromEngineNodes(nodes);
      const captureReply: CaptureReply = {
        snapshot_id: `engine-${randomUUID()}`,
        nodes,
        elements,
        element_count,
        ...(packageName ? { package_name: packageName } : {}),
        ...(Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
          ? { screen_dimensions: `${width}x${height}`, screen_width: width, screen_height: height }
          : {}),
      };
      return { answered: true, reply: captureReply };
    } catch (error) {
      if (!engine.alive() && this.engine === engine) {
        this.engine = undefined;
      }
      if (signal?.aborted) throw abortReason(signal);
      this.warn(`capture failed (${error instanceof Error ? error.message : String(error)}); using adb`);
      return super.capture(request, signal);
    }
  }
}
