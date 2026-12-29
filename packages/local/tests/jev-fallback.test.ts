import { afterEach, describe, expect, test } from "bun:test";
import { JevError, type JevAnswer, type JevImage, type JevQuestion } from "../src/checker.js";
import { jevInterruption } from "../src/interruption.js";
import type { JudgeUsage } from "../src/judge.js";
import {
  jevAsk,
  jevConfigProblem,
  registeredJevFallback,
  registerJevFallback,
  type JevFallback,
} from "../src/jev.js";

const SAMPLE_IMAGE: JevImage = { data: "AAAA", mimeType: "image/png" };
const SAMPLE_QUESTIONS: Record<string, JevQuestion> = {
  vis: { type: "noul", instructions: "Is the button visible in `screen`?" },
};

const ENV_KEYS = [
  "LUSOR_JEV_BASE_URL",
  "LUSOR_JEV_API_KEY",
  "LUSOR_JEV_MODEL",
  "LUSOR_JEV_PRICE_INPUT",
  "LUSOR_JEV_HEADER",
] as const;

const savedEnv = new Map<string, string | undefined>();
for (const key of ENV_KEYS) savedEnv.set(key, process.env[key]);

function setDirectEnv(enabled: boolean): void {
  if (enabled) {
    process.env.LUSOR_JEV_BASE_URL = "https://checker.example.test";
    process.env.LUSOR_JEV_API_KEY = "test-direct-key";
    process.env.LUSOR_JEV_MODEL = "checker-direct";
  } else {
    for (const key of ENV_KEYS) delete process.env[key];
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  registerJevFallback(null);
  for (const key of ENV_KEYS) {
    const prev = savedEnv.get(key);
    if (prev === undefined) delete process.env[key];
    else process.env[key] = prev;
  }
});

