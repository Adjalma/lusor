import { afterEach, describe, expect, test } from "bun:test";
import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai";
import { PUBLIC_JUDGE_DEFAULTS, registerJudgeConfig } from "@lusor/local/judge-config";
import { newScreenTrail } from "@lusor/local/judge-steering";
import type { SendCheckModel } from "../src/extensions/mobile-use/contracts.js";
import { createSendGate } from "../src/extensions/mobile-use/send.js";
import type { MobileSession } from "../src/extensions/mobile-use/session.js";

const ENV_KEYS = [
  "LUSOR_JUDGE_API_KEY",
  "LUSOR_JUDGE_BASE_URL",
  "LUSOR_JUDGE_MODEL",
  "LUSOR_JUDGE_API",
  "LUSOR_JUDGE_SEND_CHECK",
] as const;

const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
for (const key of ENV_KEYS) savedEnv[key] = process.env[key];

afterEach(() => {
  registerJudgeConfig(PUBLIC_JUDGE_DEFAULTS);
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

function clearJudgeEnv(): void {
  for (const key of ENV_KEYS) delete process.env[key];
}

function makeModel(): Model<Api> {
  return {
    id: "test-local-model",
    name: "Test Local Model",
    api: "openai-responses",
    provider: "openai",
    baseUrl: "https://example.invalid",
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 4_096,
  };
}

function assistantVerdict(verdict: "yes" | "no"): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text: JSON.stringify({ verdict }) }],
    api: "openai-responses",
    provider: "openai",
    model: "test-local-model",
    usage: {
      input: 100,
      output: 6,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 106,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: Date.now(),
  };
}

const SAMPLE_TREE = [
  `<TextView text="Alice" id="title" [160,140][620,220]>`,
  `<EditText text="Hello" id="compose_input" [40,1800][820,1920]>`,
  `<Button text="OK" id="ok_btn" [40,1500][240,1620]>`,
  `<Button text="Send" id="send_btn" [860,1800][1040,1920]>`,
].join("\n");

const OK_TAP = { x: 140, y: 1560 };
const SEND_TAP = { x: 950, y: 1860 };

interface GateHarness {
  gate: ReturnType<typeof createSendGate>;
  getCaptureCalls: () => number;
  getSendCheckCalls: () => number;
}

function createGateHarness(opts: {
  ageMs: number;
  sendTreeFresh: boolean;
  lastReadTree?: string | null;
  verdict?: "yes" | "no";
}): GateHarness {
  clearJudgeEnv();
  let captureCalls = 0;
  let sendCheckCalls = 0;
  const verdict = opts.verdict ?? "yes";
  const lastReadTree = opts.lastReadTree === undefined ? SAMPLE_TREE : opts.lastReadTree;

  const sendCheckModel: SendCheckModel = {
    model: makeModel(),
    completeSimple: async () => {
      sendCheckCalls++;
      return assistantVerdict(verdict);
    },
  };

  const mobile = {
    egress: {
      project: <T>(value: T): T => value,
      scrubDeep: <T>(value: T): T => value,
    },
    config: {
      session_id: "test-send-tree-fresh-reuse",
      platform: "android" as const,
    },
    console: {
      info() {},
      warn() {},
    },
    sendScreens: lastReadTree ? [lastReadTree] : [],
    sendScreenPkgs: lastReadTree ? ["com.example.msg"] : [],
    extract: async () => null,
    screenshotsBlocked: () => true,
    judge: async () => null,
    sendTreeFresh: opts.sendTreeFresh,
    lastReadTree,
    lastReadAtMs: performance.now() - opts.ageMs,
    judgeTask: 'Send "Hello" to Alice',
    screenTrail: newScreenTrail(),
    spendCapStopped: false,
    sessionHasSecrets: false,
    sendCheckModel,
    journal() {},
    journalJudgeVerdict() {},
    screenReaderFor: async () => null,
    postActionFrame: async () => null,
    captureUiViaSidecar: async () => {
      captureCalls++;
      return { ok: true as const, bundle: { elements: SAMPLE_TREE } };
    },
    commitCaptureSideEffects: async () => {},
  } as unknown as MobileSession;

  return {
    gate: createSendGate(mobile),
    getCaptureCalls: () => captureCalls,
    getSendCheckCalls: () => sendCheckCalls,
  };
}

describe("hostedSendGate sendTreeFresh reuse window", () => {
  test("reuses lastReadTree with 0 extra UI captures for a non-send tap when sendTreeFresh is true and age is 3s", async () => {
    const h = createGateHarness({ ageMs: 3_000, sendTreeFresh: true });

    const refusal = await h.gate.hostedSendGate("tap", OK_TAP, undefined);

    expect(refusal).toBeNull();
    expect(h.getCaptureCalls()).toBe(0);
    expect(h.getSendCheckCalls()).toBe(0);
  });

  test("forces a fresh UI capture for a non-send tap when lastReadTree is older than 10s", async () => {
    const h = createGateHarness({ ageMs: 11_000, sendTreeFresh: true });

    const refusal = await h.gate.hostedSendGate("tap", OK_TAP, undefined);

    expect(refusal).toBeNull();
    expect(h.getCaptureCalls()).toBe(1);
    expect(h.getSendCheckCalls()).toBe(0);
  });

  test("forces a fresh UI capture for a non-send tap when sendTreeFresh is false even at age 3s", async () => {
    const h = createGateHarness({ ageMs: 3_000, sendTreeFresh: false });

    const refusal = await h.gate.hostedSendGate("tap", OK_TAP, undefined);

    expect(refusal).toBeNull();
    expect(h.getCaptureCalls()).toBe(1);
    expect(h.getSendCheckCalls()).toBe(0);
  });

  test("still triggers a fresh UI read and send check for a send-like tap at age 3s", async () => {
    const h = createGateHarness({ ageMs: 3_000, sendTreeFresh: true, verdict: "no" });

    const refusal = await h.gate.hostedSendGate("tap", SEND_TAP, undefined);

    expect(refusal).not.toBeNull();
    expect(refusal?.isError).toBe(true);
    expect(refusal?.details.reason).toBe("destination_unconfirmed");
    expect(h.getCaptureCalls()).toBe(1);
    expect(h.getSendCheckCalls()).toBe(1);
  });

  test("still triggers a fresh UI read and send check for an irreversible tap at age 3s", async () => {
    const h = createGateHarness({ ageMs: 3_000, sendTreeFresh: true, verdict: "yes" });

    const refusal = await h.gate.hostedSendGate("tap", { ...OK_TAP, irreversible: true }, undefined);

    expect(refusal).toBeNull();
    expect(h.getCaptureCalls()).toBe(1);
    expect(h.getSendCheckCalls()).toBe(1);
  });
});
