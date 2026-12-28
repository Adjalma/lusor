import { afterEach, describe, expect, test } from "bun:test";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type {
  CaptureOutcome,
  DeviceDetails,
  DeviceDriver,
  FrameOutcome,
  ScreenshotOutcome,
  VerbOutcome,
} from "@lusor/local/device-driver";
import type { ReadMode } from "@lusor/local/read-gate";
import { randomUUID } from "node:crypto";
import {
  completionTransport,
  createInMemoryCompletionTransport,
  registerCompletionTransport,
} from "../src/completion.js";
import { isIosAxTimeoutFallbackError, registerIos } from "../src/extensions/mobile-use/ios.js";
import {
  clearAwakeableOutcome,
  forgetMechanicalRunners,
  getDirectRunner,
} from "../src/extensions/mobile-use/registry.js";
import { createMobileUseExtension, type MobileSession } from "../src/extensions/mobile-use/session.js";
import {
  registerScreenReaderProvider,
  type ScreenElement,
  type ScreenReader,
  type ScreenReaderProvider,
  type ScreenView,
} from "../src/screen-reader.js";
import { createReadPolicy } from "../src/read-policy.js";

const TINY_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const IOS_HEALTHY_TREE = [
  "Application, {{0, 0}, {393, 852}}, identifier: 'com.apple.Preferences'",
  "  StaticText, {{20, 60}, {200, 36}}, label: 'Settings'",
  "  Button, {{20, 120}, {353, 44}}, label: 'General'",
].join("\n");

const activeSessions: Array<{ sessionId: string; awakeableId?: string }> = [];
const prevCompletionTransport = completionTransport();

afterEach(() => {
  while (activeSessions.length > 0) {
    const entry = activeSessions.pop();
    if (entry) {
      forgetMechanicalRunners(entry.sessionId);
      clearAwakeableOutcome(entry.awakeableId ?? entry.sessionId);
    }
  }
  registerCompletionTransport(prevCompletionTransport);
  registerScreenReaderProvider(null);
});

function makeVisualView(app = "com.example.ios", size = { width: 393, height: 852 }): ScreenView {
  const els: ScreenElement[] = [
    {
      index: null,
      label: "Continue",
      desc: "",
      ident: "",
      cls: "button",
      frame: [40, 600, 313, 52],
      src: "screen",
      value: "",
      on: null,
      type: "button",
    },
  ];
  return {
    seq: 1,
    at: performance.now(),
    els,
    reads: [{ text: "Continue", frame: [40, 600, 313, 52], junk: false }],
    text: JSON.stringify({
      app,
      title: "Fallback Screen",
      elements: [{ ref: "e0", type: "button", label: "Continue", frame: [40, 600, 313, 52] }],
    }),
    app,
    title: "Fallback Screen",
    shot: { mimeType: "image/png", data: TINY_PNG_B64 },
    size,
    pending: null,
    covered: true,
    ms: { capture: 12, ocr: 18 },
  };
}

function makeProvider(onRead: () => ScreenView): ScreenReaderProvider {
  let latest: ScreenView | null = null;
  const reader: ScreenReader = {
    async read() {
      latest = onRead();
      return latest;
    },
    async readCrop() {
      return null;
    },
    async confirm() {
      return { verdict: "agree", named: null, crop: null };
    },
    async confirmFresh() {
      return { verdict: "agree", named: null, crop: null };
    },
    current: () => latest,
    async names() {
      return latest;
    },
    size: () => latest?.size ?? null,
    async settle() {},
    cancel() {},
    lastFrame: () => null,
    toListing: () => ({
      els: [],
      reads: [],
      title: "",
      size: { width: 393, height: 852 },
      shot: { mimeType: "image/png", data: TINY_PNG_B64 },
      statusBarEnd: 0,
    }),
    async crawlListing() {
      return {
        els: [],
        reads: [],
        title: "",
        size: { width: 393, height: 852 },
        shot: { mimeType: "image/png", data: TINY_PNG_B64 },
        statusBarEnd: 0,
      };
    },
  };
  return {
    create: () => reader,
    targeter: () => {
      throw new Error("unexpected targeter call");
    },
    confirmName: (e) => e.label,
    sendCheckTree: (els) => els.map((e) => e.label).join("\n"),
    safeIconName: () => true,
    chromePage: () => ({ map: () => [], errorCode: () => null }),
    navBack: () => null,
    isNavBackText: () => false,
  };
}

