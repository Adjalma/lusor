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
import type { RunAnalyticsSignal } from "../src/analytics.js";
import {
  completionTransport,
  createInMemoryCompletionTransport,
  registerCompletionTransport,
} from "../src/completion.js";
import { IosTreeReadError } from "../src/extensions/mobile-use/ios.js";
import {
  clearAwakeableOutcome,
  forgetMechanicalRunners,
  getScrapeRunner,
} from "../src/extensions/mobile-use/registry.js";
import { createScrape } from "../src/extensions/mobile-use/scrape.js";
import { createMobileUseExtension, type MobileSession } from "../src/extensions/mobile-use/session.js";
import { createReadPolicy } from "../src/read-policy.js";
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
const FALLBACK_PNG_BYTES = Buffer.from("fallback-frame-bytes");

const IOS_HEALTHY_TREE = [
  "Application, {{0, 0}, {393, 852}}, identifier: 'com.apple.Preferences'",
  "  StaticText, {{20, 60}, {200, 36}}, label: 'Settings'",
  "  Button, {{20, 120}, {353, 44}}, label: 'General'",
].join("\n");

const UNLOCKED_DETAILS: DeviceDetails = {
  status: "connected",
  locked: false,
  screen_lock_state: "unlocked",
  device_info: { screen_lock_events: true, driver_attention: null },
};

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

function makeVisualView(app = "com.apple.Preferences", size = { width: 393, height: 852 }): ScreenView {
  const els: ScreenElement[] = [
    {
      index: null,
      label: "About",
      desc: "",
      ident: "",
      cls: "text",
      frame: [20, 60, 200, 36],
      src: "screen",
      value: "",
      on: null,
      type: "text",
    },
    {
      index: null,
      label: "iOS Version 27.0",
      desc: "",
      ident: "",
      cls: "text",
      frame: [20, 120, 353, 44],
      src: "screen",
      value: "",
      on: null,
      type: "text",
    },
  ];
  return {
    seq: 1,
    at: performance.now(),
    els,
    reads: [
      { text: "About", frame: [20, 60, 200, 36], junk: false },
      { text: "iOS Version 27.0", frame: [20, 120, 353, 44], junk: false },
    ],
    text: JSON.stringify({
      app,
      title: "About",
      elements: [
        { ref: "e0", type: "text", label: "About", frame: [20, 60, 200, 36] },
        { ref: "e1", type: "text", label: "iOS Version 27.0", frame: [20, 120, 353, 44] },
      ],
    }),
    app,
    title: "About",
    shot: { mimeType: "image/png", data: TINY_PNG_B64 },
    size,
    pending: null,
    covered: true,
    ms: { capture: 10, ocr: 15 },
  };
}

