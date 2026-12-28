import { afterEach, describe, expect, test } from "bun:test";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { StructuredNode } from "@lusor/format";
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
import {
  clearAwakeableOutcome,
  forgetMechanicalRunners,
  getDirectRunner,
} from "../src/extensions/mobile-use/registry.js";
import { createScreenReads } from "../src/extensions/mobile-use/screen.js";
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

function makeNode(resourceId: string, text: string): StructuredNode & { package_name: string } {
  return {
    stable_id: resourceId,
    class_name: "android.widget.TextView",
    text,
    content_desc: "",
    resource_id: resourceId,
    package_name: "com.example.app",
    depth: 0,
    visibility_pct: 100,
    bounds: { left: 40, top: 200, right: 440, bottom: 280 },
    flags: {
      clickable: true,
      enabled: true,
      focusable: true,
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

function makeVisualView(app = "com.example.webview"): ScreenView {
  const els: ScreenElement[] = [
    {
      index: null,
      label: "Continue",
      desc: "",
      ident: "",
      cls: "button",
      frame: [120, 600, 300, 88],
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
    reads: [{ text: "Continue", frame: [120, 600, 300, 88], junk: false }],
    text: JSON.stringify({
      app,
      title: "WebView",
      elements: [{ ref: "e0", type: "button", label: "Continue", frame: [120, 600, 300, 88] }],
    }),
    app,
    title: "WebView",
    shot: { mimeType: "image/png", data: TINY_PNG_B64 },
    size: { width: 1080, height: 2400 },
    pending: null,
    covered: true,
    ms: { capture: 15, ocr: 20 },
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
      size: { width: 1080, height: 2400 },
      shot: { mimeType: "image/png", data: TINY_PNG_B64 },
      statusBarEnd: 0,
    }),
    async crawlListing() {
      return {
        els: [],
        reads: [],
        title: "",
        size: { width: 1080, height: 2400 },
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

const LOCKED_DETAILS: DeviceDetails = {
  status: "connected",
  locked: true,
  screen_lock_state: "locked",
  device_info: { screen_lock_events: true },
};

const UNLOCKED_DETAILS: DeviceDetails = {
  status: "connected",
  locked: false,
  screen_lock_state: "unlocked",
  device_info: { screen_lock_events: true },
};

async function createAndroidHarness(opts: {
  readMode?: ReadMode;
  ownAndroid?: boolean;
  direct?: boolean;
  capture: () => Promise<CaptureOutcome>;
  deviceDetails?: () => Promise<DeviceDetails | null>;
  registerProvider?: boolean;
}) {
  const sessionId = `sess-null-root-${randomUUID().slice(0, 8)}`;
  const awakeableId = opts.direct ? `awk-null-root-${randomUUID().slice(0, 8)}` : undefined;
  activeSessions.push({ sessionId, awakeableId });

  const transport = opts.direct ? createInMemoryCompletionTransport() : null;
  if (transport) registerCompletionTransport(transport);

  let visualReads = 0;
  let deviceDetailsCalls = 0;

  if (opts.registerProvider !== false) {
    registerScreenReaderProvider(
      makeProvider(() => {
        visualReads++;
        return makeVisualView();
      }),
    );
  }

  const tools = new Map<string, ToolDefinition>();
  const pi = {
    on: () => undefined,
    registerTool: (def: ToolDefinition) => {
      tools.set(def.name, def);
    },
    appendEntry: () => undefined,
    getActiveTools: () => [...tools.keys()],
    setActiveTools: () => undefined,
    setThinkingLevel: () => undefined,
  } as unknown as ExtensionAPI;

  const driver: DeviceDriver = {
    async dispatch(): Promise<VerbOutcome> {
      return { answered: true, reply: { ok: true } };
    },
    capture: opts.capture,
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
      return opts.deviceDetails ? opts.deviceDetails() : null;
    },
    async vaultCapability() {
      return null;
    },
    async foregroundApp() {
      return { bundleId: "com.example.webview", name: "WebView" };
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
      MOBILE_USE_OWN_ANDROID: opts.ownAndroid ? "1" : "0",
      MOBILE_USE_DEVICE_ID: "dev-null-root",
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
    async runDirectState(): Promise<Record<string, unknown>> {
      const runDirect = getDirectRunner(sessionId);
      expect(runDirect).not.toBeNull();
      await runDirect!([{ type: "state" }], true);
      const settled = await transport!.wait(awakeableId!);
      expect(settled.status).toBe("resolved");
      return (settled.status === "resolved" ? settled.payload : {}) as Record<string, unknown>;
    },
    counts: () => ({ visualReads, deviceDetailsCalls }),
  };
}

describe("Android null root hybrid visual fallback", () => {
  test("falls back to visual pictureReader in hybrid mode for direct state and phone_snapshot", async () => {
    const direct = await createAndroidHarness({
      readMode: "hybrid",
      ownAndroid: false,
      direct: true,
      capture: async () => ({
        answered: true,
        reply: { error: "null root (no interactive window)" },
      }),
    });

    const payload = await direct.runDirectState();
    expect(payload.status).toBe("completed");
    expect(JSON.stringify(payload)).toContain("Continue");
    expect(direct.counts()).toEqual({ visualReads: 1, deviceDetailsCalls: 0 });

    const snapHarness = await createAndroidHarness({
      readMode: "hybrid",
      ownAndroid: false,
      capture: async () => ({
        answered: true,
        reply: { error: "null root (no interactive window)" },
      }),
    });
    const snap = snapHarness.tools.get("phone_snapshot")!;
    const res = await snap.execute(
      "snap-null-root",
      { progress: { cursor: { next: "read screen" }, list: [] } },
      undefined,
      undefined,
      {} as never,
    );

    expect((res.details as { error?: unknown }).error).not.toBe(true);
    expect((res.details as { source?: unknown }).source).toBe("screenshot");
    expect((res.details as { element_count?: unknown }).element_count).toBe(1);
    const text = (res.content[0] as { text: string }).text;
    expect(text).toContain("Continue");
    expect(snapHarness.counts()).toEqual({ visualReads: 1, deviceDetailsCalls: 0 });
  });

  test("adds zero extra calls on normal Android tree reads", async () => {
    const direct = await createAndroidHarness({
      readMode: "hybrid",
      ownAndroid: true,
      direct: true,
      capture: async () => ({
        answered: true,
        reply: {
          nodes: [makeNode("com.example.app:id/home", "Home")],
          screen_dimensions: "1080x2400",
        },
      }),
    });
    const payload = await direct.runDirectState();
    expect(payload.status).toBe("completed");
    expect(direct.counts()).toEqual({ visualReads: 0, deviceDetailsCalls: 0 });

    const snapHarness = await createAndroidHarness({
      readMode: "hybrid",
      ownAndroid: true,
      capture: async () => ({
        answered: true,
        reply: {
          nodes: [makeNode("com.example.app:id/home", "Home")],
          screen_dimensions: "1080x2400",
        },
      }),
    });
    const res = await snapHarness.tools.get("phone_snapshot")!.execute(
      "snap-normal",
      { progress: { cursor: { next: "read" }, list: [] } },
      undefined,
      undefined,
      {} as never,
    );

    expect((res.details as { error?: unknown }).error).not.toBe(true);
    expect(snapHarness.counts()).toEqual({ visualReads: 0, deviceDetailsCalls: 0 });
  });

  test("preserves null root refusal in tree mode without invoking pictureReader", async () => {
    const direct = await createAndroidHarness({
      readMode: "tree",
      ownAndroid: false,
      direct: true,
      capture: async () => ({
        answered: true,
        reply: { error: "null root (no interactive window)" },
      }),
    });
    const payload = await direct.runDirectState();
    expect(payload.status).toBe("failed");
    expect(String(payload.message ?? "")).toMatch(/null root/i);
    expect(direct.counts()).toEqual({ visualReads: 0, deviceDetailsCalls: 0 });

    const snapHarness = await createAndroidHarness({
      readMode: "tree",
      ownAndroid: false,
      capture: async () => ({
        answered: true,
        reply: { error: "null root (no interactive window)" },
      }),
    });
    const res = await snapHarness.tools.get("phone_snapshot")!.execute(
      "snap-tree-null",
      { progress: { cursor: { next: "read" }, list: [] } },
      undefined,
      undefined,
      {} as never,
    );
    expect((res.details as { error?: unknown }).error).toBe(true);
    expect((res.content[0] as { text: string }).text).toMatch(/null root/i);
    expect(snapHarness.counts()).toEqual({ visualReads: 0, deviceDetailsCalls: 0 });
  });

  test("preserves null root refusal on locked own_android and falls back when unlocked", async () => {
    const lockedDirect = await createAndroidHarness({
      readMode: "hybrid",
      ownAndroid: true,
      direct: true,
      capture: async () => ({
        answered: true,
        reply: { error: "null root (no interactive window)" },
      }),
      deviceDetails: async () => LOCKED_DETAILS,
    });
    const lockedPayload = await lockedDirect.runDirectState();
    expect(lockedPayload.status).toBe("failed");
    expect(String(lockedPayload.message ?? "")).toMatch(/null root/i);
    expect(lockedDirect.counts()).toEqual({ visualReads: 0, deviceDetailsCalls: 1 });

    const lockedSnapHarness = await createAndroidHarness({
      readMode: "hybrid",
      ownAndroid: true,
      capture: async () => ({
        answered: true,
        reply: { error: "null root (no interactive window)" },
      }),
      deviceDetails: async () => LOCKED_DETAILS,
    });
    const lockedSnap = await lockedSnapHarness.tools.get("phone_snapshot")!.execute(
      "snap-locked",
      { progress: { cursor: { next: "read" }, list: [] } },
      undefined,
      undefined,
      {} as never,
    );
    expect((lockedSnap.details as { error?: unknown }).error).toBe(true);
    expect(lockedSnapHarness.counts()).toEqual({ visualReads: 0, deviceDetailsCalls: 1 });

    const unlockedDirect = await createAndroidHarness({
      readMode: "hybrid",
      ownAndroid: true,
      direct: true,
      capture: async () => ({
        answered: true,
        reply: { error: "null root (no interactive window)" },
      }),
      deviceDetails: async () => UNLOCKED_DETAILS,
    });
    const unlockedPayload = await unlockedDirect.runDirectState();
    expect(unlockedPayload.status).toBe("completed");
    expect(JSON.stringify(unlockedPayload)).toContain("Continue");
    expect(unlockedDirect.counts()).toEqual({ visualReads: 1, deviceDetailsCalls: 1 });

    const unlockedSnapHarness = await createAndroidHarness({
      readMode: "hybrid",
      ownAndroid: true,
      capture: async () => ({
        answered: true,
        reply: { error: "null root (no interactive window)" },
      }),
      deviceDetails: async () => UNLOCKED_DETAILS,
    });
    const unlockedSnap = await unlockedSnapHarness.tools.get("phone_snapshot")!.execute(
      "snap-unlocked",
      { progress: { cursor: { next: "read" }, list: [] } },
      undefined,
      undefined,
      {} as never,
    );
    expect((unlockedSnap.details as { error?: unknown }).error).not.toBe(true);
    expect((unlockedSnap.details as { source?: unknown }).source).toBe("screenshot");
    expect(unlockedSnapHarness.counts()).toEqual({ visualReads: 1, deviceDetailsCalls: 1 });
  });

  test("refuses visual fallback when screenshotsBlocked is true", async () => {
    let visualReads = 0;
    let detailsCalls = 0;
    registerScreenReaderProvider(
      makeProvider(() => {
        visualReads++;
        return makeVisualView();
      }),
    );

    const readPolicy = createReadPolicy("hybrid", "android", false, {
      actions: () => 0,
      foregroundApp: async () => ({ bundleId: "com.example.webview", name: "WebView" }),
    });

    const mockMobile = {
      config: { platform: "android", own_android: false, session_id: "sess-blocked", workspace_id: "ws-1", device_shell: false },
      screenshotsBlocked: () => true,
      registerToolMU: () => undefined,
      processProgressField: async () => undefined,
      readMode: "hybrid",
      screenshotExposureResult: () => ({ content: [{ type: "text", text: "blocked" }], details: { error: true } }),
      readPolicy,
      allocateReplayStepIndex: () => 0,
      withMaybeCapture: async () => ({ content: [], details: {} }),
      offerScreenshot: () => undefined,
      noteStreamFrame: () => undefined,
      servedFromTree: () => undefined,
      noteStreamMiss: () => undefined,
      driver: {
        deviceDetails: async () => {
          detailsCalls++;
          return UNLOCKED_DETAILS;
        },
        checkAndroidLockScreen: async () => "unlocked" as const,
        guardedScreenRead: async () => ({ answered: false, status: 501, body: "unused" }),
      },
      SEND_CACHE_MAX_AGE_MS: 1500,
      STREAM_CAPTURE_TIMEOUT_MS: 25_000,
      console: { info: () => undefined, warn: () => undefined, error: () => undefined },
      egress: { project: <T,>(v: T) => v },
      streamPicturesGone: () => undefined,
      mechanicalRun: false,
      treeAnswers: () => false,
      stopForStream: () => undefined,
      IOS_NO_STREAM_STOP: "",
      DEVICE_REPLY_CEILING_MS: 10_000,
      stopSignal: undefined,
      aiBilled: false,
      knownApp: () => "",
      sessionCheckerProblem: () => "none",
      jevAskEgress: async () => ({}),
      onJudgeUsage: () => undefined,
      deviceDriver: undefined,
      byokRead: null,
      popupAnswers: undefined,
      noteRepeatScreenRead: () => undefined,
      noteCaptureForSaveHold: async () => undefined,
      elementsShowRegisteredValue: () => false,
      SCREEN_READ_FAILED_TEXT: "failed",
      byokScreen: false,
      a11yEngine: false,
      captureUiViaSidecar: async () => ({ ok: false as const, error: "null root (no interactive window)" }),
      dispatchTypedVerb: async () => ({ ok: true }),
      textTargetParams: () => ({}),
      commitCaptureSideEffects: async () => undefined,
      deviceMutationSeq: 0,
      lastInteractiveElements: [],
      sessionShotCache: { prime: () => undefined },
    } as unknown as MobileSession;

    const screen = createScreenReads(mockMobile);
    const res = await screen.uiStateResult({ ui: true });

    expect(res.details.error).toBe(true);
    expect(res.content[0]?.text).toMatch(/null root/i);
    expect(visualReads).toBe(0);
    expect(detailsCalls).toBe(0);
  });
});
