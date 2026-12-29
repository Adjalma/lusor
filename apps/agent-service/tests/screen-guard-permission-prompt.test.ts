import { afterEach, describe, expect, test } from "bun:test";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { StructuredNode } from "@lusor/format";
import type { DeviceDetails, VerbOutcome, VerbRequest } from "@lusor/local/device-driver";
import {
  completionTransport,
  createInMemoryCompletionTransport,
  registerCompletionTransport,
} from "../src/completion.js";
import type { PresenceDriver } from "../src/device-driver-factory.js";
import {
  clearAwakeableOutcome,
  forgetMechanicalRunners,
  getDirectRunner,
} from "../src/extensions/mobile-use/registry.js";
import { createMobileUseExtension } from "../src/extensions/mobile-use/session.js";
import {
  ANDROID_PERMISSION_PROMPT_SURFACES,
  createGuardedScreenDriver,
  isAndroidPermissionPromptSurface,
  nodesHaveAndroidPermissionPrompt,
  type ScreenGuardConfig,
} from "../src/screen-guard.js";

const UNLOCKED_DETAILS: DeviceDetails = {
  status: "connected",
  locked: false,
  screen_lock_state: "unlocked",
  device_info: { screen_lock_events: true },
};

const SAMPLE_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function makeNode(
  resourceId: string | null,
  visibilityPct = 100,
  packageName?: string | null,
): StructuredNode & { package_name?: string | null } {
  return {
    stable_id: resourceId ?? "node",
    class_name: "android.view.View",
    resource_id: resourceId,
    text: null,
    content_desc: null,
    depth: 0,
    visibility_pct: visibilityPct,
    bounds: { left: 0, top: 0, right: 100, bottom: 100 },
    flags: {},
    ...(packageName !== undefined ? { package_name: packageName } : {}),
  } as StructuredNode & { package_name?: string | null };
}

interface HarnessOptions {
  platform?: "android" | "ios";
  ownAndroid?: boolean;
  deviceShell?: boolean;
  knownApp?: string;
  foregroundNow?: string;
  observedPermissionSurface?: string;
  taskApps?: ReadonlyArray<string>;
}

