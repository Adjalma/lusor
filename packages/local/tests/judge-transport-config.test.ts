import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ClassifierApi, ClassifierModel, ClassifierResult } from "@earendil-works/pi-ai";
import { isJudgeConfigured, judge, usageFromBody, type JudgeUsage } from "../src/judge.js";
import {
  PUBLIC_JUDGE_DEFAULTS,
  registerJudgeConfig,
  type JudgeResolvedConfig,
  type JudgeTransport,
} from "../src/judge-config.js";

const ENV_KEYS = [
  "LUSOR_JUDGE_API_KEY",
  "LUSOR_JUDGE_BASE_URL",
  "LUSOR_JUDGE_MODEL",
  "LUSOR_JUDGE_API",
  "LUSOR_JUDGE_PROVIDER",
  "LUSOR_JUDGE_HEADER",
  "LUSOR_JUDGE_TIMEOUT_MS",
] as const;

let savedEnv: Record<string, string | undefined> = {};

function clearJudgeEnv(): void {
  for (const key of ENV_KEYS) delete process.env[key];
}

function makeModel(id: string, api = "custom-transport", provider = "custom-provider"): ClassifierModel<ClassifierApi> {
  return {
    type: "classifier",
    id,
    name: id,
    api,
    provider,
    baseUrl: "https://classifier.example/v1/decisions",
    input: ["text", "image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 65_536,
  };
}

function makeResolved(id = "primary-model", api = "custom-transport"): JudgeResolvedConfig {
  return {
    apiKey: "resolved-key",
    api,
    model: makeModel(id, api),
    header: null,
  };
}

beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  clearJudgeEnv();
  registerJudgeConfig(PUBLIC_JUDGE_DEFAULTS);
});

afterEach(() => {
  registerJudgeConfig(PUBLIC_JUDGE_DEFAULTS);
  for (const key of ENV_KEYS) {
    const prev = savedEnv[key];
    if (prev === undefined) delete process.env[key];
    else process.env[key] = prev;
  }
});