describe("jevAsk fallback seam", () => {
  test("healthy direct primary returns immediately with zero fallback calls", async () => {
    setDirectEnv(true);
    let fallbackCalls = 0;
    const fallback: JevFallback = async () => {
      fallbackCalls++;
      return { vis: { noul: 0.1 } };
    };
    registerJevFallback(fallback);
    expect(registeredJevFallback()).toBe(fallback);

    let fetchCalls = 0;
    const usageRecords: JudgeUsage[] = [];
    const customFetch = (async () => {
      fetchCalls++;
      return jsonResponse({ answers: { vis: { noul: 0.92 } }, usage: { input_tokens: 1200 } });
    }) as unknown as typeof globalThis.fetch;

    const answers = await jevAsk("test:healthy", { screen: SAMPLE_IMAGE }, SAMPLE_QUESTIONS, {
      onUsage: (u) => usageRecords.push(u),
      fetch: customFetch,
    });

    expect(answers).toEqual({ vis: { noul: 0.92 } });
    expect(fetchCalls).toBe(1);
    expect(fallbackCalls).toBe(0);
    expect(usageRecords.length).toBe(1);
    expect(usageRecords[0]!.usage.input).toBe(1200);
  });

  test("direct HTTP 402 triggers registered fallback with primary error", async () => {
    setDirectEnv(true);
    let capturedMessage = "";
    let capturedPurpose = "";
    const fallback: JevFallback = async (purpose, _images, _questions, _opts, primaryError) => {
      capturedPurpose = purpose;
      capturedMessage = primaryError.message;
      return { vis: { noul: 0.88 } };
    };
    registerJevFallback(fallback);

    let fetchCalls = 0;
    const customFetch = (async () => {
      fetchCalls++;
      return jsonResponse({ error: "insufficient_credits" }, 402);
    }) as unknown as typeof globalThis.fetch;

    const answers = await jevAsk("test:http402", { screen: SAMPLE_IMAGE }, SAMPLE_QUESTIONS, {
      onUsage: null,
      fetch: customFetch,
    });

    expect(answers).toEqual({ vis: { noul: 0.88 } });
    expect(fetchCalls).toBe(1);
    expect(capturedPurpose).toBe("test:http402");
    expect(capturedMessage).toContain("HTTP 402");
  });

  test("direct HTTP 500 triggers registered fallback", async () => {
    setDirectEnv(true);
    let fallbackCalls = 0;
    let capturedMessage = "";
    registerJevFallback(async (_purpose, _images, _questions, _opts, primaryError) => {
      fallbackCalls++;
      capturedMessage = primaryError.message;
      return { vis: { noul: 0.77 } };
    });

    const customFetch = (async () => jsonResponse({ error: "upstream" }, 500)) as unknown as typeof globalThis.fetch;
    const answers = await jevAsk("test:http500", { screen: SAMPLE_IMAGE }, SAMPLE_QUESTIONS, {
      onUsage: null,
      fetch: customFetch,
    });

    expect(answers).toEqual({ vis: { noul: 0.77 } });
    expect(fallbackCalls).toBe(1);
    expect(capturedMessage).toContain("HTTP 500");
  });

  test("direct timeout after retries triggers registered fallback", async () => {
    setDirectEnv(true);
    let fetchCalls = 0;
    let fallbackCalls = 0;
    let capturedMessage = "";
    registerJevFallback(async (_purpose, _images, _questions, _opts, primaryError) => {
      fallbackCalls++;
      capturedMessage = primaryError.message;
      return { vis: { noul: 0.66 } };
    });

    const customFetch = (async () => {
      fetchCalls++;
      const err = new Error("timed out");
      err.name = "TimeoutError";
      throw err;
    }) as unknown as typeof globalThis.fetch;

    const answers = await jevAsk("test:timeout", { screen: SAMPLE_IMAGE }, SAMPLE_QUESTIONS, {
      onUsage: null,
      fetch: customFetch,
    });

    expect(answers).toEqual({ vis: { noul: 0.66 } });
    expect(fetchCalls).toBe(2);
    expect(fallbackCalls).toBe(1);
    expect(capturedMessage).toContain("could not be reached");
  });

  test("direct unreadable JSON and missing required answers trigger registered fallback", async () => {
    setDirectEnv(true);
    let fallbackCalls = 0;
    registerJevFallback(async () => {
      fallbackCalls++;
      return { vis: { noul: 0.55 } };
    });

    const badJsonFetch = (async () => new Response("not-json", { status: 200 })) as unknown as typeof globalThis.fetch;
    const a1 = await jevAsk("test:badjson", { screen: SAMPLE_IMAGE }, SAMPLE_QUESTIONS, {
      onUsage: null,
      fetch: badJsonFetch,
    });
    expect(a1).toEqual({ vis: { noul: 0.55 } });
    expect(fallbackCalls).toBe(1);

    const missingAnsFetch = (async () => jsonResponse({ answers: {} })) as unknown as typeof globalThis.fetch;
    const a2 = await jevAsk("test:missing", { screen: SAMPLE_IMAGE }, SAMPLE_QUESTIONS, {
      onUsage: null,
      fetch: missingAnsFetch,
    });
    expect(a2).toEqual({ vis: { noul: 0.55 } });
    expect(fallbackCalls).toBe(2);

    const emptyPartialAns = await jevAsk("test:partial-empty", { screen: SAMPLE_IMAGE }, SAMPLE_QUESTIONS, {
      onUsage: null,
      fetch: missingAnsFetch,
      partial: true,
    });
    expect(emptyPartialAns).toEqual({ vis: { noul: 0.55 } });
    expect(fallbackCalls).toBe(3);

    const emptyObjFetch = (async () => jsonResponse({ answers: { vis: {}, kind: {} } })) as unknown as typeof globalThis.fetch;
    const emptyObjAns = await jevAsk(
      "test:partial-empty-objects",
      { screen: SAMPLE_IMAGE },
      {
        vis: { type: "noul", instructions: "Visible?" },
        kind: { type: "choice", instructions: "Kind?", criteria: { a: "A", none: "None" } },
      },
      {
        onUsage: null,
        fetch: emptyObjFetch,
        partial: true,
      },
    );
    expect(emptyObjAns).toEqual({ vis: { noul: 0.55 } });
    expect(fallbackCalls).toBe(4);

    const partialOneOfTwoFetch = (async () =>
      jsonResponse({ answers: { a: { noul: 0.81 } } })) as unknown as typeof globalThis.fetch;
    const partialAns = await jevAsk(
      "test:partial-usable",
      { screen: SAMPLE_IMAGE },
      {
        a: { type: "noul", instructions: "First?" },
        b: { type: "noul", instructions: "Second?" },
      },
      {
        onUsage: null,
        fetch: partialOneOfTwoFetch,
        partial: true,
      },
    );
    expect(partialAns).toEqual({ a: { noul: 0.81 } });
    expect(fallbackCalls).toBe(4);

    const noBoxFetch = (async () => jsonResponse({ answers: { target: { confidence: 0 } } })) as unknown as typeof globalThis.fetch;
    const noBoxAns = await jevAsk(
      "test:no-box",
      { screen: SAMPLE_IMAGE },
      { target: { type: "box", instructions: "Target box" } },
      {
        onUsage: null,
        fetch: noBoxFetch,
        partial: true,
      },
    );
    expect(noBoxAns).toEqual({ target: { confidence: 0 } });
    expect(fallbackCalls).toBe(4);

    const emptyBoxFetch = (async () => jsonResponse({ answers: { target: {} } })) as unknown as typeof globalThis.fetch;
    const emptyBoxAns = await jevAsk(
      "test:empty-box",
      { screen: SAMPLE_IMAGE },
      { target: { type: "box", instructions: "Target box" } },
      {
        onUsage: null,
        fetch: emptyBoxFetch,
        partial: true,
      },
    );
    expect(emptyBoxAns).toEqual({ target: {} });
    expect(fallbackCalls).toBe(4);

    const emptyQuestionsAns = await jevAsk("test:empty-questions", { screen: SAMPLE_IMAGE }, {}, {
      onUsage: null,
      fetch: missingAnsFetch,
      partial: true,
    });
    expect(emptyQuestionsAns).toEqual({});
    expect(fallbackCalls).toBe(4);
  });

  test("bare choice answer without confidence or probabilities fails over even with partial: true", async () => {
    setDirectEnv(true);
    let fallbackCalls = 0;
    const interruptionQuestions: Record<string, JevQuestion> = {
      blocker: {
        type: "choice",
        instructions: "What covers the app?",
        criteria: { passcode: "Passcode", alert: "Alert", none: "None" },
      },
      close: { type: "box", instructions: "Close button" },
      shown: { type: "noul", instructions: "Close button shown?" },
    };

    registerJevFallback(async () => {
      fallbackCalls++;
      return { blocker: { choice: "none", confidence: 0.96, probabilities: { passcode: 0.02, alert: 0.02, none: 0.96 } } };
    });

    const bareChoiceFetch = (async () =>
      jsonResponse({ answers: { blocker: { choice: "none" } } })) as unknown as typeof globalThis.fetch;
    const bareAns = await jevAsk("test:bare-choice", { screen: SAMPLE_IMAGE }, interruptionQuestions, {
      onUsage: null,
      fetch: bareChoiceFetch,
      partial: true,
    });
    expect(bareAns).toEqual({
      blocker: { choice: "none", confidence: 0.96, probabilities: { passcode: 0.02, alert: 0.02, none: 0.96 } },
    });
    expect(fallbackCalls).toBe(1);

    const missingNoneProbFetch = (async () =>
      jsonResponse({ answers: { blocker: { choice: "passcode", probabilities: { passcode: 0.8 } } } })) as unknown as typeof globalThis.fetch;
    await jevAsk("test:choice-missing-none-prob", { screen: SAMPLE_IMAGE }, interruptionQuestions, {
      onUsage: null,
      fetch: missingNoneProbFetch,
      partial: true,
    });
    expect(fallbackCalls).toBe(2);

    const validProbChoiceFetch = (async () =>
      jsonResponse({ answers: { blocker: { choice: "passcode", probabilities: { passcode: 0.8, none: 0.1 } } } })) as unknown as typeof globalThis.fetch;
    const validProbAns = await jevAsk("test:choice-valid-probs", { screen: SAMPLE_IMAGE }, interruptionQuestions, {
      onUsage: null,
      fetch: validProbChoiceFetch,
      partial: true,
    });
    expect(validProbAns).toEqual({ blocker: { choice: "passcode", probabilities: { passcode: 0.8, none: 0.1 } } });
    expect(fallbackCalls).toBe(2);

    const validConfChoiceFetch = (async () =>
      jsonResponse({ answers: { blocker: { choice: "none", confidence: 0.94 } } })) as unknown as typeof globalThis.fetch;
    const validConfAns = await jevAsk("test:choice-valid-conf", { screen: SAMPLE_IMAGE }, interruptionQuestions, {
      onUsage: null,
      fetch: validConfChoiceFetch,
      partial: true,
    });
    expect(validConfAns).toEqual({ blocker: { choice: "none", confidence: 0.94 } });
    expect(fallbackCalls).toBe(2);
  });

  test("missing direct config routes straight to configured fallback", async () => {
    setDirectEnv(false);
    let fetchCalls = 0;
    let fallbackCalls = 0;
    let capturedMessage = "";
    registerJevFallback(async (_purpose, _images, _questions, _opts, primaryError) => {
      fallbackCalls++;
      capturedMessage = primaryError.message;
      return { vis: { noul: 0.91 } };
    });

    const customFetch = (async () => {
      fetchCalls++;
      return jsonResponse({ answers: { vis: { noul: 0.1 } } });
    }) as unknown as typeof globalThis.fetch;

    const answers = await jevAsk("test:nodirect", { screen: SAMPLE_IMAGE }, SAMPLE_QUESTIONS, {
      onUsage: null,
      fetch: customFetch,
    });

    expect(answers).toEqual({ vis: { noul: 0.91 } });
    expect(fetchCalls).toBe(0);
    expect(fallbackCalls).toBe(1);
    expect(capturedMessage).toContain("not configured");
  });

  test("aborted signal never calls fallback (direct configured, mid-flight, or missing direct config)", async () => {
    let fallbackCalls = 0;
    registerJevFallback(async () => {
      fallbackCalls++;
      return { vis: { noul: 0.5 } };
    });

    setDirectEnv(true);
    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      jevAsk("test:aborted-direct", { screen: SAMPLE_IMAGE }, SAMPLE_QUESTIONS, {
        signal: preAborted.signal,
        onUsage: null,
      }),
    ).rejects.toThrow(JevError);
    expect(fallbackCalls).toBe(0);

    const midFlight = new AbortController();
    const abortingFetch = (async () => {
      midFlight.abort();
      throw new Error("aborted");
    }) as unknown as typeof globalThis.fetch;
    await expect(
      jevAsk("test:aborted-midflight", { screen: SAMPLE_IMAGE }, SAMPLE_QUESTIONS, {
        signal: midFlight.signal,
        onUsage: null,
        fetch: abortingFetch,
      }),
    ).rejects.toThrow(JevError);
    expect(fallbackCalls).toBe(0);

    setDirectEnv(false);
    await expect(
      jevAsk("test:aborted-nodirect", { screen: SAMPLE_IMAGE }, SAMPLE_QUESTIONS, {
        signal: preAborted.signal,
        onUsage: null,
      }),
    ).rejects.toThrow(JevError);
    expect(fallbackCalls).toBe(0);
  });

  test("mayDispatch() === false never calls fallback (before primary or flipped before fallback)", async () => {
    let fallbackCalls = 0;
    registerJevFallback(async () => {
      fallbackCalls++;
      return { vis: { noul: 0.5 } };
    });

    setDirectEnv(true);
    await expect(
      jevAsk("test:refused-direct", { screen: SAMPLE_IMAGE }, SAMPLE_QUESTIONS, {
        onUsage: null,
        mayDispatch: () => false,
      }),
    ).rejects.toThrow(JevError);
    expect(fallbackCalls).toBe(0);

    let allowed = true;
    const failingThenBlockedFetch = (async () => {
      allowed = false;
      return jsonResponse({ error: "fail" }, 402);
    }) as unknown as typeof globalThis.fetch;
    await expect(
      jevAsk("test:refused-midflight", { screen: SAMPLE_IMAGE }, SAMPLE_QUESTIONS, {
        onUsage: null,
        mayDispatch: () => allowed,
        fetch: failingThenBlockedFetch,
      }),
    ).rejects.toThrow(JevError);
    expect(fallbackCalls).toBe(0);

    setDirectEnv(false);
    await expect(
      jevAsk("test:refused-nodirect", { screen: SAMPLE_IMAGE }, SAMPLE_QUESTIONS, {
        onUsage: null,
        mayDispatch: () => false,
      }),
    ).rejects.toThrow(JevError);
    expect(fallbackCalls).toBe(0);
  });

  test("jevConfigProblem reflects direct config and fallback isConfigured availability", async () => {
    setDirectEnv(false);
    expect(jevConfigProblem()).not.toBeNull();

    let configured = false;
    let fallbackCalls = 0;
    const dynamicFallback: JevFallback = Object.assign(
      async (): Promise<Record<string, JevAnswer>> => {
        fallbackCalls++;
        return { vis: { noul: 0.9 } };
      },
      { isConfigured: () => configured },
    );
    registerJevFallback(dynamicFallback);
    expect(jevConfigProblem()).not.toBeNull();

    await expect(
      jevAsk("test:unconfigured-fallback", { screen: SAMPLE_IMAGE }, SAMPLE_QUESTIONS, { onUsage: null }),
    ).rejects.toThrow(JevError);
    expect(fallbackCalls).toBe(0);

    configured = true;
    expect(jevConfigProblem()).toBeNull();
    const res = await jevAsk("test:configured-fallback", { screen: SAMPLE_IMAGE }, SAMPLE_QUESTIONS, { onUsage: null });
    expect(res).toEqual({ vis: { noul: 0.9 } });
    expect(fallbackCalls).toBe(1);

    setDirectEnv(true);
    configured = false;
    expect(jevConfigProblem()).toBeNull();
    const failFetch = (async () => jsonResponse({ error: "fail" }, 503)) as unknown as typeof globalThis.fetch;
    await expect(
      jevAsk("test:direct-only-fail", { screen: SAMPLE_IMAGE }, SAMPLE_QUESTIONS, { onUsage: null, fetch: failFetch }),
    ).rejects.toThrow("HTTP 503");
    expect(fallbackCalls).toBe(1);
  });

  test("wraps non-JevError thrown by fallback as JevError", async () => {
    setDirectEnv(false);
    registerJevFallback(async () => {
      throw new Error("fallback exploded");
    });

    let caught: unknown = null;
    try {
      await jevAsk("test:wrap-error", { screen: SAMPLE_IMAGE }, SAMPLE_QUESTIONS, { onUsage: null });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(JevError);
    expect((caught as Error).message).toBe("fallback exploded");
  });

  test("interruption check fails over when only shown or close is returned, and accepts valid blocker-only or full replies directly", async () => {
    setDirectEnv(true);
    let fallbackCalls = 0;
    registerJevFallback(async () => {
      fallbackCalls++;
      return {
        blocker: {
          choice: "alert",
          confidence: 0.91,
          probabilities: { passcode: 0.01, faceid: 0.01, sheet: 0.02, alert: 0.91, banner: 0.02, none: 0.03 },
        },
        close: { box: { left: 0.4, top: 0.6, right: 0.6, bottom: 0.7 }, confidence: 0.88 },
        shown: { noul: 0.93 },
      };
    });

    const checkerWithFetch = (customFetch: typeof globalThis.fetch) => ({
      ask: (
        purpose: string,
        images: Record<string, JevImage>,
        questions: Record<string, JevQuestion>,
        opts?: { partial?: boolean; signal?: AbortSignal; acceptAnswers?: (answers: Record<string, JevAnswer>) => boolean },
      ) => jevAsk(purpose, images, questions, { onUsage: null, fetch: customFetch, ...opts }),
    });

    const frame = { shot: SAMPLE_IMAGE, size: { width: 400, height: 800 } };

    const shownOnlyFetch = (async () =>
      jsonResponse({ answers: { shown: { noul: 0.9 } } })) as unknown as typeof globalThis.fetch;
    const fromShownOnly = await jevInterruption(frame, checkerWithFetch(shownOnlyFetch));
    expect(fallbackCalls).toBe(1);
    expect(fromShownOnly).toEqual({
      name: "a popup over the app",
      kind: "modal",
      press: { x: 200, y: 520, box: [160, 480, 240, 560] },
    });

    const closeOnlyFetch = (async () =>
      jsonResponse({ answers: { close: {} } })) as unknown as typeof globalThis.fetch;
    const fromCloseOnly = await jevInterruption(frame, checkerWithFetch(closeOnlyFetch));
    expect(fallbackCalls).toBe(2);
    expect(fromCloseOnly).toEqual({
      name: "a popup over the app",
      kind: "modal",
      press: { x: 200, y: 520, box: [160, 480, 240, 560] },
    });

    const blockerOnlyClearFetch = (async () =>
      jsonResponse({ answers: { blocker: { choice: "none", confidence: 0.95 } } })) as unknown as typeof globalThis.fetch;
    const clearDirect = await jevInterruption(frame, checkerWithFetch(blockerOnlyClearFetch));
    expect(clearDirect).toBeNull();
    expect(fallbackCalls).toBe(2);

    const blockerOnlyModalFetch = (async () =>
      jsonResponse({ answers: { blocker: { choice: "alert", probabilities: { alert: 0.85, none: 0.1 } } } })) as unknown as typeof globalThis.fetch;
    const modalDirect = await jevInterruption(frame, checkerWithFetch(blockerOnlyModalFetch));
    expect(modalDirect).toEqual({ name: "a popup over the app", kind: "modal", press: null });
    expect(fallbackCalls).toBe(2);

    const healthyFullFetch = (async () =>
      jsonResponse({
        answers: {
          blocker: { choice: "none", confidence: 0.97, probabilities: { none: 0.97, alert: 0.03 } },
          close: { confidence: 0 },
          shown: { noul: 0.02 },
        },
      })) as unknown as typeof globalThis.fetch;
    const healthyDirect = await jevInterruption(frame, checkerWithFetch(healthyFullFetch));
    expect(healthyDirect).toBeNull();
    expect(fallbackCalls).toBe(2);
  });

  test("acceptAnswers triggers fallback for confidence-only choice when caller requires probability maps", async () => {
    setDirectEnv(true);
    let fallbackCalls = 0;
    const choiceQuestions: Record<string, JevQuestion> = {
      pick: {
        type: "choice",
        instructions: "Which card matches `ref`?",
        criteria: { a: "Card A", b: "Card B" },
      },
    };
    const requireChoiceProbs = (answers: Record<string, JevAnswer>): boolean => {
      const a = answers.pick;
      return Boolean(
        a &&
        typeof a.choice === "string" &&
        a.probabilities &&
        typeof a.probabilities.a === "number" &&
        typeof a.probabilities.b === "number",
      );
    };

    registerJevFallback(async () => {
      fallbackCalls++;
      return { pick: { choice: "a", confidence: 0.88, probabilities: { a: 0.88, b: 0.12 } } };
    });

    const confidenceOnlyFetch = (async () =>
      jsonResponse({ answers: { pick: { choice: "a", confidence: 0.91 } } })) as unknown as typeof globalThis.fetch;
    const failoverAns = await jevAsk("test:choice-probs-failover", { ref: SAMPLE_IMAGE }, choiceQuestions, {
      onUsage: null,
      fetch: confidenceOnlyFetch,
      partial: true,
      acceptAnswers: requireChoiceProbs,
    });
    expect(failoverAns).toEqual({ pick: { choice: "a", confidence: 0.88, probabilities: { a: 0.88, b: 0.12 } } });
    expect(fallbackCalls).toBe(1);

    const fullProbsFetch = (async () =>
      jsonResponse({ answers: { pick: { choice: "b", probabilities: { a: 0.14, b: 0.86 } } } })) as unknown as typeof globalThis.fetch;
    const directAns = await jevAsk("test:choice-probs-direct", { ref: SAMPLE_IMAGE }, choiceQuestions, {
      onUsage: null,
      fetch: fullProbsFetch,
      partial: true,
      acceptAnswers: requireChoiceProbs,
    });
    expect(directAns).toEqual({ pick: { choice: "b", probabilities: { a: 0.14, b: 0.86 } } });
    expect(fallbackCalls).toBe(1);
  });
});
