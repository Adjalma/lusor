import { afterEach, describe, expect, test } from "bun:test";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { StructuredNode } from "@lusor/format";
import type { DeviceDriver, FrameOutcome, ScreenshotOutcome, VerbOutcome } from "@lusor/local/device-driver";
import { PUBLIC_JUDGE_DEFAULTS, registerJudgeConfig } from "@lusor/local/judge-config";
import { randomUUID } from "node:crypto";
import {
  clearAwakeableOutcome,
  forgetMechanicalRunners,
} from "../src/extensions/mobile-use/registry.js";
import { createMobileUseExtension } from "../src/extensions/mobile-use/session.js";
import {
  registerScreenReaderProvider,
  type ScreenElement,
  type ScreenReader,
  type ScreenReaderProvider,
  type ScreenView,
} from "../src/screen-reader.js";

const ENV_KEYS = [
  "LUSOR_JUDGE_API_KEY",
  "LUSOR_JUDGE_BASE_URL",
  "LUSOR_JUDGE_MODEL",
  "LUSOR_JUDGE_API",
  "LUSOR_JUDGE_ASK_HUMAN",
  "LUSOR_JUDGE_SEND_CHECK",
  "LUSOR_JUDGE_SEND_EXTRACT",
  "LUSOR_JEV_BASE_URL",
  "LUSOR_JEV_API_KEY",
] as const;

const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
for (const key of ENV_KEYS) savedEnv[key] = process.env[key];

const activeSessions: string[] = [];
const origConsoleWarn = console.warn;