function makePermissionPromptHarness(opts: HarnessOptions = {}) {
  let dispatchCalls = 0;
  let foregroundNowCalls = 0;
  let observedSurface = opts.observedPermissionSurface ?? "";
  const dispatchedPayloads: VerbRequest[] = [];
  const taskApps = new Set(opts.taskApps ?? ["com.example.task", "com.termux"]);

  const raw: PresenceDriver = {
    async dispatch(request): Promise<VerbOutcome> {
      dispatchCalls++;
      dispatchedPayloads.push(request);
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
    platform: opts.platform ?? "android",
    sessionId: "sess-permission-prompt-test",
    ownAndroid: opts.ownAndroid ?? false,
    deviceShell: opts.deviceShell ?? false,
    mechanicalRun: false,
    byokVision: false,
    byokScreen: false,
    readModeFor: () => "hybrid",
    baseReadMode: () => "hybrid",
    onRead: () => undefined,
    screenshotsBlocked: () => false,
    isCurrentScreenSystemUi: () => false,
    currentPermissionPromptSurface: () => observedSurface,
    judgeLockScreen: async () => "unlocked",
    foregroundNow: async () => {
      foregroundNowCalls++;
      return opts.foregroundNow ?? "";
    },
    askForeground: async () =>
      opts.foregroundNow ? { bundleId: opts.foregroundNow, name: opts.foregroundNow } : null,
    knownApp: () => opts.knownApp ?? "",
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
    setObservedSurface: (surface: string) => {
      observedSurface = surface;
    },
    counts: () => ({ dispatchCalls, foregroundNowCalls }),
    dispatchedPayloads,
  };
}

describe("Android permission prompt helpers", () => {
  test("exports the four Android permission/installer packages and matches GrantPermissions activities", () => {
    expect([...ANDROID_PERMISSION_PROMPT_SURFACES].sort()).toEqual([
      "com.android.packageinstaller",
      "com.android.permissioncontroller",
      "com.google.android.packageinstaller",
      "com.google.android.permissioncontroller",
    ]);

    for (const pkg of ANDROID_PERMISSION_PROMPT_SURFACES) {
      expect(isAndroidPermissionPromptSurface(pkg)).toBe(true);
      expect(isAndroidPermissionPromptSurface(`${pkg}/.SomeActivity`)).toBe(true);
    }
    expect(
      isAndroidPermissionPromptSurface(
        "com.vendor.security/com.vendor.security.ui.GrantPermissionsActivity",
      ),
    ).toBe(true);

    expect(isAndroidPermissionPromptSurface("")).toBe(false);
    expect(isAndroidPermissionPromptSurface("   ")).toBe(false);
    expect(isAndroidPermissionPromptSurface("com.termux")).toBe(false);
    expect(isAndroidPermissionPromptSurface("com.android.permissioncontroller.fake")).toBe(false);
    expect(isAndroidPermissionPromptSurface("com.android.packageinstaller.fake")).toBe(false);
  });

  test("nodesHaveAndroidPermissionPrompt checks visible package_name or resource_id prefix and ignores visibility_pct <= 0", () => {
    expect(nodesHaveAndroidPermissionPrompt([])).toBe(false);
    expect(
      nodesHaveAndroidPermissionPrompt([makeNode("com.termux:id/terminal_view", 100, "com.termux")]),
    ).toBe(false);
    expect(
      nodesHaveAndroidPermissionPrompt([
        makeNode("com.android.permissioncontroller:id/permission_allow_button", 100),
      ]),
    ).toBe(true);
    expect(
      nodesHaveAndroidPermissionPrompt([
        makeNode("com.google.android.permissioncontroller:id/permission_allow_one_time_button", 80),
      ]),
    ).toBe(true);
    expect(
      nodesHaveAndroidPermissionPrompt([
        makeNode("com.android.packageinstaller:id/permission_allow_button", 100),
      ]),
    ).toBe(true);
    expect(
      nodesHaveAndroidPermissionPrompt([
        makeNode("com.google.android.packageinstaller:id/permission_allow_button", 100),
      ]),
    ).toBe(true);
    expect(
      nodesHaveAndroidPermissionPrompt([
        makeNode(null, 100, "com.google.android.permissioncontroller"),
      ]),
    ).toBe(true);
    expect(
      nodesHaveAndroidPermissionPrompt([
        makeNode("com.android.permissioncontroller:id/permission_allow_button", 0, "com.android.permissioncontroller"),
      ]),
    ).toBe(false);
    expect(
      nodesHaveAndroidPermissionPrompt([
        makeNode(null, -1, "com.google.android.permissioncontroller"),
      ]),
    ).toBe(false);
    expect(
      nodesHaveAndroidPermissionPrompt([
        makeNode("com.android.permissioncontroller.fake:id/allow", 100, "com.android.permissioncontroller.fake"),
      ]),
    ).toBe(false);
  });
});

describe("guardedScreenAction Android permission-prompt typing guard", () => {
  test("managed Android refuses bare untargeted typing on observed permission surfaces with 0 foregroundNow calls and allows once cleared or on normal apps", async () => {
    for (const surface of [
      ...ANDROID_PERMISSION_PROMPT_SURFACES,
      "com.oem.permissions/.GrantPermissionsActivity",
    ]) {
      const h = makePermissionPromptHarness({
        ownAndroid: false,
        deviceShell: false,
        observedPermissionSurface: surface,
      });

      const bareType = await h.driver.guardedScreenAction({
        kind: "dispatch",
        verb: "type",
        params: { text: " " },
      });
      expect(bareType.guarded).toBe(false);
      if (!bareType.guarded) {
        expect(bareType.refused).toContain(surface);
      }

      const bareSecret = await h.driver.guardedScreenAction({
        kind: "dispatch",
        verb: "type",
        params: { text: "secret-value", secret: true },
        sendGateSkip: "secret",
      });
      expect(bareSecret.guarded).toBe(false);
      if (!bareSecret.guarded) {
        expect(bareSecret.refused).toContain(surface);
      }

      const bareTypeSecretVerb = await h.driver.guardedScreenAction({
        kind: "dispatch",
        verb: "type_secret",
        params: { secret_id: "app.password" },
        sendGateSkip: "secret",
      });
      expect(bareTypeSecretVerb.guarded).toBe(false);

      expect(h.counts()).toEqual({ dispatchCalls: 0, foregroundNowCalls: 0 });
    }

    const cleared = makePermissionPromptHarness({
      ownAndroid: false,
      deviceShell: false,
      observedPermissionSurface: "com.google.android.permissioncontroller",
    });

    const first = await cleared.driver.guardedScreenAction({
      kind: "dispatch",
      verb: "type",
      params: { text: "hello" },
    });
    expect(first.guarded).toBe(false);

    cleared.setObservedSurface("");
    const afterDismiss = await cleared.driver.guardedScreenAction({
      kind: "dispatch",
      verb: "type",
      params: { text: "hello" },
    });
    expect(afterDismiss.guarded).toBe(true);
    expect(cleared.counts()).toEqual({ dispatchCalls: 1, foregroundNowCalls: 0 });

    const termux = makePermissionPromptHarness({
      ownAndroid: false,
      deviceShell: false,
      observedPermissionSurface: "com.termux",
    });
    const termuxRes = await termux.driver.guardedScreenAction({
      kind: "dispatch",
      verb: "type",
      params: { text: "ls -la\n" },
    });
    expect(termuxRes.guarded).toBe(true);
    expect(termux.counts()).toEqual({ dispatchCalls: 1, foregroundNowCalls: 0 });
  });

  test("ownAndroid with deviceShell reuses lock.front with 0 extra foregroundNow calls", async () => {
    const blocked = makePermissionPromptHarness({
      ownAndroid: true,
      deviceShell: true,
      foregroundNow: "com.google.android.permissioncontroller",
      observedPermissionSurface: "",
    });

    const refused = await blocked.driver.guardedScreenAction({
      kind: "dispatch",
      verb: "type",
      params: { text: " " },
    });
    expect(refused.guarded).toBe(false);
    if (!refused.guarded) {
      expect(refused.refused).toContain("com.google.android.permissioncontroller");
    }
    expect(blocked.counts()).toEqual({ dispatchCalls: 0, foregroundNowCalls: 1 });

    const allowed = makePermissionPromptHarness({
      ownAndroid: true,
      deviceShell: true,
      foregroundNow: "com.termux",
      observedPermissionSurface: "com.google.android.permissioncontroller",
    });

    const okRes = await allowed.driver.guardedScreenAction({
      kind: "dispatch",
      verb: "type",
      params: { text: "pwd\n" },
    });
    expect(okRes.guarded).toBe(true);
    expect(allowed.counts()).toEqual({ dispatchCalls: 1, foregroundNowCalls: 1 });
  });

  test("ownAndroid without deviceShell reuses foreignAppRefusal's single foregroundNow when knownApp is empty", async () => {
    const blocked = makePermissionPromptHarness({
      ownAndroid: true,
      deviceShell: false,
      knownApp: "",
      foregroundNow: "com.android.packageinstaller",
      observedPermissionSurface: "",
    });

    const refused = await blocked.driver.guardedScreenAction({
      kind: "dispatch",
      verb: "type",
      params: { text: "hello" },
    });
    expect(refused.guarded).toBe(false);
    if (!refused.guarded) {
      expect(refused.refused).toContain("com.android.packageinstaller");
    }
    expect(blocked.counts()).toEqual({ dispatchCalls: 0, foregroundNowCalls: 1 });

    const cachedKnown = makePermissionPromptHarness({
      ownAndroid: true,
      deviceShell: false,
      knownApp: "com.example.task",
      foregroundNow: "com.example.unused",
      observedPermissionSurface: "com.android.permissioncontroller",
    });

    const refusedFromObserved = await cachedKnown.driver.guardedScreenAction({
      kind: "dispatch",
      verb: "type",
      params: { text: "hello" },
    });
    expect(refusedFromObserved.guarded).toBe(false);
    expect(cachedKnown.counts()).toEqual({ dispatchCalls: 0, foregroundNowCalls: 0 });
  });

  test("targeted typing and explicit tap/Back/Home actions pass through on permission surfaces without leaking internal flags", async () => {
    const h = makePermissionPromptHarness({
      ownAndroid: false,
      deviceShell: false,
      observedPermissionSurface: "com.google.android.permissioncontroller",
    });

    const targetedFlag = await h.driver.guardedScreenAction({
      kind: "dispatch",
      verb: "type",
      params: { text: "Camera" },
      dispatchParams: { text: "Camera" },
      targetedType: true,
    });
    expect(targetedFlag.guarded).toBe(true);
    expect(h.dispatchedPayloads[0]?.params).toEqual({ text: "Camera" });
    expect("targetedType" in (h.dispatchedPayloads[0]?.params ?? {})).toBe(false);

    const withTarget = await h.driver.guardedScreenAction({
      kind: "dispatch",
      verb: "type",
      params: { text: "Location", target: "Search apps" },
      dispatchParams: { text: "Location" },
    });
    expect(withTarget.guarded).toBe(true);

    const withIndex = await h.driver.guardedScreenAction({
      kind: "dispatch",
      verb: "type",
      params: { text: "Contacts", index: 0 },
    });
    expect(withIndex.guarded).toBe(true);

    const withBounds = await h.driver.guardedScreenAction({
      kind: "dispatch",
      verb: "type",
      params: { text: "Storage", bounds: { left: 10, top: 20, right: 200, bottom: 80 } },
    });
    expect(withBounds.guarded).toBe(true);

    const withRect = await h.driver.guardedScreenAction({
      kind: "dispatch",
      verb: "type",
      params: { text: "Microphone", rect: "10,20,200,80" },
    });
    expect(withRect.guarded).toBe(true);

    const withCoords = await h.driver.guardedScreenAction({
      kind: "dispatch",
      verb: "type",
      params: { text: "Phone", x: 120, y: 240 },
    });
    expect(withCoords.guarded).toBe(true);

    const tapAllow = await h.driver.guardedScreenAction({
      kind: "dispatch",
      verb: "tap",
      params: { x: 540, y: 1200 },
    });
    expect(tapAllow.guarded).toBe(true);

    const pressBack = await h.driver.guardedScreenAction({
      kind: "dispatch",
      verb: "key",
      params: { keyCode: 4 },
    });
    expect(pressBack.guarded).toBe(true);

    const pressHome = await h.driver.guardedScreenAction({
      kind: "dispatch",
      verb: "key",
      params: { keyCode: 3 },
    });
    expect(pressHome.guarded).toBe(true);

    expect(h.counts()).toEqual({ dispatchCalls: 9, foregroundNowCalls: 0 });
  });

  test("iOS is unaffected", async () => {
    const h = makePermissionPromptHarness({
      platform: "ios",
      ownAndroid: false,
      deviceShell: false,
      foregroundNow: "com.google.android.permissioncontroller",
      observedPermissionSurface: "com.google.android.permissioncontroller",
    });

    const res = await h.driver.guardedScreenAction({
      kind: "dispatch",
      verb: "type",
      params: { text: "hello" },
    });
    expect(res.guarded).toBe(true);
    expect(h.counts()).toEqual({ dispatchCalls: 1, foregroundNowCalls: 0 });
  });
});

const activeSessions: Array<{ sessionId: string; awakeableIds: string[] }> = [];
const prevCompletionTransport = completionTransport();

afterEach(() => {
  while (activeSessions.length > 0) {
    const entry = activeSessions.pop();
    if (!entry) continue;
    forgetMechanicalRunners(entry.sessionId);
    for (const id of entry.awakeableIds) clearAwakeableOutcome(id);
  }
  registerCompletionTransport(prevCompletionTransport);
});

describe("session permission-prompt guard across InteractEngine pre-dispatch seq bump", () => {
  async function runDirectBatch(
    actions: Parameters<NonNullable<ReturnType<typeof getDirectRunner>>>[0],
  ) {
    const sessionId = `sess-perm-direct-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    const awakeableId = `${sessionId}-awk`;
    const transport = createInMemoryCompletionTransport();
    registerCompletionTransport(transport);
    activeSessions.push({ sessionId, awakeableIds: [awakeableId] });

    const tools = new Map<string, ToolDefinition>();
    const pi = {
      on: () => undefined,
      registerTool: (def: ToolDefinition) => {
        tools.set(def.name, def);
      },
      appendEntry: () => undefined,
      getActiveTools: () => [...tools.keys()],
      setActiveTools: () => undefined,
    } as unknown as ExtensionAPI;

    let foregroundAppCalls = 0;
    const dispatched: VerbRequest[] = [];
    const captureNodes: Array<StructuredNode & { package_name?: string | null }> = [
      makeNode(
        "com.google.android.permissioncontroller:id/permission_allow_button",
        100,
        "com.google.android.permissioncontroller",
      ),
    ];

    const raw: PresenceDriver = {
      async dispatch(request): Promise<VerbOutcome> {
        dispatched.push(request);
        return { answered: true, reply: { ok: true } };
      },
      async capture() {
        return {
          answered: true,
          reply: {
            nodes: [...captureNodes],
            package_name: "com.google.android.permissioncontroller",
            screen_dimensions: "1080x2400",
          },
        };
      },
      async shell() {
        return { answered: true, reply: { status: "sent" } };
      },
      async takeScreenshot() {
        return { answered: false, status: 503, body: "unavailable" };
      },
      async latestScreenshot() {
        return { answered: false, status: 404, body: "none" };
      },
      async streamFrame() {
        return { answered: false, status: 404, body: "no stream" };
      },
      async deviceDetails() {
        return UNLOCKED_DETAILS;
      },
      async vaultCapability() {
        return null;
      },
      async foregroundApp() {
        foregroundAppCalls++;
        return {
          bundleId: "com.google.android.permissioncontroller",
          name: "Permission controller",
        };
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
        MOBILE_USE_OWN_ANDROID: "0",
        MOBILE_USE_DEVICE_SHELL: "0",
        MOBILE_USE_DEVICE_ID: "dev-perm-direct",
        MOBILE_USE_SESSION_ID: sessionId,
        MOBILE_USE_READ_MODE: "tree",
        MOBILE_USE_ADB_POST_DELAY_MS: "0",
        MOBILE_USE_INTERACT_DIRECT: "1",
        MOBILE_USE_AWAKEABLE_ID: awakeableId,
        MOBILE_USE_TASK: "Interact direct test",
      },
      { deviceDriver: raw },
    );
    await ext(pi);

    const runDirect = getDirectRunner(sessionId);
    expect(runDirect).not.toBeNull();
    await runDirect!(actions, false);
    const settled = await transport.wait(awakeableId);
    expect(settled.status).toBe("resolved");
    const payload = (settled.status === "resolved" ? settled.payload : {}) as {
      status?: string;
      message?: string;
      error?: string;
      results?: Array<{ ok?: boolean; error?: string }>;
    };
    return { payload, dispatched, foregroundAppCalls };
  }

  test("refuses bare untargeted direct type after permission snapshot and allows post-dismissal typing with 0 foregroundApp calls", async () => {
    const blocked = await runDirectBatch([
      { type: "state" },
      { type: "type", text: " " },
    ]);
    expect(blocked.payload.status).toBe("failed");
    expect(
      blocked.payload.message ??
        blocked.payload.error ??
        blocked.payload.results?.[1]?.error ??
        "",
    ).toContain("com.google.android.permissioncontroller");
    expect(blocked.dispatched.length).toBe(0);
    expect(blocked.foregroundAppCalls).toBe(0);

    const dismissed = await runDirectBatch([
      { type: "state" },
      { type: "back" },
      { type: "type", text: "hello" },
    ]);
    expect(dismissed.payload.status).toBe("completed");
    expect(dismissed.dispatched.length).toBe(2);
    expect(dismissed.dispatched[0]?.verb).toBe("back");
    expect(dismissed.dispatched[1]?.verb).toBe("type");
    expect(dismissed.dispatched[1]?.params).toMatchObject({ text: "hello", clear: false });
    expect("targetedType" in (dismissed.dispatched[1]?.params ?? {})).toBe(false);
    expect(dismissed.foregroundAppCalls).toBe(0);
  });
});