const UNLOCKED_DETAILS: DeviceDetails = {
  status: "connected",
  locked: false,
  screen_lock_state: "unlocked",
  device_info: { screen_lock_events: true, driver_attention: null },
};

const LOCKED_DETAILS: DeviceDetails = {
  status: "connected",
  locked: true,
  screen_lock_state: "locked",
  device_info: { screen_lock_events: true },
};

type EventHandler = (event: Record<string, unknown>, ctx: Record<string, unknown>) => Promise<unknown> | unknown;

async function createIosHarness(opts: {
  readMode?: ReadMode;
  direct?: boolean;
  getUiState: () => Promise<VerbOutcome>;
  deviceDetails?: () => Promise<DeviceDetails | null>;
  visualSize?: { width: number; height: number };
  registerProvider?: boolean;
}) {
  const sessionId = `sess-ios-ax-${randomUUID().slice(0, 8)}`;
  const awakeableId = opts.direct ? `awk-ios-ax-${randomUUID().slice(0, 8)}` : undefined;
  activeSessions.push({ sessionId, awakeableId });

  const transport = opts.direct ? createInMemoryCompletionTransport() : null;
  if (transport) registerCompletionTransport(transport);

  let visualReads = 0;
  let deviceDetailsCalls = 0;

  if (opts.registerProvider !== false) {
    registerScreenReaderProvider(
      makeProvider(() => {
        visualReads++;
        return makeVisualView("com.example.ios", opts.visualSize ?? { width: 393, height: 852 });
      }),
    );
  }

  const tools = new Map<string, ToolDefinition>();
  const handlers = new Map<string, EventHandler[]>();
  const pi = {
    on: (name: string, fn: EventHandler) => {
      const list = handlers.get(name) ?? [];
      list.push(fn);
      handlers.set(name, list);
    },
    registerTool: (def: ToolDefinition) => {
      tools.set(def.name, def);
    },
    appendEntry: () => undefined,
    getActiveTools: () => [...tools.keys()],
    setActiveTools: () => undefined,
    setThinkingLevel: () => undefined,
  } as unknown as ExtensionAPI;

  const driver: DeviceDriver = {
    async dispatch(req): Promise<VerbOutcome> {
      if (req.verb === "get_ui_state") return opts.getUiState();
      return { answered: true, reply: { ok: true } };
    },
    async capture(): Promise<CaptureOutcome> {
      return { answered: false, status: 501, error: "unused" };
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
      deviceDetailsCalls++;
      return opts.deviceDetails ? opts.deviceDetails() : UNLOCKED_DETAILS;
    },
    async vaultCapability() {
      return null;
    },
    async foregroundApp() {
      return { bundleId: "com.example.ios", name: "Example" };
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
      MOBILE_USE_PLATFORM: "ios",
      MOBILE_USE_DEVICE_ID: "dev-ios-ax",
      MOBILE_USE_SESSION_ID: sessionId,
      MOBILE_USE_READ_MODE: opts.readMode ?? "hybrid",
      MOBILE_USE_ADB_POST_DELAY_MS: "0",
      MOBILE_USE_TASK: "Inspect screen",
      ...(opts.direct && awakeableId
        ? {
            MOBILE_USE_INTERACT_DIRECT: "1",
            MOBILE_USE_AWAKEABLE_ID: awakeableId,
          }
        : {}),
    },
    { deviceDriver: driver },
  );
  await ext(pi);

  return {
    sessionId,
    tools,
    handlers,
    async runDirectState(): Promise<Record<string, unknown>> {
      const runDirect = getDirectRunner(sessionId);
      expect(runDirect).not.toBeNull();
      await runDirect!([{ type: "state" }], true);
      const settled = await transport!.wait(awakeableId!);
      expect(settled.status).toBe("resolved");
      return (settled.status === "resolved" ? settled.payload : {}) as Record<string, unknown>;
    },
    async triggerInitialScreenRead(): Promise<unknown> {
      const mockCtx = { sessionManager: { getEntries: () => [], getHeader: () => undefined } };
      for (const fn of handlers.get("input") ?? []) {
        await fn({ text: "Inspect screen", source: "user" }, mockCtx);
      }
      let initialResult: unknown;
      for (const fn of handlers.get("before_agent_start") ?? []) {
        const res = await fn({ messageType: "user", prompt: "Inspect screen", systemPrompt: "" }, mockCtx);
        if (res && typeof res === "object" && "message" in res) initialResult = res;
      }
      return initialResult;
    },
    counts: () => ({ visualReads, deviceDetailsCalls }),
  };
}