function makeProvider(onRead: () => Promise<ScreenView> | ScreenView): ScreenReaderProvider {
  let latest: ScreenView | null = null;
  const reader: ScreenReader = {
    async read() {
      latest = await onRead();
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
    lastFrame: () => FALLBACK_PNG_BYTES,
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

async function createScrapeHarness(opts: {
  readMode?: ReadMode;
  scrapeSpec?: Record<string, unknown>;
  getUiState: () => Promise<VerbOutcome>;
  deviceDetails?: () => Promise<DeviceDetails | null>;
  onVisualRead?: () => Promise<ScreenView> | ScreenView;
  registerProvider?: boolean;
}) {
  const sessionId = `sess-ios-scrape-${randomUUID().slice(0, 8)}`;
  const awakeableId = `awk-ios-scrape-${randomUUID().slice(0, 8)}`;
  activeSessions.push({ sessionId, awakeableId });

  const transport = createInMemoryCompletionTransport();
  registerCompletionTransport(transport);

  let visualReads = 0;
  let deviceDetailsCalls = 0;
  const signals: RunAnalyticsSignal[] = [];

  if (opts.registerProvider !== false) {
    registerScreenReaderProvider(
      makeProvider(async () => {
        visualReads++;
        return opts.onVisualRead ? opts.onVisualRead() : makeVisualView();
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
      return { answered: true, reply: { data: TINY_PNG_BYTES, mimeType: "image/png", takenAtMs: Date.now() } };
    },
    async streamFrame(): Promise<FrameOutcome> {
      return { answered: true, reply: { data: TINY_PNG_BYTES, mimeType: "image/png", takenAtMs: Date.now() } };
    },
    async deviceDetails() {
      deviceDetailsCalls++;
      return opts.deviceDetails ? opts.deviceDetails() : UNLOCKED_DETAILS;
    },
    async vaultCapability() {
      return null;
    },
    async foregroundApp() {
      return { bundleId: "com.apple.Preferences", name: "Settings" };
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
      MOBILE_USE_DEVICE_ID: "dev-ios-scrape",
      MOBILE_USE_SESSION_ID: sessionId,
      MOBILE_USE_READ_MODE: opts.readMode ?? "hybrid",
      MOBILE_USE_ADB_POST_DELAY_MS: "0",
      MOBILE_USE_AWAKEABLE_ID: awakeableId,
      MOBILE_USE_SCRAPE: JSON.stringify(
        opts.scrapeSpec ?? {
          url: "app://settings",
          formats: ["markdown"],
          maxScreens: 1,
          freshLaunch: true,
        },
      ),
    },
    {
      deviceDriver: driver,
      noteSignal: (signal) => signals.push(signal),
    },
  );
  await ext(pi);

  return {
    sessionId,
    signals,
    async runScrape(): Promise<Record<string, unknown>> {
      const runner = getScrapeRunner(sessionId);
      expect(runner).not.toBeNull();
      await runner!();
      const settled = await transport.wait(awakeableId);
      expect(settled.status).toBe("resolved");
      return (settled.status === "resolved" ? settled.payload : {}) as Record<string, unknown>;
    },
    counts: () => ({ visualReads, deviceDetailsCalls }),
  };
}

function makeUnitScrapeHarness(opts: {
  readMode?: ReadMode;
  crawlSpec?: Record<string, unknown> | null;
  screenshotsBlocked?: () => boolean;
  phoneOffline?: boolean;
  streamStop?: boolean;
  picturesGone?: boolean;
  deviceDetails?: () => Promise<DeviceDetails | null>;
  onTreeRead: () => Promise<{ screen: Record<string, unknown>; reused: boolean; mutationSeq: number }>;
  onVisualRead?: () => Promise<ScreenView> | ScreenView;
}) {
  let visualReads = 0;
  let deviceDetailsCalls = 0;
  const signals: RunAnalyticsSignal[] = [];
  const infoLogs: string[] = [];

  let latestView: ScreenView | null = null;
  const reader: ScreenReader | null =
    opts.readMode === "tree"
      ? null
      : ({
          async read() {
            visualReads++;
            latestView = opts.onVisualRead ? await opts.onVisualRead() : makeVisualView();
            return latestView;
          },
          current: () => latestView,
          size: () => latestView?.size ?? null,
          lastFrame: () => FALLBACK_PNG_BYTES,
          async names() {
            return latestView;
          },
        } as unknown as ScreenReader);

  const readPolicy = createReadPolicy(opts.readMode ?? "hybrid", "ios", false, {
    actions: () => 0,
    foregroundApp: async () => ({ bundleId: "com.apple.Preferences", name: "Settings" }),
  });

  const mobile = {
    driver: {
      deviceDetails: async () => {
        deviceDetailsCalls++;
        return opts.deviceDetails ? opts.deviceDetails() : UNLOCKED_DETAILS;
      },
    },
    config: {
      platform: "ios",
      session_id: "sess-scrape-unit",
      halt_on_interruption: false,
      device_shell: false,
    },
    egress: { project: (s: string) => s, hasSecret: () => false },
    egressDeep: <T>(value: T) => value,
    egressText: (s: string) => s,
    scrapeStreamStop: new AbortController(),
    scrapeSpec: null,
    stopForStream: () => undefined,
    crawlSpec: opts.crawlSpec ?? null,
    videoCrawl: null,
    console: {
      info: (msg: string) => infoLogs.push(msg),
      warn: () => undefined,
      error: () => undefined,
    },
    extractState: { outputMode: "unofficial", answer: null },
    settleMechanical: async () => undefined,
    systemScrape: null,
    readMode: opts.readMode ?? "hybrid",
    byokVision: false,
    byokScreen: false,
    onJudgeUsage: null,
    enqueueEventWrite: async () => undefined,
    EVENT_INSERT_TIMEOUT_MS: 5_000,
    recordingStartedAt: Date.now(),
    recordingBudgetDeadlineMs: Date.now() + 60_000,
    appMap: null,
    readPolicy,
    sessionCheckerProblem: () => "disabled",
    jevAskEgress: async () => ({}),
    screenshotsBlocked: () => opts.screenshotsBlocked?.() ?? false,
    knownApp: () => "com.apple.Preferences",
    extract: async () => ({ answers: {} }),
    screenshotExposureError: "screenshot_secret_exposure",
    stopSignal: undefined,
    interactTurn: null,
    deviceMutationSeq: 0,
    iosReadHold: null,
    iosMap: null,
    interactEngine: {
      read: () => opts.onTreeRead(),
    },
    captureForScreen: async () => ({
      data: TINY_PNG_B64,
      mimeType: "image/png",
      settled: true,
      takenAtMs: Date.now(),
    }),
    frameTakenAt: new WeakMap(),
    phoneOffline: opts.phoneOffline ? { code: "phone_offline" as const, message: "offline" } : undefined,
    streamStop: opts.streamStop ? { code: "stream_unavailable" as const, message: "stopped" } : undefined,
    picturesGone: opts.picturesGone === true,
    noteAnalyticsSignal: (signal: RunAnalyticsSignal) => signals.push(signal),
  } as unknown as MobileSession;

  const scrape = createScrape(mobile);
  const untimed = <T>(_key: string, work: () => Promise<T>) => work();
  const io = scrape.judgedIo(
    reader,
    untimed,
    undefined,
    null,
    "com.apple.Preferences",
    [],
    false,
    false,
  );

  return {
    io,
    scrape,
    mobile,
    signals,
    infoLogs,
    counts: () => ({ visualReads, deviceDetailsCalls }),
  };
}

describe("iOS hybrid scrape guarded AX-timeout visual fallback", () => {
  test("recovers visually on AX timeout and HTTP 504 with analytics signal and scrape fallback log", async () => {
    const errors: Array<{ status: number; error: string }> = [
      { status: 504, error: "device_timeout: no complete AX round before deadline (7477 ms)" },
      { status: 504, error: "upstream timeout" },
    ];

    for (const err of errors) {
      const infoLogs: string[] = [];
      const origInfo = console.info;
      console.info = (...args: unknown[]) => {
        infoLogs.push(args.map((a) => String(a)).join(" "));
      };
      try {
        const harness = await createScrapeHarness({
          readMode: "hybrid",
          getUiState: async () => ({ answered: false, status: err.status, error: err.error }),
        });
        const payload = await harness.runScrape();
        expect(payload.status).toBe("completed");
        expect(JSON.stringify(payload)).toContain("iOS Version 27.0");
        expect(harness.counts()).toEqual({ visualReads: 1, deviceDetailsCalls: 1 });
        expect(harness.signals).toEqual([{ kind: "visual_fallback", fallback: "ios_ax_timeout" }]);
        expect(
          infoLogs.some(
            (line) =>
              line.includes("[screen]")
              && line.includes('"read":"ios_ax_timeout_fallback"')
              && line.includes('"source":"scrape"')
              && line.includes('"elements":2'),
          ),
        ).toBe(true);
      } finally {
        console.info = origInfo;
      }
    }
  });

  test("clears prior treeRead state on fallback so screenshot uses visual reader", async () => {
    let calls = 0;
    const unit = makeUnitScrapeHarness({
      onTreeRead: async () => {
        calls++;
        if (calls === 1) {
          return {
            screen: {
              text: IOS_HEALTHY_TREE,
              tree: IOS_HEALTHY_TREE,
              size: { width: 393, height: 852 },
              app: "com.apple.Preferences",
            },
            reused: false,
            mutationSeq: 0,
          };
        }
        throw new IosTreeReadError(
          "phone_snapshot failed: device_timeout: no complete AX round before deadline (7477 ms)",
          504,
        );
      },
    });

    const first = await unit.io.read(true);
    expect(first.els.some((el) => el.label === "General")).toBe(true);
    expect(await unit.io.screenshot?.()).toBe(`data:image/png;base64,${TINY_PNG_B64}`);
    expect(unit.counts()).toEqual({ visualReads: 0, deviceDetailsCalls: 0 });

    const second = await unit.io.read(true);
    expect(second.title).toBe("About");
    expect(second.els.some((el) => el.label === "iOS Version 27.0")).toBe(true);
    expect(await unit.io.screenshot?.()).toBe(`data:image/png;base64,${FALLBACK_PNG_BYTES.toString("base64")}`);
    expect(unit.counts()).toEqual({ visualReads: 1, deviceDetailsCalls: 1 });
    expect(unit.signals).toEqual([{ kind: "visual_fallback", fallback: "ios_ax_timeout" }]);
    expect(
      unit.infoLogs.some(
        (line) =>
          line.includes('"read":"ios_ax_timeout_fallback"')
          && line.includes('"source":"scrape"')
          && line.includes('"elements":2'),
      ),
    ).toBe(true);
  });

  test("logs ios_ax_timeout_fallback_failed and surfaces original error when visual read throws", async () => {
    const unit = makeUnitScrapeHarness({
      onTreeRead: async () => {
        throw new IosTreeReadError(
          "phone_snapshot failed: device_timeout: no complete AX round before deadline (7477 ms)",
          504,
        );
      },
      onVisualRead: async () => {
        throw new Error("screen OCR upstream unavailable");
      },
    });

    await expect(unit.io.read(true)).rejects.toThrow(
      "the screen could not be read: phone_snapshot failed: device_timeout: no complete AX round before deadline (7477 ms)",
    );
    expect(unit.counts()).toEqual({ visualReads: 1, deviceDetailsCalls: 1 });
    expect(unit.signals).toEqual([]);
    expect(
      unit.infoLogs.some(
        (line) =>
          line.includes('"read":"ios_ax_timeout_fallback_failed"')
          && line.includes('"source":"scrape"')
          && line.includes("screen OCR upstream unavailable"),
      ),
    ).toBe(true);
  });

  test("adds zero deviceDetails or visual reader calls on healthy iOS AX reads", async () => {
    const harness = await createScrapeHarness({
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

    const payload = await harness.runScrape();
    expect(payload.status).toBe("completed");
    expect(JSON.stringify(payload)).toContain("General");
    expect(harness.counts()).toEqual({ visualReads: 0, deviceDetailsCalls: 0 });
    expect(harness.signals).toEqual([]);
  });

  test("refuses fallback for crawl, openedPage crawl reads, tree mode, and session/security guards", async () => {
    const timeoutRead = async () => {
      throw new IosTreeReadError("phone_snapshot failed: device_timeout: no complete AX round", 504);
    };

    const crawlUnit = makeUnitScrapeHarness({
      crawlSpec: { url: "app://settings", formats: ["markdown"] },
      onTreeRead: timeoutRead,
    });
    await expect(crawlUnit.io.read(true)).rejects.toThrow("the screen could not be read:");
    expect(crawlUnit.counts()).toEqual({ visualReads: 0, deviceDetailsCalls: 0 });
    expect(crawlUnit.signals).toEqual([]);

    const crawlPageUnit = makeUnitScrapeHarness({
      onTreeRead: timeoutRead,
    });
    await expect(crawlPageUnit.scrape.openedPage(crawlPageUnit.io, "General", undefined)).rejects.toThrow(
      "the screen could not be read:",
    );
    expect(crawlPageUnit.counts()).toEqual({ visualReads: 0, deviceDetailsCalls: 0 });

    const treeUnit = makeUnitScrapeHarness({
      readMode: "tree",
      onTreeRead: timeoutRead,
    });
    await expect(treeUnit.io.read(true)).rejects.toThrow("the screen could not be read:");
    expect(treeUnit.counts()).toEqual({ visualReads: 0, deviceDetailsCalls: 0 });

    for (const guard of [
      { phoneOffline: true },
      { streamStop: true },
      { picturesGone: true },
    ]) {
      const guarded = makeUnitScrapeHarness({
        ...guard,
        onTreeRead: timeoutRead,
      });
      await expect(guarded.io.read(true)).rejects.toThrow("the screen could not be read:");
      expect(guarded.counts()).toEqual({ visualReads: 0, deviceDetailsCalls: 0 });
      expect(guarded.signals).toEqual([]);
    }

    let blockedNow = false;
    const midReadBlocked = makeUnitScrapeHarness({
      screenshotsBlocked: () => blockedNow,
      onTreeRead: timeoutRead,
      onVisualRead: async () => {
        blockedNow = true;
        return makeVisualView();
      },
    });
    await expect(midReadBlocked.io.read(true)).rejects.toThrow("the screen could not be read:");
    expect(midReadBlocked.counts()).toEqual({ visualReads: 1, deviceDetailsCalls: 1 });
    expect(midReadBlocked.signals).toEqual([]);
  });

  test("refuses fallback when deviceDetails reports locked, offline, or driver_attention", async () => {
    const blockingDetails: DeviceDetails[] = [
      { status: "connected", locked: true, screen_lock_state: "locked" },
      { status: "connected", locked: true },
      { status: "offline" },
      { status: "connected", device_info: { driver_attention: { code: "locked", message: "Unlock iPhone" } } },
      { status: "connected", driver_attention: { code: "pairing_rejected" } } as unknown as DeviceDetails,
    ];

    for (const details of blockingDetails) {
      const unit = makeUnitScrapeHarness({
        deviceDetails: async () => details,
        onTreeRead: async () => {
          throw new IosTreeReadError("phone_snapshot failed: device_timeout: no complete AX round", 504);
        },
      });
      await expect(unit.io.read(true)).rejects.toThrow("the screen could not be read:");
      expect(unit.counts()).toEqual({ visualReads: 0, deviceDetailsCalls: 1 });
      expect(unit.signals).toEqual([]);
    }
  });

  test("refuses fallback on 404, phone_offline, passcode/locked, and driver_attention errors without calling deviceDetails", async () => {
    const refusalErrors: Array<{ status?: number; error: string }> = [
      { status: 404, error: "device_timeout: no complete AX round" },
      { status: 404, error: "Your phone went offline" },
      { status: 504, error: "The phone is locked. Enter passcode to unlock." },
      { status: 504, error: "driver_attention: cable_disconnected" },
      { status: 500, error: "HTTP 500 internal error" },
    ];

    for (const err of refusalErrors) {
      const harness = await createScrapeHarness({
        readMode: "hybrid",
        getUiState: async () => ({ answered: false, status: err.status ?? 500, error: err.error }),
      });
      const payload = await harness.runScrape();
      expect(payload.status).toBe("failed");
      expect(harness.counts()).toEqual({ visualReads: 0, deviceDetailsCalls: 0 });
      expect(harness.signals).toEqual([]);
    }

    const codeRefused = makeUnitScrapeHarness({
      onTreeRead: async () => {
        throw new IosTreeReadError("phone_snapshot failed: upstream timeout", 504, "phone_offline");
      },
    });
    await expect(codeRefused.io.read(true)).rejects.toThrow("the screen could not be read:");
    expect(codeRefused.counts()).toEqual({ visualReads: 0, deviceDetailsCalls: 0 });
    expect(codeRefused.signals).toEqual([]);
  });
});