describe("JudgeTransport.resolveConfig and legacy env precedence", () => {
  test("isJudgeConfigured is false with empty env and unregistered transport", () => {
    expect(isJudgeConfigured()).toBe(false);
  });

  test("isJudgeConfigured uses transport.resolveConfig without legacy LUSOR_JUDGE_* env vars", () => {
    const transport: JudgeTransport = {
      api: "custom-transport",
      resolveConfig: () => makeResolved(),
      classify: async () => ({
        api: "custom-transport",
        provider: "custom-provider",
        model: "primary-model",
        answers: { ok: { type: "bool", probability: 0.9 } },
        stopReason: "stop",
        timestamp: Date.now(),
      }),
      image: async () => ({}),
      requestId: () => undefined,
    };
    registerJudgeConfig({ ...PUBLIC_JUDGE_DEFAULTS, name: "custom", transport });
    expect(isJudgeConfigured()).toBe(true);
  });

  test("transport.resolveConfig takes precedence over legacy LUSOR_JUDGE_* env vars", async () => {
    process.env.LUSOR_JUDGE_API_KEY = "legacy-key";
    process.env.LUSOR_JUDGE_BASE_URL = "https://legacy.example/v1";
    process.env.LUSOR_JUDGE_MODEL = "legacy-model";
    process.env.LUSOR_JUDGE_API = "legacy-api";

    const seen: { modelId?: string; apiKey?: string } = {};
    const transport: JudgeTransport = {
      api: "custom-transport",
      resolveConfig: () => makeResolved("resolved-primary", "custom-transport"),
      classify: async (model, _ctx, opts) => {
        seen.modelId = model.id;
        seen.apiKey = opts?.apiKey;
        return {
          api: model.api,
          provider: model.provider,
          model: model.id,
          answers: { check: { type: "bool", probability: 0.1 } },
          stopReason: "stop",
          timestamp: Date.now(),
        };
      },
      image: async () => ({}),
      requestId: () => undefined,
    };
    registerJudgeConfig({ ...PUBLIC_JUDGE_DEFAULTS, name: "custom", transport });

    const res = await judge(
      "precedence_test",
      { check: { type: "bool", instructions: "test", criteria: { true: "yes", false: "no" } } },
      { text: "hello" },
      { onUsage: null },
    );
    expect(seen.modelId).toBe("resolved-primary");
    expect(seen.apiKey).toBe("resolved-key");
    expect(res?.model).toBe("resolved-primary");
  });

  test("registered transport with resolveConfig returning null does not fall back to legacy LUSOR_JUDGE_* env vars", async () => {
    process.env.LUSOR_JUDGE_API_KEY = "legacy-key";
    process.env.LUSOR_JUDGE_BASE_URL = "https://legacy.example/v1";
    process.env.LUSOR_JUDGE_MODEL = "legacy-model";
    process.env.LUSOR_JUDGE_API = "legacy-api";

    expect(isJudgeConfigured()).toBe(true);

    const logged: string[] = [];
    const origLog = console.log;
    console.log = (...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    };

    const origFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = Object.assign(
      async () => {
        fetchCalls++;
        return new Response("{}", { status: 200 });
      },
      { preconnect: origFetch.preconnect },
    );

    try {
      let classifyCalls = 0;
      const transport: JudgeTransport = {
        api: "legacy-api",
        resolveConfig: () => null,
        classify: async (model) => {
          classifyCalls++;
          return {
            api: model.api,
            provider: model.provider,
            model: model.id,
            answers: { check: { type: "bool", probability: 0.2 } },
            stopReason: "stop",
            timestamp: Date.now(),
          };
        },
        image: async () => ({}),
        requestId: () => undefined,
      };
      registerJudgeConfig({ ...PUBLIC_JUDGE_DEFAULTS, name: "null-resolver", transport });
      expect(isJudgeConfigured()).toBe(false);

      const res = await judge(
        "null_resolver_test",
        { check: { type: "bool", instructions: "test", criteria: { true: "yes", false: "no" } } },
        { text: "hello" },
        { onUsage: null },
      );
      expect(res).toBeNull();
      expect(classifyCalls).toBe(0);
      expect(fetchCalls).toBe(0);

      const line = logged.find((l) => l.startsWith("[judge] "));
      expect(line).toBeDefined();
      const parsed = JSON.parse(line!.slice("[judge] ".length)) as Record<string, unknown>;
      expect(parsed.ok).toBe(false);
      expect(parsed.error).toBe("not_configured");

      const legacyTransport: JudgeTransport = {
        api: "legacy-api",
        classify: async (model) => {
          classifyCalls++;
          return {
            api: model.api,
            provider: model.provider,
            model: model.id,
            answers: { check: { type: "bool", probability: 0.2 } },
            stopReason: "stop",
            timestamp: Date.now(),
          };
        },
        image: async () => ({}),
        requestId: () => undefined,
      };
      registerJudgeConfig({ ...PUBLIC_JUDGE_DEFAULTS, name: "legacy-without-resolver", transport: legacyTransport });
      expect(isJudgeConfigured()).toBe(true);

      const legacyRes = await judge(
        "legacy_fallback_test",
        { check: { type: "bool", instructions: "test", criteria: { true: "yes", false: "no" } } },
        { text: "hello" },
        { onUsage: null },
      );
      expect(classifyCalls).toBe(1);
      expect(legacyRes?.model).toBe("legacy-model");

      clearJudgeEnv();
      expect(isJudgeConfigured()).toBe(false);
    } finally {
      console.log = origLog;
      globalThis.fetch = origFetch;
    }
  });
});