function makeDirectRegisterIosHarness(opts: {
  readMode?: ReadMode;
  screenshotsBlocked?: boolean;
  phoneOffline?: boolean;
  streamStop?: boolean;
  picturesGone?: boolean;
  getUiStateError?: { error_message: string; status?: number };
  deviceDetails?: () => Promise<DeviceDetails | null>;
  visualSize?: { width: number; height: number };
}) {
  let visualReads = 0;
  let deviceDetailsCalls = 0;
  let committed = 0;
  const infoLogs: string[] = [];
  const tools = new Map<string, ToolDefinition>();

  let latestView: ScreenView | null = null;
  const pictureReader: ScreenReader | null =
    opts.readMode === "tree"
      ? null
      : ({
          async read() {
            visualReads++;
            latestView = makeVisualView("com.example.ios", opts.visualSize ?? { width: 393, height: 852 });
            return latestView;
          },
          current: () => latestView,
          size: () => latestView?.size ?? null,
        } as unknown as ScreenReader);

  const readPolicy = createReadPolicy(opts.readMode ?? "hybrid", "ios", false, {
    actions: () => 0,
    foregroundApp: async () => ({ bundleId: "com.example.ios", name: "Example" }),
  });

  const mobile = {
    config: {
      platform: "ios",
      session_id: "sess-ios-unit",
      adb_post_delay_ms: 0,
      halt_on_interruption: false,
      save_secret_enabled: false,
    },
    driver: {
      deviceDetails: async () => {
        deviceDetailsCalls++;
        return opts.deviceDetails ? opts.deviceDetails() : UNLOCKED_DETAILS;
      },
    },
    typedSecretValues: new Set<string>(),
    redactSecretsFromString: (s: string) => s,
    deviceClock: { ready: async () => undefined },
    ensureScrubRegistryComplete: async () => null,
    takeEarlyScreenIo: () => undefined,
    dispatchTypedVerb: async (verb: string) => {
      if (verb === "get_ui_state") {
        return {
          ok: false as const,
          error_message: opts.getUiStateError?.error_message ?? "device_timeout: no complete AX round after 20000 ms",
          status: opts.getUiStateError?.status ?? 504,
        };
      }
      return { ok: true as const, stdout: "", stderr: "", exit_code: 0 };
    },
    console: {
      info: (msg: string) => {
        infoLogs.push(msg);
      },
      warn: () => undefined,
      error: () => undefined,
    },
    noteCaptureForSaveHold: async () => undefined,
    elementsShowRegisteredValue: () => false,
    noteScreen: () => undefined,
    noteScreenRead: () => {
      mobile.latestReadIsTree = true;
    },
    readElementIds: () => undefined,
    keepStreamShot: async () => ({ ok: true as const }),
    screenReaderFor: async () => null,
    readScreenWithApp: async (reader: ScreenReader, sig?: AbortSignal) => reader.read(sig ?? AbortSignal.timeout(5_000)),
    commitScreenRead: async () => {
      committed++;
      mobile.latestReadIsTree = false;
    },
    SCREEN_READ_FAILED_TEXT: "screen read failed",
    registerToolMU: (def: ToolDefinition) => {
      tools.set(def.name, def);
    },
    byokScreen: false,
    screenSession: false,
    deviceReadFields: () => ({}),
    deviceProgressField: () => undefined,
    processProgressField: async () => undefined,
    screenSnapshotResult: async () => ({ content: [], details: {} }),
    byokScreenSnapshot: async () => ({ content: [], details: {} }),
    noteDeviceRead: (_id: string, r: unknown) => r,
    firstScreenAsTheAppReads: () => undefined,
    readPolicy,
    deviceProfile: async () => ({}),
    screenReaderNow: () => null,
    readIsCurrent: () => true,
    iosTakesHidKeys: async () => false,
    screenshotsBlocked: () => opts.screenshotsBlocked === true,
    sleepWithAbort: async () => false,
    launching: async (_app: string, run: () => Promise<unknown>) => run(),
    sessionShotCache: { clear: () => undefined, get: () => null },
    sessionCheckerProblem: () => "disabled",
    jevAskEgress: async () => ({}),
    onJudgeUsage: () => undefined,
    dispatchContext: { getStore: () => undefined },
    iosTapGestureRefusal: async () => null,
    shellDispatchOutcome: () => ({ ok: true as const }),
    IOS_READ_CAP: 100,
    typeMismatchMessage: () => "",
    pictureReader,
    typedLiteralNote: () => "",
    registerDeviceMode: () => undefined,
    deviceScriptHooks: () => ({}),
    interactEngine: undefined,
    egress: { project: (s: string) => s },
    typeVaultSecret: async () => ({}),
    probeForegroundApp: async () => null,
    mapShot: async () => ({ error: "unused" }),
    captureForScreen: async () => null,
    frameTakenAt: new WeakMap(),
    markDeviceMutation: () => 0,
    awaitReplayCapturesBeforeMutation: async () => undefined,
    typedValueMatches: () => true,
    IOS_TYPED_LINE_PT: 12,
    logTypeRetry: () => undefined,
    deviceMutationSeq: 0,
    deviceMutationAtMs: 0,
    lastInputAckAtMs: 0,
    latestReadIsTree: false,
    phoneOffline: opts.phoneOffline ? { code: "phone_offline" as const, message: "offline" } : undefined,
    streamStop: opts.streamStop ? { code: "stream_unavailable" as const, message: "stopped" } : undefined,
    picturesGone: opts.picturesGone === true,
    activeTransport: null,
    readScreenForModel: undefined as unknown as MobileSession["readScreenForModel"],
  } as unknown as MobileSession;

  registerIos(mobile);

  return {
    mobile,
    tools,
    infoLogs,
    counts: () => ({ visualReads, deviceDetailsCalls, committed }),
  };
}

