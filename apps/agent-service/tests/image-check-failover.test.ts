import { describe, expect, test } from "bun:test";
import type { JevAnswer, JevImage, JevQuestion } from "@lusor/local/checker";
import { hasConsumableImageCheckAnswer, registerImageCheck } from "../src/extensions/mobile-use/image-check.js";
import type { MobileSession } from "../src/extensions/mobile-use/session.js";

const SAMPLE_IMAGE: JevImage = { data: "AAAA", mimeType: "image/png" };

type RegisteredTool = {
  execute: (
    toolCallId: string,
    params: unknown,
    signal?: AbortSignal,
  ) => Promise<{ content: Array<{ type: string; text: string }>; details: Record<string, unknown> }>;
};

type AskOpts = {
  partial?: boolean;
  acceptAnswers?: (answers: Record<string, JevAnswer>) => boolean;
};

function createImageCheckTool(
  primaryAnswers: Record<string, JevAnswer>,
  fallbackAnswers: Record<string, JevAnswer>,
): { tool: RegisteredTool; stats: { primaryCalls: number; fallbackCalls: number; sawPartial: boolean; sawAcceptAnswers: boolean } } {
  let registered: RegisteredTool | null = null;
  const stats = { primaryCalls: 0, fallbackCalls: 0, sawPartial: false, sawAcceptAnswers: false };

  const mobile = {
    registerToolMU(def: RegisteredTool) {
      registered = def;
    },
    processProgressField: async () => {},
    screenshotsBlocked: () => false,
    screenshotExposureResult: () => ({ content: [{ type: "text" as const, text: "blocked" }], details: { error: true } }),
    sessionCheckerProblem: () => null,
    captureForScreen: async () => SAMPLE_IMAGE,
    DEVICE_REPLY_CEILING_MS: 5_000,
    imageCheckCrops: async () => ({
      regions: {
        screen: {
          image: SAMPLE_IMAGE,
          width: 390,
          height: 844,
          source: { left: 0, top: 0, right: 390, bottom: 844 },
          scale: 1,
          padded: false,
          mapPoint: (x: number, y: number) => [x, y] as const,
        },
      },
      errors: {},
    }),
    jevAskEgress: async (
      _purpose: string,
      _images: Record<string, JevImage>,
      _questions: Record<string, JevQuestion>,
      opts: AskOpts,
    ): Promise<Record<string, JevAnswer>> => {
      stats.primaryCalls++;
      stats.sawPartial = opts.partial === true;
      stats.sawAcceptAnswers = typeof opts.acceptAnswers === "function";
      const accepted = opts.acceptAnswers ? opts.acceptAnswers(primaryAnswers) : Object.keys(primaryAnswers).length > 0;
      if (accepted) return primaryAnswers;
      stats.fallbackCalls++;
      return fallbackAnswers;
    },
    onJudgeUsage: null,
    config: { session_id: "test-session" },
    interactEngine: null,
    imageCheckElement: () => null,
  } as unknown as MobileSession;

  registerImageCheck(mobile);
  if (!registered) throw new Error("check_image tool was not registered");
  return { tool: registered, stats };
}

describe("hasConsumableImageCheckAnswer", () => {
  test("rejects confidence-only or incomplete choice replies and accepts complete unit probability maps", () => {
    const choiceOnly = { pick: { criteria: { a: "Option A", b: "Option B" } } };

    expect(hasConsumableImageCheckAnswer(choiceOnly, { pick: { choice: "a", confidence: 0.91 } })).toBe(false);
    expect(hasConsumableImageCheckAnswer(choiceOnly, { pick: { choice: "a", probabilities: { a: 0.9 } } })).toBe(false);
    expect(hasConsumableImageCheckAnswer(choiceOnly, { pick: { choice: "a", probabilities: { a: 1.2, b: 0 } } })).toBe(false);
    expect(hasConsumableImageCheckAnswer(choiceOnly, { pick: { choice: "c", probabilities: { a: 0.5, b: 0.5 } } })).toBe(false);
    expect(hasConsumableImageCheckAnswer(choiceOnly, { pick: { choice: "a", probabilities: { a: 0.85, b: 0.15 } } })).toBe(true);
  });

  test("accepts mixed batch when at least one check is consumable and validates noul range", () => {
    const mixed = {
      pick: { criteria: { a: "Option A", b: "Option B" } },
      ready: {},
    };

    expect(hasConsumableImageCheckAnswer(mixed, { pick: { choice: "a", confidence: 0.9 }, ready: { noul: 1.5 } })).toBe(false);
    expect(hasConsumableImageCheckAnswer(mixed, { pick: { choice: "a", confidence: 0.9 }, ready: { noul: 0.72 } })).toBe(true);
  });
});

describe("check_image failover acceptance", () => {
  test("choice-only batch with confidence-only primary reply advances to fallback", async () => {
    const { tool, stats } = createImageCheckTool(
      { pick: { choice: "a", confidence: 0.92 } },
      { pick: { choice: "b", confidence: 0.87, probabilities: { a: 0.13, b: 0.87 } } },
    );

    const out = await tool.execute("tc-1", {
      images: { screen: "screen" },
      checks: {
        pick: {
          instructions: "Which button is selected in `screen`?",
          criteria: { a: "First", b: "Second" },
        },
      },
      progress: { plan: ["check screen"] },
    });

    expect(stats.primaryCalls).toBe(1);
    expect(stats.fallbackCalls).toBe(1);
    expect(stats.sawPartial).toBe(true);
    expect(stats.sawAcceptAnswers).toBe(true);
    expect(out.details.checks).toEqual({
      pick: { choice: "b", probabilities: { a: 0.13, b: 0.87 } },
    });
  });

  test("healthy direct choice reply with full probabilities returns without calling fallback", async () => {
    const { tool, stats } = createImageCheckTool(
      { pick: { choice: "a", probabilities: { a: 0.82, b: 0.18 } } },
      { pick: { choice: "b", probabilities: { a: 0.1, b: 0.9 } } },
    );

    const out = await tool.execute("tc-2", {
      images: { screen: "screen" },
      checks: {
        pick: {
          instructions: "Which button is selected in `screen`?",
          criteria: { a: "First", b: "Second" },
        },
      },
      progress: { plan: ["check screen"] },
    });

    expect(stats.primaryCalls).toBe(1);
    expect(stats.fallbackCalls).toBe(0);
    expect(out.details.checks).toEqual({
      pick: { choice: "a", probabilities: { a: 0.82, b: 0.18 } },
    });
  });

  test("consumable partial reply in mixed batch returns without calling fallback", async () => {
    const { tool, stats } = createImageCheckTool(
      {
        pick: { choice: "a", confidence: 0.9 },
        ready: { noul: 0.76 },
      },
      {
        pick: { choice: "a", probabilities: { a: 0.8, b: 0.2 } },
        ready: { noul: 0.9 },
      },
    );

    const out = await tool.execute("tc-3", {
      images: { screen: "screen" },
      checks: {
        pick: {
          instructions: "Which button is selected in `screen`?",
          criteria: { a: "First", b: "Second" },
        },
        ready: {
          instructions: "Is the screen ready in `screen`?",
        },
      },
      progress: { plan: ["check screen"] },
    });

    expect(stats.primaryCalls).toBe(1);
    expect(stats.fallbackCalls).toBe(0);
    expect(out.details.checks).toEqual({
      ready: { probability: 0.76 },
    });
    expect(out.details.refused).toEqual({
      pick: "the checker returned an invalid answer; ask again",
    });
  });
});