describe("judge fallback model reporting, pricing, and dispatch guards", () => {
  test("reports fallback answering model, fallback pricing, and prompt/completion token usage", async () => {
    const usageEvents: JudgeUsage[] = [];
    const logged: string[] = [];
    const origLog = console.log;
    console.log = (...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    };

    const origFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = Object.assign(
      async () => {
        fetchCalls++;
        if (fetchCalls === 1) {
          return new Response(JSON.stringify({ error: "upstream unavailable" }), {
            status: 503,
            headers: { "content-type": "application/json", "x-request-id": "req-primary-fail" },
          });
        }
        return new Response(
          JSON.stringify({
            id: "gen-fallback-1",
            usage: { prompt_tokens: 1_000, completion_tokens: 200 },
          }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        );
      },
      { preconnect: origFetch.preconnect },
    );

    try {
      const transport: JudgeTransport = {
        api: "custom-transport",
        resolveConfig: () => makeResolved("primary-model", "custom-transport"),
        classify: async (model, _ctx, opts): Promise<ClassifierResult> => {
          const runFetch = opts?.fetch ?? globalThis.fetch;
          const r1 = await runFetch("https://classifier.example/v1/decisions", { method: "POST" });
          if (!r1.ok) {
            const r2 = await runFetch("https://classifier.example/v1/chat/completions", { method: "POST" });
            const body = (await r2.json()) as { id?: string };
            return {
              api: model.api,
              provider: "fallback-provider",
              model: "fallback-model",
              responseId: body.id,
              answers: { ok: { type: "bool", probability: 0.85 } },
              stopReason: "stop",
              timestamp: Date.now(),
            };
          }
          throw new Error("unexpected primary ok");
        },
        image: async () => ({}),
        requestId: (response) => response.headers.get("x-request-id") ?? undefined,
      };
      registerJudgeConfig({
        ...PUBLIC_JUDGE_DEFAULTS,
        name: "priced-test",
        prices: {
          "primary-model": { input: 0.2, output: 0 },
          "fallback-model": { input: 0.1, output: 0.5 },
        },
        transport,
      });

      const res = await judge(
        "fallback_test",
        { ok: { type: "bool", instructions: "check", criteria: { true: "yes", false: "no" } } },
        { text: "hello" },
        { onUsage: (u) => usageEvents.push(u) },
      );

      expect(fetchCalls).toBe(2);
      expect(res?.model).toBe("fallback-model");
      expect(res?.inputTokens).toBe(1_000);
      expect(usageEvents).toHaveLength(1);
      expect(usageEvents[0]?.model).toBe("fallback-model");
      expect(usageEvents[0]?.requestId).toBe("gen-fallback-1");
      expect(usageEvents[0]?.usage.input).toBe(1_000);
      expect(usageEvents[0]?.usage.output).toBe(200);
      // 1000 * 0.1 / 1e6 + 200 * 0.5 / 1e6 = 0.0001 + 0.0001 = 0.0002
      expect(usageEvents[0]?.usage.cost.total).toBeCloseTo(0.0002, 10);

      const line = logged.find((l) => l.startsWith("[judge] "));
      expect(line).toBeDefined();
      const parsed = JSON.parse(line!.slice("[judge] ".length)) as Record<string, unknown>;
      expect(parsed.model).toBe("fallback-model");
      expect(parsed.ok).toBe(true);
      expect(parsed.input_tokens).toBe(1_000);
      expect(parsed.output_tokens).toBe(200);
      expect(parsed.request_id).toBe("gen-fallback-1");
    } finally {
      console.log = origLog;
      globalThis.fetch = origFetch;
    }
  });

  test("preserves mayDispatch refusal without invoking underlying fetch", async () => {
    let networkCalls = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = Object.assign(
      async () => {
        networkCalls++;
        return new Response("{}", { status: 200 });
      },
      { preconnect: origFetch.preconnect },
    );

    try {
      const transport: JudgeTransport = {
        api: "custom-transport",
        resolveConfig: () => makeResolved("primary-model", "custom-transport"),
        classify: async (model, _ctx, opts): Promise<ClassifierResult> => {
          const runFetch = opts?.fetch ?? globalThis.fetch;
          try {
            await runFetch("https://classifier.example/v1/decisions", { method: "POST" });
            return {
              api: model.api,
              provider: model.provider,
              model: model.id,
              answers: { ok: { type: "bool", probability: 0.5 } },
              stopReason: "stop",
              timestamp: Date.now(),
            };
          } catch (error) {
            return {
              api: model.api,
              provider: model.provider,
              model: model.id,
              answers: {},
              stopReason: "error",
              errorMessage: error instanceof Error ? error.message : "error",
              timestamp: Date.now(),
            };
          }
        },
        image: async () => ({}),
        requestId: () => undefined,
      };
      registerJudgeConfig({ ...PUBLIC_JUDGE_DEFAULTS, name: "dispatch-test", transport });

      const res = await judge(
        "blocked_test",
        { ok: { type: "bool", instructions: "check", criteria: { true: "yes", false: "no" } } },
        { text: "hello" },
        { mayDispatch: () => false, onUsage: null },
      );
      expect(res).toBeNull();
      expect(networkCalls).toBe(0);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("reports both metered primary and fallback calls at their own rates and request ids", async () => {
    const usageEvents: JudgeUsage[] = [];
    const logged: string[] = [];
    const origLog = console.log;
    console.log = (...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    };

    const origFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = Object.assign(
      async () => {
        fetchCalls++;
        if (fetchCalls === 1) {
          return new Response(
            JSON.stringify({
              id: "req-primary-invalid",
              model: "primary-model",
              usage: { input_tokens: 500, output_tokens: 0 },
              answers: { ok: { type: "invalid" } },
            }),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            },
          );
        }
        return new Response(
          JSON.stringify({
            id: "gen-fallback-2",
            model: "fallback-model-2026",
            usage: { prompt_tokens: 1_000, completion_tokens: 200 },
          }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        );
      },
      { preconnect: origFetch.preconnect },
    );

    try {
      const transport: JudgeTransport = {
        api: "custom-transport",
        resolveConfig: () => makeResolved("primary-model", "custom-transport"),
        classify: async (model, _ctx, opts): Promise<ClassifierResult> => {
          const runFetch = opts?.fetch ?? globalThis.fetch;
          const r1 = await runFetch("https://classifier.example/v1/decisions", {
            method: "POST",
            body: JSON.stringify({ model: model.id }),
          });
          await r1.json();
          const r2 = await runFetch("https://classifier.example/v1/chat/completions", {
            method: "POST",
            body: JSON.stringify({ model: "fallback-model" }),
          });
          const body = (await r2.json()) as { id?: string };
          return {
            api: model.api,
            provider: "fallback-provider",
            model: "fallback-model",
            responseId: body.id,
            answers: { ok: { type: "bool", probability: 0.9 } },
            stopReason: "stop",
            timestamp: Date.now(),
          };
        },
        image: async () => ({}),
        requestId: (response) => response.headers.get("x-request-id") ?? undefined,
      };
      registerJudgeConfig({
        ...PUBLIC_JUDGE_DEFAULTS,
        name: "multi-attempt-test",
        prices: {
          "primary-model": { input: 0.2, output: 0 },
          "fallback-model": { input: 0.1, output: 0.5 },
        },
        transport,
      });

      const res = await judge(
        "multi_attempt_test",
        { ok: { type: "bool", instructions: "check", criteria: { true: "yes", false: "no" } } },
        { text: "hello" },
        { onUsage: (u) => usageEvents.push(u) },
      );

      expect(fetchCalls).toBe(2);
      expect(res?.model).toBe("fallback-model");
      expect(res?.inputTokens).toBe(1_500);
      expect(usageEvents).toHaveLength(2);

      expect(usageEvents[0]?.model).toBe("primary-model");
      expect(usageEvents[0]?.requestId).toBe("req-primary-invalid");
      expect(usageEvents[0]?.isError).toBe(true);
      expect(usageEvents[0]?.usage.input).toBe(500);
      expect(usageEvents[0]?.usage.output).toBe(0);
      expect(usageEvents[0]?.usage.cost.total).toBeCloseTo(0.0001, 10);

      expect(usageEvents[1]?.model).toBe("fallback-model");
      expect(usageEvents[1]?.requestId).toBe("gen-fallback-2");
      expect(usageEvents[1]?.isError).toBe(false);
      expect(usageEvents[1]?.usage.input).toBe(1_000);
      expect(usageEvents[1]?.usage.output).toBe(200);
      expect(usageEvents[1]?.usage.cost.total).toBeCloseTo(0.0002, 10);

      const line = logged.find((l) => l.startsWith("[judge] "));
      expect(line).toBeDefined();
      const parsed = JSON.parse(line!.slice("[judge] ".length)) as Record<string, unknown>;
      expect(parsed.model).toBe("fallback-model");
      expect(parsed.ok).toBe(true);
      expect(parsed.input_tokens).toBe(1_500);
      expect(parsed.output_tokens).toBe(200);
      expect(parsed.cost_usd as number).toBeCloseTo(0.0003, 10);
      expect(parsed.request_id).toBe("gen-fallback-2");
    } finally {
      console.log = origLog;
      globalThis.fetch = origFetch;
    }
  });

  test("preserves metered primary usage when fallback is blocked or throws", async () => {
    const usageEvents: JudgeUsage[] = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = Object.assign(
      async () =>
        new Response(
          JSON.stringify({
            id: "req-primary-before-block",
            usage: { input_tokens: 600, output_tokens: 0 },
            answers: {},
          }),
          {
            status: 200,
            headers: { "content-type": "application/json", "x-request-id": "hdr-primary-1" },
          },
        ),
      { preconnect: origFetch.preconnect },
    );

    try {
      let allowCount = 1;
      const transport: JudgeTransport = {
        api: "custom-transport",
        resolveConfig: () => makeResolved("primary-model", "custom-transport"),
        classify: async (model, _ctx, opts): Promise<ClassifierResult> => {
          const runFetch = opts?.fetch ?? globalThis.fetch;
          const r1 = await runFetch("https://classifier.example/v1/decisions", { method: "POST" });
          await r1.json();
          try {
            await runFetch("https://classifier.example/v1/chat/completions", { method: "POST" });
          } catch (error) {
            return {
              api: model.api,
              provider: "fallback-provider",
              model: "fallback-model",
              answers: {},
              stopReason: "error",
              errorMessage: error instanceof Error ? error.message : "error",
              timestamp: Date.now(),
            };
          }
          throw new Error("expected blocked fallback");
        },
        image: async () => ({}),
        requestId: (response) => response.headers.get("x-request-id") ?? undefined,
      };
      registerJudgeConfig({
        ...PUBLIC_JUDGE_DEFAULTS,
        name: "blocked-fallback-test",
        prices: {
          "primary-model": { input: 0.2, output: 0 },
          "fallback-model": { input: 0.1, output: 0.5 },
        },
        transport,
      });

      const res = await judge(
        "blocked_fallback_test",
        { ok: { type: "bool", instructions: "check", criteria: { true: "yes", false: "no" } } },
        { text: "hello" },
        {
          mayDispatch: () => allowCount-- > 0,
          onUsage: (u) => usageEvents.push(u),
        },
      );

      expect(res).toBeNull();
      expect(usageEvents).toHaveLength(1);
      expect(usageEvents[0]?.model).toBe("primary-model");
      expect(usageEvents[0]?.requestId).toBe("hdr-primary-1");
      expect(usageEvents[0]?.isError).toBe(true);
      expect(usageEvents[0]?.usage.input).toBe(600);
      expect(usageEvents[0]?.usage.output).toBe(0);
      expect(usageEvents[0]?.usage.cost.total).toBeCloseTo(0.00012, 10);

      usageEvents.length = 0;
      const throwingTransport: JudgeTransport = {
        ...transport,
        classify: async (_model, _ctx, opts) => {
          const runFetch = opts?.fetch ?? globalThis.fetch;
          const r1 = await runFetch("https://classifier.example/v1/decisions", { method: "POST" });
          await r1.json();
          throw new Error("fallback crashed");
        },
      };
      registerJudgeConfig({
        ...PUBLIC_JUDGE_DEFAULTS,
        name: "throwing-fallback-test",
        prices: { "primary-model": { input: 0.2, output: 0 } },
        transport: throwingTransport,
      });

      const res2 = await judge(
        "throwing_fallback_test",
        { ok: { type: "bool", instructions: "check", criteria: { true: "yes", false: "no" } } },
        { text: "hello" },
        { onUsage: (u) => usageEvents.push(u) },
      );

      expect(res2).toBeNull();
      expect(usageEvents).toHaveLength(1);
      expect(usageEvents[0]?.model).toBe("primary-model");
      expect(usageEvents[0]?.requestId).toBe("hdr-primary-1");
      expect(usageEvents[0]?.isError).toBe(true);
      expect(usageEvents[0]?.usage.input).toBe(600);
      expect(usageEvents[0]?.usage.cost.total).toBeCloseTo(0.00012, 10);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("records metered invalid primary usage before pending fallback resolves or aborts without double-reporting", async () => {
    const usageEvents: JudgeUsage[] = [];
    const origFetch = globalThis.fetch;
    let fallbackStartedResolve!: () => void;
    const fallbackStarted = new Promise<void>((resolve) => {
      fallbackStartedResolve = resolve;
    });
    let usageCountAtFallbackDispatch = -1;
    let fetchCalls = 0;

    globalThis.fetch = Object.assign(
      async (_input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
        fetchCalls++;
        if (fetchCalls === 1) {
          return new Response(
            JSON.stringify({
              id: "req-primary-eager",
              model: "primary-model",
              usage: { input_tokens: 750, output_tokens: 0 },
              answers: { ok: { type: "invalid" } },
            }),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            },
          );
        }
        usageCountAtFallbackDispatch = usageEvents.length;
        fallbackStartedResolve();
        return new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          if (signal?.aborted) {
            reject(new DOMException("Aborted", "AbortError"));
            return;
          }
          signal?.addEventListener(
            "abort",
            () => {
              reject(new DOMException("Aborted", "AbortError"));
            },
            { once: true },
          );
        });
      },
      { preconnect: origFetch.preconnect },
    );

    try {
      const transport: JudgeTransport = {
        api: "custom-transport",
        resolveConfig: () => makeResolved("primary-model", "custom-transport"),
        classify: async (model, _ctx, opts): Promise<ClassifierResult> => {
          const runFetch = opts?.fetch ?? globalThis.fetch;
          const r1 = await runFetch("https://classifier.example/v1/decisions", {
            method: "POST",
            body: JSON.stringify({ model: model.id }),
            signal: opts?.signal,
          });
          await r1.json();
          try {
            await runFetch("https://classifier.example/v1/chat/completions", {
              method: "POST",
              body: JSON.stringify({ model: "fallback-model" }),
              signal: opts?.signal,
            });
          } catch {
            return {
              api: model.api,
              provider: "fallback-provider",
              model: "fallback-model",
              answers: {},
              stopReason: opts?.signal?.aborted ? "aborted" : "error",
              errorMessage: "Request aborted",
              timestamp: Date.now(),
            };
          }
          throw new Error("expected aborted fallback");
        },
        image: async () => ({}),
        requestId: (response) => response.headers.get("x-request-id") ?? undefined,
      };
      registerJudgeConfig({
        ...PUBLIC_JUDGE_DEFAULTS,
        name: "eager-primary-usage-test",
        prices: {
          "primary-model": { input: 0.2, output: 0 },
          "fallback-model": { input: 0.1, output: 0.5 },
        },
        transport,
      });

      const controller = new AbortController();
      const pendingJudge = judge(
        "eager_usage_test",
        { ok: { type: "bool", instructions: "check", criteria: { true: "yes", false: "no" } } },
        { text: "hello" },
        { signal: controller.signal, onUsage: (u) => usageEvents.push(u) },
      );

      await fallbackStarted;
      expect(usageCountAtFallbackDispatch).toBe(1);
      expect(usageEvents).toHaveLength(1);
      expect(usageEvents[0]?.model).toBe("primary-model");
      expect(usageEvents[0]?.requestId).toBe("req-primary-eager");
      expect(usageEvents[0]?.isError).toBe(true);
      expect(usageEvents[0]?.usage.input).toBe(750);
      expect(usageEvents[0]?.usage.cost.total).toBeCloseTo(0.00015, 10);

      controller.abort();
      const res = await pendingJudge;
      expect(res).toBeNull();
      expect(usageEvents).toHaveLength(1);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe("usageFromBody", () => {
  test("parses input_tokens/output_tokens and prompt_tokens/completion_tokens", () => {
    expect(usageFromBody({ usage: { input_tokens: 120, output_tokens: 15 } })).toEqual({ input: 120, output: 15 });
    expect(usageFromBody({ result: { usage: { input_tokens: 50, output_tokens: 0 } } })).toEqual({ input: 50, output: 0 });
    expect(usageFromBody({ result: { result: { usage: { input_tokens: 77 } } } })).toEqual({ input: 77, output: 0 });
    expect(usageFromBody({ usage: { prompt_tokens: 340, completion_tokens: 28 } })).toEqual({ input: 340, output: 28 });
    expect(usageFromBody({ usage: { prompt_tokens: 0, completion_tokens: 0 } })).toEqual({ input: 0, output: 0 });
    expect(usageFromBody({ usage: { total_tokens: 100 } })).toBeUndefined();
    expect(usageFromBody(null)).toBeUndefined();
    expect(usageFromBody({})).toBeUndefined();
  });
});