describe("isIosAxTimeoutFallbackError classifier", () => {
  test("matches AX timeout, dead live connection, device_timeout, and HTTP 504", () => {
    expect(isIosAxTimeoutFallbackError("device_timeout: no complete AX round after 20000 ms", 504)).toBe(true);
    expect(isIosAxTimeoutFallbackError("no complete AX round before deadline (20000 ms)")).toBe(true);
    expect(isIosAxTimeoutFallbackError("AX live connection dead: broken pipe")).toBe(true);
    expect(isIosAxTimeoutFallbackError("device_timeout: ax connect: channel recv timeout", 503)).toBe(true);
    expect(isIosAxTimeoutFallbackError("HTTP 504: Gateway Timeout")).toBe(true);
    expect(isIosAxTimeoutFallbackError("upstream timeout", 504)).toBe(true);
    expect(isIosAxTimeoutFallbackError("timed out", 503, "device_timeout")).toBe(true);
  });

  test("rejects offline/404, lock/passcode/untrusted/attention, device_not_found, scrub/secret, aborted, and non-AX errors", () => {
    expect(isIosAxTimeoutFallbackError("Your phone went offline", 404, "phone_offline")).toBe(false);
    expect(isIosAxTimeoutFallbackError("HTTP 404 device not found", 404)).toBe(false);
    expect(isIosAxTimeoutFallbackError("device_timeout: device_not_found", 504)).toBe(false);
    expect(isIosAxTimeoutFallbackError("phone_offline", 504)).toBe(false);
    expect(isIosAxTimeoutFallbackError("The phone is locked. Enter passcode to unlock.", 504)).toBe(false);
    expect(isIosAxTimeoutFallbackError("device_timeout: unlock required", 504)).toBe(false);
    expect(isIosAxTimeoutFallbackError("device_timeout: untrusted host", 504)).toBe(false);
    expect(isIosAxTimeoutFallbackError("driver_attention: pairing_rejected", 504)).toBe(false);
    expect(isIosAxTimeoutFallbackError("scrub registry incomplete", 504)).toBe(false);
    expect(isIosAxTimeoutFallbackError("screenshot_secret_exposure", 504)).toBe(false);
    expect(isIosAxTimeoutFallbackError("aborted", 504)).toBe(false);
    expect(isIosAxTimeoutFallbackError("AbortError", 504)).toBe(false);
    expect(isIosAxTimeoutFallbackError("HTTP 500 internal error", 500)).toBe(false);
    expect(isIosAxTimeoutFallbackError("iOS /state returned a blank tree")).toBe(false);
  });
});