afterEach(() => {
  console.warn = origConsoleWarn;
  while (activeSessions.length > 0) {
    const id = activeSessions.pop();
    if (id) {
      forgetMechanicalRunners(id);
      clearAwakeableOutcome(id);
    }
  }
  registerJudgeConfig(PUBLIC_JUDGE_DEFAULTS);
  registerScreenReaderProvider(null);
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

function configureJudgeEnv(overrides: Record<string, string | undefined> = {}): void {
  process.env.LUSOR_JUDGE_API_KEY = "test-key";
  process.env.LUSOR_JUDGE_BASE_URL = "https://judge.invalid";
  process.env.LUSOR_JUDGE_MODEL = "judge-model";
  process.env.LUSOR_JUDGE_API = "shadow-teardown-test-api";
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

function makeNode(
  resourceId: string,
  className: string,
  bounds: [number, number, number, number],
  text: string,
  clickable = true,
): StructuredNode & { package_name: string } {
  return {
    stable_id: resourceId,
    class_name: className,
    text,
    content_desc: "",
    resource_id: resourceId,
    package_name: "com.example.chat",
    depth: 0,
    visibility_pct: 100,
    bounds: { left: bounds[0], top: bounds[1], right: bounds[2], bottom: bounds[3] },
    flags: {
      clickable,
      enabled: true,
      focusable: clickable,
      focused: false,
      scrollable: false,
      checkable: false,
      checked: false,
      selected: false,
      long_clickable: false,
      password: false,
    },
  };
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function createSessionHarness(opts?: { nodes?: StructuredNode[]; task?: string; readMode?: "tree" | "screen" }) {
  const sessionId = `sess-shadow-${randomUUID().slice(0, 8)}`;
  activeSessions.push(sessionId);

  const tools = new Map<string, ToolDefinition>();
  const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => unknown>>();
  const warnings: string[] = [];
  const entriesAfterDispose: string[] = [];
  let disposed = false;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };

  const pi = {
    on: (name: string, fn: (event: unknown, ctx: unknown) => unknown) => {
      const list = handlers.get(name) ?? [];
      list.push(fn);
      handlers.set(name, list);
    },
    registerTool: (def: ToolDefinition) => {
      tools.set(def.name, def);
    },
    appendEntry: (type: string) => {
      if (disposed) {
        entriesAfterDispose.push(type);
        throw new Error("This extension ctx is stale after session replacement or reload.");
      }
    },
    getActiveTools: () => [...tools.keys()],
    setActiveTools: () => undefined,
    setThinkingLevel: () => undefined,
  } as unknown as ExtensionAPI;

  const nodes = opts?.nodes ?? [
    makeNode("com.example.chat:id/title", "android.widget.TextView", [40, 120, 600, 200], "Alice", false),
    makeNode("com.example.chat:id/send", "android.widget.Button", [860, 1800, 1040, 1920], "Send", true),
  ];

  const driver: DeviceDriver = {
    async dispatch(): Promise<VerbOutcome> {
      return { answered: true, reply: { ok: true } };
    },
    async capture() {
      return {
        answered: true,
        reply: {
          nodes,
          screen_dimensions: "1080x2400",
        },
      };
    },
    async shell() {
      return { answered: true, reply: { status: "sent" } };
    },
    async takeScreenshot(): Promise<ScreenshotOutcome> {
      return { answered: false, status: 503, body: "unavailable" };
    },
    async latestScreenshot(): Promise<FrameOutcome> {
      return { answered: false, status: 404, body: "none" };
    },
    async streamFrame(): Promise<FrameOutcome> {
      return { answered: false, status: 404, body: "none", reason: "unavailable", miss: "no_stream" };
    },
    async deviceDetails() {
      return null;
    },
    async vaultCapability() {
      return null;
    },
    async foregroundApp() {
      return { bundleId: "com.example.chat", name: "Chat" };
    },
    async channelShell() {
      return { answered: true, reply: { success: true, output: "" } };
    },
    async clipboard() {
      return { answered: true, reply: { ok: true } };
    },
    async stopRecording() {
      return { ok: true, status: 200, reply: null };
    },
    async startRecording() {
      return { ok: true, status: 200, reply: null };
    },
    async holdSavedFrames() {
      return { ok: true, status: 200, reply: null };
    },
    async readScreen() {
      return { answered: false, status: 501, body: "unused" };
    },
  };

  const ext = createMobileUseExtension(
    {
      MOBILE_USE_PLATFORM: "android",
      MOBILE_USE_DEVICE_ID: "dev-shadow",
      MOBILE_USE_SESSION_ID: sessionId,
      MOBILE_USE_READ_MODE: opts?.readMode ?? "tree",
      MOBILE_USE_ADB_POST_DELAY_MS: "0",
      MOBILE_USE_TASK: opts?.task ?? "Send Hello to Alice",
    },
    {
      deviceDriver: driver,
    },
  );
  await ext(pi);

  return {
    sessionId,
    tools,
    warnings,
    entriesAfterDispose,
    dispose() {
      disposed = true;
    },
    async emit(name: string, event: unknown) {
      for (const fn of handlers.get(name) ?? []) {
        await fn(event, {});
      }
    },
  };
}

describe("shadow judge teardown via forgetMechanicalRunners", () => {
  test("aborts in-flight failed_call_shadow and emits zero stale-ctx or not_journaled warnings after disposal", async () => {
    configureJudgeEnv({ LUSOR_JUDGE_ASK_HUMAN: "shadow", LUSOR_JUDGE_SEND_CHECK: "off" });

    let capturedSignal: AbortSignal | undefined;
    const inflight = deferred<{
      answers: Record<string, { type: "bool"; probability: number }>;
      stopReason: string;
    }>();

    registerJudgeConfig({
      ...PUBLIC_JUDGE_DEFAULTS,
      name: "shadow-teardown-test",
      transport: {
        api: "shadow-teardown-test-api",
        classify: async (_model, _input, opts) => {
          capturedSignal = opts?.signal;
          const result = await inflight.promise;
          return result as never;
        },
        image: async () => ({}),
        requestId: () => "req-shadow-1",
      },
    });

    const h = await createSessionHarness();

    await h.emit("tool_execution_end", {
      toolCallId: "call-err-1",
      toolName: "phone_tap",
      isError: true,
      result: { content: [{ type: "text", text: "Error: target not found" }] },
    });

    expect(capturedSignal).toBeDefined();
    expect(capturedSignal?.aborted).toBe(false);

    forgetMechanicalRunners(h.sessionId);
    h.dispose();

    expect(capturedSignal?.aborted).toBe(true);

    inflight.resolve({
      answers: { combined: { type: "bool", probability: 0.72 } },
      stopReason: "stop",
    });
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(h.entriesAfterDispose).toHaveLength(0);
    expect(h.warnings.filter((w) => w.includes("lusor-judge-shadow") || w.includes("stale"))).toHaveLength(0);
    expect(h.warnings.filter((w) => w.includes("not_journaled"))).toHaveLength(0);
  });

  test("suppresses usage not_journaled when late failed_call_shadow reports usage after teardown", async () => {
    configureJudgeEnv({ LUSOR_JUDGE_ASK_HUMAN: "shadow", LUSOR_JUDGE_SEND_CHECK: "off" });

    const inflight = deferred<void>();
    registerJudgeConfig({
      ...PUBLIC_JUDGE_DEFAULTS,
      name: "shadow-teardown-usage-test",
      transport: {
        api: "shadow-teardown-test-api",
        classify: async (_model, _input, opts) => {
          await inflight.promise;
          if (opts?.fetch) {
            await opts.fetch("https://judge.invalid/run", { method: "POST" });
          }
          return {
            answers: { combined: { type: "bool", probability: 0.1 } },
            stopReason: "stop",
          } as never;
        },
        image: async () => ({}),
        requestId: () => "req-shadow-usage-1",
      },
    });

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ result: { usage: { prompt_tokens: 120, completion_tokens: 12 } } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof globalThis.fetch;

    try {
      const h = await createSessionHarness();
      await h.emit("tool_execution_end", {
        toolCallId: "call-err-usage",
        toolName: "phone_tap",
        isError: true,
        result: { content: [{ type: "text", text: "Error: target not found" }] },
      });

      forgetMechanicalRunners(h.sessionId);
      h.dispose();

      inflight.resolve();
      await new Promise((resolve) => setTimeout(resolve, 25));

      expect(h.entriesAfterDispose).toHaveLength(0);
      expect(h.warnings.filter((w) => w.includes("lusor-judge-shadow") || w.includes("stale"))).toHaveLength(0);
      expect(h.warnings.filter((w) => w.includes("not_journaled"))).toHaveLength(0);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("keeps active send_check unaffected while aborting in-flight send_extract shadow on teardown", async () => {
    configureJudgeEnv({
      LUSOR_JUDGE_ASK_HUMAN: "off",
      LUSOR_JUDGE_SEND_CHECK: "on",
      LUSOR_JUDGE_SEND_EXTRACT: "shadow",
    });
    process.env.LUSOR_JEV_BASE_URL = "http://127.0.0.1:9";
    process.env.LUSOR_JEV_API_KEY = "checker-configured";

    const tinyPng =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const els: ScreenElement[] = [
      { index: null, label: "Alice", desc: "", ident: "", cls: "text", frame: [40, 120, 560, 80], src: "screen", value: "", on: null, type: "text" },
      { index: null, label: "Send", desc: "", ident: "", cls: "button", frame: [860, 1800, 180, 120], src: "screen", value: "", on: null, type: "button" },
    ];
    const view: ScreenView = {
      seq: 1,
      at: performance.now(),
      els,
      reads: [],
      text: JSON.stringify({ app: "com.example.chat", title: "Alice", elements: [{ ref: "e0", label: "Alice" }, { ref: "e1", label: "Send" }] }),
      app: "com.example.chat",
      title: "Alice",
      shot: { mimeType: "image/png", data: tinyPng },
      size: { width: 1080, height: 2400 },
      pending: null,
      covered: true,
      ms: {},
    };
    const reader: ScreenReader = {
      async read() { return view; },
      async readCrop() { return null; },
      async confirm() { return { verdict: "agree", named: null, crop: null }; },
      async confirmFresh() { return { verdict: "agree", named: null, crop: null }; },
      current: () => view,
      async names() { return view; },
      size: () => view.size,
      async settle() {},
      cancel() {},
      lastFrame: () => null,
      toListing: () => ({ els: [], reads: [], title: "Alice", size: view.size, shot: view.shot }),
      async crawlListing() { return { els: [], reads: [], title: "Alice", size: view.size, shot: view.shot }; },
    };
    const provider: ScreenReaderProvider = {
      create: () => reader,
      targeter: () => ({
        target: async () => null,
        reveal: async () => 0,
        here: async () => ({ found: false, reason: "missing" } as never),
        read: async () => ({ els, text: view.text, app: view.app }),
        backPoint: async () => null,
        backPointFrom: async () => ({ point: null, listed: false }),
        gotoStep: async () => ({ find_ms: 0, noul: null, scrolls: 0, source: "screen" }),
        textContent: async () => "",
        count: async () => 0,
      }),
      confirmName: (e) => e.label,
      sendCheckTree: (list) => list.map((e) => `<Button text="${e.label}" [${e.frame[0]},${e.frame[1]}][${e.frame[0] + e.frame[2]},${e.frame[1] + e.frame[3]}]> `).join("\n"),
      safeIconName: () => true,
      chromePage: () => ({ map: () => [], errorCode: () => null }),
      navBack: () => null,
      isNavBackText: () => false,
    };
    registerScreenReaderProvider(provider);

    let sendCheckCalls = 0;
    let extractSignal: AbortSignal | undefined;
    const inflightExtract = deferred<null>();

    registerJudgeConfig({
      ...PUBLIC_JUDGE_DEFAULTS,
      name: "send-shadow-teardown-test",
      transport: {
        api: "shadow-teardown-test-api",
        classify: async () => {
          sendCheckCalls++;
          return {
            answers: {
              destination_is_intended: {
                type: "choice",
                choice: "yes",
                probabilities: { yes: 0.99, no: 0.005, unsure: 0.005 },
              },
            },
            stopReason: "stop",
          } as never;
        },
        extract: async (_purpose, _fields, _state, opts) => {
          extractSignal = opts.signal;
          return inflightExtract.promise;
        },
        image: async () => ({}),
        requestId: () => "req-send-1",
      },
    });

    const h = await createSessionHarness({ readMode: "screen" });
    const snapshot = h.tools.get("phone_snapshot")!;
    const tap = h.tools.get("phone_tap")!;

    await snapshot.execute("snap-1", { progress: { cursor: { next: "read" }, list: [] } }, undefined, undefined, {} as never);
    const tapResult = await tap.execute(
      "tap-1",
      { selector: { text: "Send" }, progress: { cursor: { next: "send message" }, list: [] } },
      undefined,
      undefined,
      {} as never,
    );

    expect(sendCheckCalls).toBe(1);
    expect((tapResult.details as { error?: unknown } | undefined)?.error).not.toBe(true);
    expect(extractSignal).toBeDefined();
    expect(extractSignal?.aborted).toBe(false);

    forgetMechanicalRunners(h.sessionId);
    h.dispose();

    expect(extractSignal?.aborted).toBe(true);

    inflightExtract.resolve(null);
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(h.entriesAfterDispose).toHaveLength(0);
    expect(h.warnings.filter((w) => w.includes("lusor-judge-shadow") || w.includes("stale"))).toHaveLength(0);
    expect(h.warnings.filter((w) => w.includes("not_journaled"))).toHaveLength(0);
  });
});
