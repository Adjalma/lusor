import { describe, expect, test } from "bun:test";
import type { DeviceDetails, VerbOutcome } from "@lusor/local/device-driver";
import type { PresenceDriver } from "../src/device-driver-factory.js";
import { createGuardedScreenDriver, type ScreenGuardConfig } from "../src/screen-guard.js";

const UNLOCKED_DETAILS: DeviceDetails = {
  status: "connected",
  locked: false,
  screen_lock_state: "unlocked",
  device_info: { screen_lock_events: true },
};

const SAMPLE_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

interface HarnessOptions {
  deviceShell: boolean;
  knownApp: string;
  foregroundNow: string;
  taskApps?: ReadonlyArray<string>;
}

function makeForeignAppHarness(opts: HarnessOptions) {
  let dispatchCalls = 0;
  let foregroundNowCalls = 0;
  const taskApps = new Set(opts.taskApps ?? ["com.example.task"]);

  const raw: PresenceDriver = {
    async dispatch(): Promise<VerbOutcome> {
      dispatchCalls++;
      return { answered: true, reply: { ok: true } };
    },
    async capture() {
      return { answered: true, reply: { nodes: [] } };
    },
    async shell() {
      return { answered: true, reply: { status: "ok" } };
    },
    async takeScreenshot() {
      return { answered: false, status: 503, body: "unavailable" };
    },
    async latestScreenshot() {
      return { answered: false, status: 404, body: "none" };
    },
    async streamFrame() {
      return {
        answered: true,
        reply: { data: SAMPLE_PNG, mimeType: "image/png", takenAtMs: Date.now() },
      };
    },
    async deviceDetails() {
      return UNLOCKED_DETAILS;
    },
    async vaultCapability() {
      return null;
    },
    async foregroundApp() {
      return opts.foregroundNow ? { bundleId: opts.foregroundNow, name: opts.foregroundNow } : null;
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

  const cfg: ScreenGuardConfig = {
    platform: "android",
    sessionId: "sess-foreign-app-test",
    ownAndroid: true,
    deviceShell: opts.deviceShell,
    mechanicalRun: false,
    byokVision: false,
    byokScreen: false,
    readModeFor: () => "hybrid",
    baseReadMode: () => "hybrid",
    onRead: () => undefined,
    screenshotsBlocked: () => false,
    isCurrentScreenSystemUi: () => false,
    judgeLockScreen: async () => "unlocked",
    foregroundNow: async () => {
      foregroundNowCalls++;
      return opts.foregroundNow;
    },
    askForeground: async () => (opts.foregroundNow ? { bundleId: opts.foregroundNow, name: opts.foregroundNow } : null),
    knownApp: () => opts.knownApp,
    hasTaskApp: (app) => taskApps.has(app),
    maybeAcceptTaskStartApp: () => undefined,
    reopenApp: () => "com.example.task",
    sendGateActive: () => false,
    currentToolCallId: () => undefined,
    sendLike: () => null,
    refuseByokSend: async () => "",
    hostedSendGate: async () => null,
    noteDeviceAnswer: () => undefined,
  };

  return {
    driver: createGuardedScreenDriver(raw, cfg),
    counts: () => ({ dispatchCalls, foregroundNowCalls }),
  };
}

describe("foreignAppRefusal foreground lookup", () => {
  test("local own-Android reuses non-empty knownApp without calling foregroundNow", async () => {
    const allowed = makeForeignAppHarness({
      deviceShell: false,
      knownApp: "com.example.task",
      foregroundNow: "com.other.unused",
    });

    const okResult = await allowed.driver.guardedScreenAction({
      kind: "dispatch",
      verb: "tap",
      params: { x: 100, y: 200 },
    });

    expect(okResult.guarded).toBe(true);
    expect(allowed.counts().foregroundNowCalls).toBe(0);
    expect(allowed.counts().dispatchCalls).toBe(1);

    const refused = makeForeignAppHarness({
      deviceShell: false,
      knownApp: "com.foreign.app",
      foregroundNow: "com.example.task",
    });

    const refusedResult = await refused.driver.guardedScreenAction({
      kind: "dispatch",
      verb: "tap",
      params: { x: 100, y: 200 },
    });

    expect(refusedResult.guarded).toBe(false);
    if (!refusedResult.guarded) {
      expect(refusedResult.refused).toContain("com.foreign.app");
    }
    expect(refused.counts().foregroundNowCalls).toBe(0);
    expect(refused.counts().dispatchCalls).toBe(0);
  });

  test("local own-Android falls back to foregroundNow when knownApp is empty", async () => {
    const allowed = makeForeignAppHarness({
      deviceShell: false,
      knownApp: "",
      foregroundNow: "com.example.task",
    });

    const okResult = await allowed.driver.guardedScreenAction({
      kind: "dispatch",
      verb: "tap",
      params: { x: 100, y: 200 },
    });

    expect(okResult.guarded).toBe(true);
    expect(allowed.counts().foregroundNowCalls).toBe(1);
    expect(allowed.counts().dispatchCalls).toBe(1);

    const refused = makeForeignAppHarness({
      deviceShell: false,
      knownApp: "",
      foregroundNow: "com.foreign.app",
    });

    const refusedResult = await refused.driver.guardedScreenAction({
      kind: "dispatch",
      verb: "tap",
      params: { x: 100, y: 200 },
    });

    expect(refusedResult.guarded).toBe(false);
    if (!refusedResult.guarded) {
      expect(refusedResult.refused).toContain("com.foreign.app");
    }
    expect(refused.counts().foregroundNowCalls).toBe(1);
    expect(refused.counts().dispatchCalls).toBe(0);
  });

  test("deviceShell always calls foregroundNow even when knownApp is non-empty and fails closed when empty", async () => {
    const foreignOverride = makeForeignAppHarness({
      deviceShell: true,
      knownApp: "com.example.task",
      foregroundNow: "com.foreign.app",
    });

    const overrideResult = await foreignOverride.driver.guardedScreenAction({
      kind: "dispatch",
      verb: "tap",
      params: { x: 100, y: 200 },
    });

    expect(overrideResult.guarded).toBe(false);
    if (!overrideResult.guarded) {
      expect(overrideResult.refused).toContain("com.foreign.app");
    }
    expect(foreignOverride.counts().foregroundNowCalls).toBe(1);
    expect(foreignOverride.counts().dispatchCalls).toBe(0);

    const failClosed = makeForeignAppHarness({
      deviceShell: true,
      knownApp: "com.example.task",
      foregroundNow: "",
    });

    const failClosedResult = await failClosed.driver.guardedScreenAction({
      kind: "dispatch",
      verb: "tap",
      params: { x: 100, y: 200 },
    });

    expect(failClosedResult.guarded).toBe(false);
    if (!failClosedResult.guarded) {
      expect(failClosedResult.refused).toContain("couldn't confirm which app is showing");
    }
    expect(failClosed.counts().foregroundNowCalls).toBe(1);
    expect(failClosed.counts().dispatchCalls).toBe(0);
  });
});