describe("iOS AX-timeout guarded visual fallback", () => {
  test("falls back visually across iosTransport.readScreen, phone_snapshot, and readScreenForModel and updates transport size", async () => {
    const errors: Array<{ error: string; status: number }> = [
      { error: "device_timeout: no complete AX round after 20000 ms", status: 504 },
      { error: "AX live connection dead: EOF", status: 503 },
      { error: "HTTP 504 Gateway Timeout", status: 504 },
    ];

    for (const err of errors) {
      const direct = await createIosHarness({
        readMode: "hybrid",
        direct: true,
        getUiState: async () => ({ answered: false, status: err.status, error: err.error }),
      });
      const payload = await direct.runDirectState();
      expect(payload.status).toBe("completed");
      expect(JSON.stringify(payload)).toContain("Continue");
      expect(direct.counts()).toEqual({ visualReads: 1, deviceDetailsCalls: 1 });
    }

    const snapHarness = await createIosHarness({
      readMode: "hybrid",
      getUiState: async () => ({
        answered: false,
        status: 504,
        error: "device_timeout: no complete AX round after 20000 ms",
      }),
    });
    const snapRes = await snapHarness.tools.get("phone_snapshot")!.execute(
      "snap-ax-timeout",
      { progress: { cursor: { next: "read screen" }, list: [] } },
      undefined,
      undefined,
      {} as never,
    );
    expect((snapRes.details as { error?: unknown }).error).not.toBe(true);
    expect((snapRes.details as { source?: unknown }).source).toBe("screenshot");
    expect((snapRes.details as { element_count?: unknown }).element_count).toBe(1);
    expect((snapRes.content[0] as { text: string }).text).toContain("Continue");
    expect(snapHarness.counts()).toEqual({ visualReads: 1, deviceDetailsCalls: 1 });

    const modelHarness = await createIosHarness({
      readMode: "hybrid",
      getUiState: async () => ({
        answered: false,
        status: 504,
        error: "device_timeout: no complete AX round after 20000 ms",
      }),
    });
    const initial = (await modelHarness.triggerInitialScreenRead()) as
      | { message?: { content?: string } }
      | undefined;
    expect(initial?.message?.content).toContain("Continue");
    expect(modelHarness.counts()).toEqual({ visualReads: 1, deviceDetailsCalls: 1 });

    const unit = makeDirectRegisterIosHarness({ visualSize: { width: 414, height: 896 } });
    expect(unit.mobile.activeTransport!.size?.()).toBeNull();
    const read = await unit.mobile.activeTransport!.readScreen({ fresh: false }, AbortSignal.timeout(5_000));
    expect(read.source).toBe("screen");
    expect(read.size).toEqual({ width: 414, height: 896 });
    expect(unit.mobile.activeTransport!.size?.()).toEqual({ width: 414, height: 896 });
    expect(unit.infoLogs.some((line) => line.includes('"read":"ios_ax_timeout_fallback"') && line.includes('"elements":1'))).toBe(true);
  });

  test("adds zero extra calls or latency on healthy iOS AX reads", async () => {
    const healthyReply: VerbOutcome = {
      answered: true,
      reply: {
        ok: true,
        capture: {
          a11y_tree: IOS_HEALTHY_TREE,
          phone_state: { packageName: "com.apple.Preferences" },
          device_context: { screen_bounds: { width: 393, height: 852 } },
        },
      },
    };

    const direct = await createIosHarness({
      readMode: "hybrid",
      direct: true,
      getUiState: async () => healthyReply,
    });
    const payload = await direct.runDirectState();
    expect(payload.status).toBe("completed");
    expect(JSON.stringify(payload)).toContain("General");
    expect(direct.counts()).toEqual({ visualReads: 0, deviceDetailsCalls: 0 });

    const snapHarness = await createIosHarness({
      readMode: "hybrid",
      getUiState: async () => healthyReply,
    });
    const snapRes = await snapHarness.tools.get("phone_snapshot")!.execute(
      "snap-healthy",
      { progress: { cursor: { next: "read" }, list: [] } },
      undefined,
      undefined,
      {} as never,
    );
    expect((snapRes.details as { error?: unknown }).error).not.toBe(true);
    expect((snapRes.details as { source?: unknown }).source).not.toBe("screenshot");
    expect(snapHarness.counts()).toEqual({ visualReads: 0, deviceDetailsCalls: 0 });
  });

  test("refuses fallback in tree mode, internalTreeRead, raw crawl reads, and when screenshotsBlocked or session stopped", async () => {
    const treeDirect = await createIosHarness({
      readMode: "tree",
      direct: true,
      getUiState: async () => ({
        answered: false,
        status: 504,
        error: "device_timeout: no complete AX round after 20000 ms",
      }),
    });
    const treePayload = await treeDirect.runDirectState();
    expect(treePayload.status).toBe("failed");
    expect(treeDirect.counts()).toEqual({ visualReads: 0, deviceDetailsCalls: 0 });

    const internalSnap = await createIosHarness({
      readMode: "hybrid",
      getUiState: async () => ({
        answered: false,
        status: 504,
        error: "device_timeout: no complete AX round after 20000 ms",
      }),
    });
    const internalRes = await internalSnap.tools.get("phone_snapshot")!.execute(
      "snap-internal",
      { internalTreeRead: true, progress: { cursor: { next: "read" }, list: [] } } as never,
      undefined,
      undefined,
      {} as never,
    );
    expect((internalRes.details as { error?: unknown }).error).toBe(true);
    expect(internalSnap.counts()).toEqual({ visualReads: 0, deviceDetailsCalls: 0 });

    const rawCrawl = makeDirectRegisterIosHarness({});
    await expect(
      rawCrawl.mobile.activeTransport!.readScreen({ fresh: true, raw: true, afterAction: false }, AbortSignal.timeout(5_000)),
    ).rejects.toThrow();
    expect(rawCrawl.counts()).toEqual({ visualReads: 0, deviceDetailsCalls: 0, committed: 0 });

    for (const guard of [
      { screenshotsBlocked: true },
      { phoneOffline: true },
      { streamStop: true },
      { picturesGone: true },
    ]) {
      const blocked = makeDirectRegisterIosHarness(guard);
      const res = await blocked.mobile.readScreenForModel(AbortSignal.timeout(5_000));
      expect(res.ok).toBe(false);
      expect(blocked.counts()).toEqual({ visualReads: 0, deviceDetailsCalls: 0, committed: 0 });
    }
  });

  test("refuses fallback when deviceDetails reports locked, driver_attention, or offline, and fails open on null or error", async () => {
    const blockingDetails: DeviceDetails[] = [
      LOCKED_DETAILS,
      { status: "connected", locked: true },
      { status: "connected", screen_lock_state: "locked" },
      { status: "offline" },
      { status: "connected", device_info: { driver_attention: { code: "locked", message: "Unlock iPhone", recoverable: false } } },
      { status: "connected", driver_attention: { code: "pairing_rejected" } } as unknown as DeviceDetails,
    ];

    for (const details of blockingDetails) {
      const unit = makeDirectRegisterIosHarness({
        deviceDetails: async () => details,
      });
      const res = await unit.mobile.readScreenForModel(AbortSignal.timeout(5_000));
      expect(res.ok).toBe(false);
      expect(unit.counts()).toEqual({ visualReads: 0, deviceDetailsCalls: 1, committed: 0 });
    }

    const nullDetails = makeDirectRegisterIosHarness({
      deviceDetails: async () => null,
    });
    const nullRes = await nullDetails.mobile.readScreenForModel(AbortSignal.timeout(5_000));
    expect(nullRes.ok).toBe(true);
    expect(nullDetails.counts()).toEqual({ visualReads: 1, deviceDetailsCalls: 1, committed: 1 });

    const throwingDetails = makeDirectRegisterIosHarness({
      deviceDetails: async () => {
        throw new Error("transient device details error");
      },
    });
    const throwRes = await throwingDetails.mobile.readScreenForModel(AbortSignal.timeout(5_000));
    expect(throwRes.ok).toBe(true);
    expect(throwingDetails.counts()).toEqual({ visualReads: 1, deviceDetailsCalls: 1, committed: 1 });
  });

  test("refuses fallback on non-AX refusal errors without calling deviceDetails or pictureReader", async () => {
    const refusalErrors: Array<{ error_message: string; status?: number }> = [
      { error_message: "Your phone went offline", status: 404 },
      { error_message: "device_not_found", status: 404 },
      { error_message: "The phone is locked. Enter passcode to unlock.", status: 409 },
      { error_message: "driver_attention: cable_disconnected", status: 503 },
      { error_message: "scrub hold active for secret", status: 409 },
      { error_message: "aborted" },
    ];

    for (const err of refusalErrors) {
      const unit = makeDirectRegisterIosHarness({ getUiStateError: err });
      const res = await unit.mobile.readScreenForModel(AbortSignal.timeout(5_000));
      expect(res.ok).toBe(false);
      expect(unit.counts()).toEqual({ visualReads: 0, deviceDetailsCalls: 0, committed: 0 });
    }
  });
});
