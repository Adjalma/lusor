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
import type { RunAnalyticsSignal } from "../src/analytics.js";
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

const TINY_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const TINY_PNG_BYTES = Buffer.from(TINY_PNG_B64, "base64");

const IOS_HEALTHY_TREE = [
  "Application, {{0, 0}, {393, 852}}, identifier: 'com.apple.Preferences'",
  "  StaticText, {{20, 60}, {200, 36}}, label: 'Settings'",
  "  Button, {{20, 120}, {353, 44}}, label: 'General'",
].join("\n");

const activeSessions: string[] = [];

afterEach(() => {
  while (activeSessions.length > 0) {
    const sessionId = activeSessions.pop();
    if (sessionId) {
      forgetMechanicalRunners(sessionId);
      clearAwakeableOutcome(sessionId);
    }
  }
  registerScreenReaderProvider(null);
});

function makeAndroidNode(resourceId: string, text: string): StructuredNode & { package_name: string } {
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

function makeVisualView(app: string, size: { width: number; height: number }): ScreenView {
  const els: ScreenElement[] = [
    {
      index: null,
      label: "Continue",
      desc: "",
      ident: "",
      cls: "button",
      frame: [40, 600, 300, 60],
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
    reads: [{ text: "Continue", frame: [40, 600, 300, 60], junk: false }],
    text: JSON.stringify({
      app,
      title: "Fallback",
      elements: [{ ref: "e0", type: "button", label: "Continue", frame: [40, 600, 300, 60] }],
    }),
    app,
    title: "Fallback",
    shot: { mimeType: "image/png", data: TINY_PNG_B64 },
    size,
    pending: null,
    covered: true,
    ms: { capture: 10, ocr: 15 },
  };
}

function makeProvider(app: string, size: { width: number; height: number }): ScreenReaderProvider {
  let latest: ScreenView | null = null;
  const reader: ScreenReader = {
    async read() {
      latest = makeVisualView(app, size);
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
      size,
      shot: { mimeType: "image/png", data: TINY_PNG_B64 },
      statusBarEnd: 0,
    }),
    async crawlListing() {
      return {
        els: [],
        reads: [],
        title: "",
        size,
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

async function createHarness(opts: {
  platform: "android" | "ios";
  readMode?: ReadMode;
  capture?: () => Promise<CaptureOutcome>;
  getUiState?: () => Promise<VerbOutcome>;
  streamFrame?: () => Promise<FrameOutcome>;
  takeScreenshot?: () => Promise<ScreenshotOutcome>;
  latestScreenshot?: () => Promise<FrameOutcome>;
  noteSignal?: (signal: RunAnalyticsSignal) => void;
}) {
  const sessionId = `sess-signals-${randomUUID().slice(0, 8)}`;
  activeSessions.push(sessionId);

  const signals: RunAnalyticsSignal[] = [];
  const size = opts.platform === "ios" ? { width: 393, height: 852 } : { width: 1080, height: 2400 };
  registerScreenReaderProvider(makeProvider("com.example.app", size));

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
    async dispatch(req): Promise<VerbOutcome> {
      if (req.verb === "get_ui_state" && opts.getUiState) return opts.getUiState();
      return { answered: true, reply: { ok: true } };
    },
    async capture(): Promise<CaptureOutcome> {
      if (opts.capture) return opts.capture();
      return {
        answered: true,
        reply: {
          nodes: [makeAndroidNode("com.example.app:id/home", "Home")],
          screen_dimensions: "1080x2400",
        },
      };
    },
    async shell() {
      return { answered: true, reply: { status: "sent" } };
    },
    async takeScreenshot(): Promise<ScreenshotOutcome> {
      if (opts.takeScreenshot) return opts.takeScreenshot();
      return { answered: false, status: 503, body: "unavailable" };
    },
    async latestScreenshot(): Promise<FrameOutcome> {
      if (opts.latestScreenshot) return opts.latestScreenshot();
      return { answered: false, status: 404, body: "none" };
    },
    async streamFrame(): Promise<FrameOutcome> {
      if (opts.streamFrame) return opts.streamFrame();
      return {
        answered: true,
        reply: {
          data: TINY_PNG_BYTES,
          mimeType: "image/png",
          takenAtMs: Date.now() + 10,
          displaySize: size,
        },
      };
    },
    async deviceDetails() {
      return UNLOCKED_DETAILS;
    },
    async vaultCapability() {
      return null;
    },
    async foregroundApp() {
      return { bundleId: "com.example.app", name: "Example" };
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
      MOBILE_USE_PLATFORM: opts.platform,
      MOBILE_USE_OWN_ANDROID: "0",
      MOBILE_USE_DEVICE_ID: "dev-signals",
      MOBILE_USE_SESSION_ID: sessionId,
      MOBILE_USE_READ_MODE: opts.readMode ?? "hybrid",
      MOBILE_USE_ADB_POST_DELAY_MS: "0",
      MOBILE_USE_TASK: "Inspect screen",
    },
    {
      deviceDriver: driver,
      noteSignal: opts.noteSignal ?? ((signal) => { signals.push(signal); }),
    },
  );
  await ext(pi);

  return { tools, signals };
}

describe("RunAnalytics noteSignal wiring", () => {
  test("never invokes noteSignal on healthy Android tree and stream reads", async () => {
    const harness = await createHarness({ platform: "android" });

    const snap = await harness.tools.get("phone_snapshot")!.execute(
      "snap-healthy",
      { progress: { cursor: { next: "read" }, list: [] } },
      undefined,
      undefined,
      {} as never,
    );
    expect((snap.details as { error?: unknown }).error).not.toBe(true);

    const shot = await harness.tools.get("screenshot")!.execute(
      "shot-healthy",
      { progress: { cursor: { next: "capture" }, list: [] } },
      undefined,
      undefined,
      { model: { input: ["text", "image"] } } as never,
    );
    expect((shot.details as { error?: unknown }).error).not.toBe(true);
    expect(harness.signals).toEqual([]);
  });

  test("notes native_screenshot_fallback only when stream-frame misses fall back cleanly", async () => {
    const inlineHarness = await createHarness({
      platform: "android",
      streamFrame: async () => ({
        answered: false,
        status: 503,
        body: "stream idle",
        reason: "unavailable",
        miss: "stream_idle",
      }),
      takeScreenshot: async () => ({
        answered: true,
        reply: { ok: true, capture: { png_base64: TINY_PNG_B64, mime_type: "image/png" } },
      }),
    });

    const inlineShot = await inlineHarness.tools.get("screenshot")!.execute(
      "shot-inline-fallback",
      { progress: { cursor: { next: "capture" }, list: [] } },
      undefined,
      undefined,
      { model: { input: ["text", "image"] } } as never,
    );
    expect((inlineShot.details as { error?: unknown }).error).not.toBe(true);
    expect(inlineHarness.signals).toEqual([
      { kind: "native_screenshot_fallback", source: "inline" },
    ]);

    const latestHarness = await createHarness({
      platform: "ios",
      streamFrame: async () => ({
        answered: false,
        status: 503,
        body: "stream idle",
        reason: "unavailable",
        miss: "stream_idle",
      }),
      takeScreenshot: async () => ({
        answered: true,
        reply: { ok: true },
      }),
      latestScreenshot: async () => ({
        answered: true,
        reply: {
          data: TINY_PNG_BYTES,
          mimeType: "image/png",
          takenAtMs: Date.now() + 10,
          displaySize: { width: 393, height: 852 },
        },
      }),
    });

    const latestShot = await latestHarness.tools.get("screenshot")!.execute(
      "shot-latest-fallback",
      { progress: { cursor: { next: "capture" }, list: [] } },
      undefined,
      undefined,
      { model: { input: ["text", "image"] } } as never,
    );
    expect((latestShot.details as { error?: unknown }).error).not.toBe(true);
    expect(latestHarness.signals).toEqual([
      { kind: "native_screenshot_fallback", source: "latest_screenshot" },
    ]);
  });

  test("notes android_null_root visual fallback in hybrid mode and stays silent in tree mode", async () => {
    const hybrid = await createHarness({
      platform: "android",
      readMode: "hybrid",
      capture: async () => ({
        answered: true,
        reply: { error: "null root (no interactive window)" },
      }),
    });

    const hybridRes = await hybrid.tools.get("phone_snapshot")!.execute(
      "snap-android-fallback",
      { progress: { cursor: { next: "read" }, list: [] } },
      undefined,
      undefined,
      {} as never,
    );
    expect((hybridRes.details as { source?: unknown }).source).toBe("screenshot");
    expect(hybrid.signals).toEqual([
      { kind: "visual_fallback", fallback: "android_null_root" },
    ]);

    const treeOnly = await createHarness({
      platform: "android",
      readMode: "tree",
      capture: async () => ({
        answered: true,
        reply: { error: "null root (no interactive window)" },
      }),
    });

    const treeRes = await treeOnly.tools.get("phone_snapshot")!.execute(
      "snap-android-tree-refuse",
      { progress: { cursor: { next: "read" }, list: [] } },
      undefined,
      undefined,
      {} as never,
    );
    expect((treeRes.details as { error?: unknown }).error).toBe(true);
    expect(treeOnly.signals).toEqual([]);
  });

  test("notes ios_ax_timeout visual fallback in hybrid mode and stays silent on healthy or tree reads", async () => {
    const healthy = await createHarness({
      platform: "ios",
      readMode: "hybrid",
      getUiState: async () => ({
        answered: true,
        reply: {
          ok: true,
          capture: {
            a11y_tree: IOS_HEALTHY_TREE,
            phone_state: { packageName: "com.apple.Preferences" },
            device_context: { screen_bounds: { width: 393, height: 852 } },
          },
        },
      }),
    });

    const healthyRes = await healthy.tools.get("phone_snapshot")!.execute(
      "snap-ios-healthy",
      { progress: { cursor: { next: "read" }, list: [] } },
      undefined,
      undefined,
      {} as never,
    );
    expect((healthyRes.details as { error?: unknown }).error).not.toBe(true);
    expect(healthy.signals).toEqual([]);

    const fallback = await createHarness({
      platform: "ios",
      readMode: "hybrid",
      getUiState: async () => ({
        answered: false,
        status: 504,
        error: "no complete AX round within 15s",
      }),
    });

    const fallbackRes = await fallback.tools.get("phone_snapshot")!.execute(
      "snap-ios-fallback",
      { progress: { cursor: { next: "read" }, list: [] } },
      undefined,
      undefined,
      {} as never,
    );
    expect((fallbackRes.details as { source?: unknown }).source).toBe("screenshot");
    expect(fallback.signals).toEqual([
      { kind: "visual_fallback", fallback: "ios_ax_timeout" },
    ]);

    const treeOnly = await createHarness({
      platform: "ios",
      readMode: "tree",
      getUiState: async () => ({
        answered: false,
        status: 504,
        error: "no complete AX round within 15s",
      }),
    });

    const treeRes = await treeOnly.tools.get("phone_snapshot")!.execute(
      "snap-ios-tree-refuse",
      { progress: { cursor: { next: "read" }, list: [] } },
      undefined,
      undefined,
      {} as never,
    );
    expect((treeRes.details as { error?: unknown }).error).toBe(true);
    expect(treeOnly.signals).toEqual([]);
  });

  test("ignores exceptions thrown by noteSignal without breaking fallback reads", async () => {
    const harness = await createHarness({
      platform: "android",
      readMode: "hybrid",
      capture: async () => ({
        answered: true,
        reply: { error: "null root (no interactive window)" },
      }),
      noteSignal: () => {
        throw new Error("analytics sink failure");
      },
    });

    const res = await harness.tools.get("phone_snapshot")!.execute(
      "snap-throwing-sink",
      { progress: { cursor: { next: "read" }, list: [] } },
      undefined,
      undefined,
      {} as never,
    );
    expect((res.details as { error?: unknown }).error).not.toBe(true);
    expect((res.details as { source?: unknown }).source).toBe("screenshot");
  });
});
