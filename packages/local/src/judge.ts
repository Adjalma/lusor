import { resizeImage } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import type {
  ClassifierAnswer,
  ClassifierApi,
  ClassifierContext,
  ClassifierFunction,
  ClassifierModel,
  ClassifierQuestion,
  Usage,
} from "@earendil-works/pi-ai";
import { judgeSettings, type ImageHooks, type JudgeResolvedConfig } from "./judge-config.js";

type JsonObject = ClassifierContext["state"];

export interface JudgeImage {
  mimeType: string;
  data: string;
}

const IMAGE_WIDTH = 720;
const IMAGE_MAX_BASE64_BYTES = 300_000;

type JudgeCheck = "HARM" | "ASK_HUMAN" | "SCREEN_CHECK" | "ROUTER" | "SEND_CHECK" | "SEND_EXTRACT" | "TRANSFER_READBACK";
export type JudgeMode = "off" | "shadow" | "on";

export function judgeMode(check: JudgeCheck): JudgeMode {
  const value = process.env[`LUSOR_JUDGE_${check}`]?.trim().toLowerCase();
  if (value === "off" || value === "shadow" || value === "on") return value;
  if (check === "SEND_CHECK") return "on";
  if (check === "HARM") return "shadow";
  if (check === "ASK_HUMAN" && process.env.LUSOR_JUDGE_SHADOW === "1") return "shadow";
  return "off";
}

export interface JudgeResult {
  answers: Record<string, ClassifierAnswer>;
  model: string;
  latencyMs: number;
  inputTokens: number | null;
}

export interface JudgeUsage {
  requestId: string;
  purpose: string;
  model: string;
  usage: Usage;
  latencyMs?: number;
  isError?: boolean;
}

export type JudgeUsageSink = (record: JudgeUsage) => void;

export interface JudgePrice { input: number; output: number }

export function judgeUsageCost(modelId: string, usage: Pick<Usage, "input" | "output">, price: JudgePrice = judgeSettings().prices[modelId] ?? { input: 0, output: 0 }): Usage["cost"] {
  const input = ((usage.input ?? 0) * price.input) / 1_000_000;
  const output = ((usage.output ?? 0) * price.output) / 1_000_000;
  return { input, output, cacheRead: 0, cacheWrite: 0, total: input + output };
}

const DEFAULT_TIMEOUT_MS = 3_000;

function judgeConfig(): JudgeResolvedConfig | null {
  const resolveConfig = judgeSettings().transport?.resolveConfig;
  if (resolveConfig) return resolveConfig();
  const apiKey = process.env.LUSOR_JUDGE_API_KEY?.trim();
  const baseUrl = process.env.LUSOR_JUDGE_BASE_URL?.trim();
  const id = process.env.LUSOR_JUDGE_MODEL?.trim();
  const api = process.env.LUSOR_JUDGE_API?.trim();
  if (!apiKey || !baseUrl || !id || !api) return null;
  const h = /^[ \t]*([A-Za-z0-9-]+):[ \t]*([\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?)[ \t]*$/.exec(process.env.LUSOR_JUDGE_HEADER ?? "");
  const model = {
    type: "classifier",
    id,
    name: id,
    api,
    provider: process.env.LUSOR_JUDGE_PROVIDER?.trim() || "judge",
    baseUrl,
    input: ["text", "image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 32_000,
  } as ClassifierModel<ClassifierApi>;
  return { apiKey, api, model, header: h ? [h[1]!, h[2]!] : null };
}

export function isJudgeConfigured(): boolean {
  return judgeConfig() !== null;
}

function imageRequest(dataUrl: string, header: [string, string] | null): ImageHooks {
  const ref = randomUUID();
  const format = dataUrl.startsWith("data:image/png;") ? "png" : "jpeg";
  return {
    ...(header ? { headers: { [header[0]]: header[1] } } : {}),
    onPayload: (payload: unknown) => {
      const { state, ...rest } = payload as { state: JsonObject };
      return {
        ...rest,
        state: { image: ref, context: state },
        assets: { [ref]: { type: "image", format, data_base64: dataUrl.slice(dataUrl.indexOf(",") + 1) } },
      };
    },
  };
}

const classifiers = new Map<string, Promise<ClassifierFunction | null>>();
/** pi-ai's classifier for an api id, loaded once; null when pi-ai has none. */
function loadClassifier(api: string): Promise<ClassifierFunction | null> {
  let loaded = classifiers.get(api);
  if (!loaded) {
    loaded = import(`@earendil-works/pi-ai/api/${api}`)
      .then((m: { classify?: unknown }) => (typeof m.classify === "function" ? m.classify as ClassifierFunction : null), () => null);
    classifiers.set(api, loaded);
  }
  return loaded;
}

async function resizeJudgeImage(image: JudgeImage, shortSide = IMAGE_WIDTH, longSide = 1568) {
  const bytes = Buffer.from(image.data, "base64");
  const opts = { maxWidth: longSide, maxHeight: longSide, maxBytes: IMAGE_MAX_BASE64_BYTES };
  let resized = await resizeImage(bytes, image.mimeType, opts);
  if (resized && Math.min(resized.width, resized.height) > shortSide) {
    const landscape = resized.width > resized.height;
    resized = await resizeImage(bytes, image.mimeType, {
      ...opts, maxWidth: landscape ? longSide : shortSide, maxHeight: landscape ? shortSide : longSide,
    });
  }
  return resized && Math.min(resized.width, resized.height) >= 280 ? resized : null;
}

export async function imageDataUrl(image: JudgeImage, gateway: boolean): Promise<string | null> {
  const workerOpts = { maxWidth: IMAGE_WIDTH, maxHeight: 16 * IMAGE_WIDTH, maxBytes: IMAGE_MAX_BASE64_BYTES };
  let resized = gateway ? await resizeJudgeImage(image) : await resizeImage(Buffer.from(image.data, "base64"), image.mimeType, workerOpts);
  const opts = gateway && resized ? { ...workerOpts, maxWidth: resized.width, maxHeight: resized.height } : workerOpts;
  const pngFallback = gateway && resized?.mimeType === "image/png" ? resized : null;
  if (resized && resized.mimeType !== "image/jpeg") {
    resized = await resizeImage(Buffer.from(resized.data, "base64"), resized.mimeType, {
      ...opts,
      maxBytes: Math.min(IMAGE_MAX_BASE64_BYTES, resized.data.length),
    });
  }
  if (resized?.mimeType === "image/jpeg" && (!gateway || Math.min(resized.width, resized.height) >= 280)) return `data:image/jpeg;base64,${resized.data}`;
  return pngFallback ? `data:image/png;base64,${pngFallback.data}` : null;
}

export function timeoutMs(override?: number): number {
  if (override !== undefined) return override;
  const env = Number(process.env.LUSOR_JUDGE_TIMEOUT_MS);
  return Number.isFinite(env) && env > 0 ? env : DEFAULT_TIMEOUT_MS;
}

function errorKind(message: string | undefined, stopReason: string): string {
  if (stopReason === "aborted") return "aborted";
  if (!message) return stopReason;
  if (/timed out/i.test(message)) return "timeout";
  const status = message.match(/\((\d{3})\)/);
  return status ? `http_${status[1]}` : stopReason;
}

/**
 * Log-safe projection of the answers: numbers and choice ids only. A choice
 * that is not one of its question's criteria keys is logged as "invalid"
 * (the service could return arbitrary text).
 */
function answerSummary(
  answers: Record<string, ClassifierAnswer>,
  questions: Record<string, ClassifierQuestion>,
): Record<string, number | string> {
  const out: Record<string, number | string> = {};
  for (const [id, a] of Object.entries(answers)) {
    if (a.type === "bool") out[id] = Number(a.probability.toFixed(3));
    else if (a.type === "score") out[id] = Number(a.score.toFixed(3));
    else {
      const q = questions[id];
      out[id] = q?.type === "choice" && Object.hasOwn(q.criteria, a.choice) ? a.choice : "invalid";
    }
  }
  return out;
}

export type Tokens = { input: number; output: number };

export function usageFromBody(body: unknown): Tokens | undefined {
  const rec = (v: unknown): Record<string, unknown> | undefined =>
    v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  const top = rec(body);
  const result = rec(top?.result);
  const usage = rec(result?.usage) ?? rec(rec(result?.result)?.usage) ?? rec(top?.usage);
  if (!usage) return undefined;
  const rawInput = usage.input_tokens ?? usage.prompt_tokens;
  const rawOutput = usage.output_tokens ?? usage.completion_tokens;
  if (rawInput === undefined && rawOutput === undefined) return undefined;
  const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
  return { input: count(rawInput), output: count(rawOutput) };
}

export function reportUsage(
  purpose: string,
  { id: modelId, provider }: { id: string; provider: string },
  reported: Tokens | undefined,
  requestId: string,
  sink: JudgeUsageSink | null,
  meta: { latencyMs: number; isError: boolean },
): Record<string, unknown> {
  if (!reported) return {};
  const unpriced = !Object.hasOwn(judgeSettings().prices, modelId);
  const usage: Usage = {
    input: reported.input,
    output: reported.output,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: reported.input + reported.output,
    cost: judgeUsageCost(modelId, reported),
    ...({ provider, model: modelId } as object),
  };
  const fields: Record<string, unknown> = {
    input_tokens: usage.input,
    output_tokens: usage.output,
    cost_usd: usage.cost.total,
    request_id: requestId,
    ...(unpriced ? { unpriced: true } : {}),
  };
  try {
    sink?.({ requestId, purpose, model: modelId, usage, ...meta });
  } catch {
    fields.usage_sink_error = true;
  }
  return fields;
}

interface ParsedResponseBody {
  usage?: Tokens;
  model?: string;
  requestId?: string;
}

interface RecordedCall {
  attemptIndex: number;
  requestedModel?: string;
  requestId?: string;
  body: Promise<ParsedResponseBody>;
  reported: boolean;
}

function parseBodyMeta(body: unknown): ParsedResponseBody {
  const usage = usageFromBody(body);
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return { ...(usage ? { usage } : {}) };
  }
  const rawModel = "model" in body ? body.model : undefined;
  const rawId = "id" in body ? body.id : undefined;
  const model = typeof rawModel === "string" && rawModel.trim() ? rawModel.trim() : undefined;
  const requestId = typeof rawId === "string" && rawId.trim() ? rawId.trim() : undefined;
  return {
    ...(usage ? { usage } : {}),
    ...(model ? { model } : {}),
    ...(requestId ? { requestId } : {}),
  };
}

function parseRequestModel(init?: RequestInit): string | undefined {
  if (typeof init?.body !== "string") return undefined;
  try {
    const parsed: unknown = JSON.parse(init.body);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) && "model" in parsed) {
      const m = parsed.model;
      if (typeof m === "string" && m.trim()) return m.trim();
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function matchesModelId(reported: string, canonical: string): boolean {
  return reported === canonical || reported.startsWith(`${canonical}-`) || reported.startsWith(`${canonical}:`);
}

function resolveCallModel(
  call: RecordedCall,
  parsed: ParsedResponseBody,
  isLastAttempt: boolean,
  primaryModelId: string,
  answeredModel: string,
  prices: Readonly<Record<string, JudgePrice>>,
): string {
  if (parsed.model && Object.hasOwn(prices, parsed.model)) return parsed.model;
  if (call.requestedModel && Object.hasOwn(prices, call.requestedModel)) return call.requestedModel;
  const fallbackId = isLastAttempt ? answeredModel : primaryModelId;
  if ((!parsed.model || matchesModelId(parsed.model, fallbackId)) && Object.hasOwn(prices, fallbackId)) {
    return fallbackId;
  }
  return parsed.model ?? call.requestedModel ?? fallbackId;
}

export async function judge(
  purpose: string,
  questions: Record<string, ClassifierQuestion>,
  state: JsonObject,
  opts: {
    signal?: AbortSignal;
    timeoutMs?: number;
    logFields?: Record<string, unknown>;
    image?: JudgeImage;
    mayDispatch?: () => boolean;
    onUsage: JudgeUsageSink | null;
  },
): Promise<JudgeResult | null> {
  const config = judgeConfig();
  const started = Date.now();
  const log = (fields: Record<string, unknown>) =>
    console.log(
      `[judge] ${JSON.stringify({ judge: purpose, model: config?.model.id ?? null, ...(opts.image ? { image: true } : {}), ...opts.logFields, ...fields })}`,
    );
  const { transport } = judgeSettings();
  const own = config && transport?.api === config.api ? transport : null;
  const classify = config ? own?.classify ?? (await loadClassifier(config.api)) : null;
  if (!config || !classify) {
    log({ ok: false, error: "not_configured" });
    return null;
  }
  const { apiKey, model } = config;
  let blocked = false;
  const calls: RecordedCall[] = [];
  let dispatchedCount = 0;
  let finalFlushed = false;
  let meteredCount = 0;
  let totalInput = 0;
  let totalOutput = 0;
  let totalCost = 0;
  let lastRequestId: string | undefined;
  let anyUnpriced = false;
  let anySinkError = false;

  const recordAttemptUsage = (
    modelId: string,
    provider: string,
    reported: Tokens | undefined,
    requestId: string,
    latencyMs: number,
    isError: boolean,
  ) => {
    const fields = reportUsage(purpose, { id: modelId, provider }, reported, requestId, opts.onUsage, {
      latencyMs,
      isError,
    });
    if (!reported) return;
    meteredCount++;
    totalInput += reported.input;
    totalOutput += reported.output;
    if (typeof fields.cost_usd === "number") totalCost += fields.cost_usd;
    lastRequestId = requestId;
    if (fields.unpriced === true) anyUnpriced = true;
    if (fields.usage_sink_error === true) anySinkError = true;
  };

  const summarizeBilling = (): { billed: Record<string, unknown>; inputTokens: number | null } => {
    if (meteredCount === 0) return { billed: {}, inputTokens: null };
    return {
      billed: {
        input_tokens: totalInput,
        output_tokens: totalOutput,
        cost_usd: totalCost,
        request_id: lastRequestId,
        ...(anyUnpriced ? { unpriced: true } : {}),
        ...(anySinkError ? { usage_sink_error: true } : {}),
      },
      inputTokens: totalInput,
    };
  };

  const flushPriorCalls = async (): Promise<void> => {
    const pending = calls.filter((call) => !call.reported);
    if (pending.length === 0) return;
    for (const call of pending) call.reported = true;
    const settled = await Promise.all(
      pending.map(async (call) => ({
        call,
        parsed: await call.body.catch((): ParsedResponseBody => ({})),
      })),
    );
    const prices = judgeSettings().prices;
    const latencyMs = Date.now() - started;
    for (const { call, parsed } of settled) {
      if (!parsed.usage) continue;
      const callModel = resolveCallModel(call, parsed, false, model.id, model.id, prices);
      const callRequestId = call.requestId ?? parsed.requestId ?? randomUUID();
      recordAttemptUsage(callModel, model.provider, parsed.usage, callRequestId, latencyMs, true);
    }
  };

  const flushUsage = async (
    latencyMs: number,
    result: { model?: string; provider?: string; responseId?: string; stopReason: string; usage?: Usage } | null,
  ): Promise<{ billed: Record<string, unknown>; inputTokens: number | null }> => {
    finalFlushed = true;
    const answeredModel = typeof result?.model === "string" && result.model.trim() ? result.model : model.id;
    const answeredProvider = typeof result?.provider === "string" && result.provider.trim() ? result.provider : model.provider;
    const prices = judgeSettings().prices;

    if (calls.length === 0) {
      if (result?.usage) {
        const requestId = typeof result.responseId === "string" && result.responseId ? result.responseId : randomUUID();
        recordAttemptUsage(
          answeredModel,
          answeredProvider,
          { input: result.usage.input, output: result.usage.output },
          requestId,
          latencyMs,
          result.stopReason !== "stop",
        );
      }
    } else {
      const pending = calls.filter((call) => !call.reported);
      for (const call of pending) call.reported = true;
      const settled = await Promise.all(
        pending.map(async (call) => ({
          call,
          parsed: await call.body.catch((): ParsedResponseBody => ({})),
        })),
      );
      for (const { call, parsed } of settled) {
        const isLastAttempt = call.attemptIndex === dispatchedCount - 1;
        const reported =
          parsed.usage ??
          (isLastAttempt && result?.usage ? { input: result.usage.input, output: result.usage.output } : undefined);
        if (!reported) continue;
        const callModel = resolveCallModel(call, parsed, isLastAttempt, model.id, answeredModel, prices);
        const callProvider = isLastAttempt ? answeredProvider : model.provider;
        const callRequestId =
          call.requestId ??
          parsed.requestId ??
          (isLastAttempt && typeof result?.responseId === "string" && result.responseId ? result.responseId : undefined) ??
          randomUUID();
        const callIsError = isLastAttempt ? (result ? result.stopReason !== "stop" : true) : true;
        recordAttemptUsage(callModel, callProvider, reported, callRequestId, latencyMs, callIsError);
      }
    }

    return summarizeBilling();
  };

  let finalResult: { model?: string; provider?: string; responseId?: string; stopReason: string; usage?: Usage } | null = null;
  try {
    let hooks: ImageHooks = {};
    if (opts.image) {
      let image: ImageHooks | null;
      if (own) image = await own.image(model, opts.image);
      else {
        const dataUrl = await imageDataUrl(opts.image, true);
        image = dataUrl ? imageRequest(dataUrl, config.header) : null;
      }
      if (!image) {
        log({ ok: false, latency_ms: Date.now() - started, error: "image_unreadable" });
        return null;
      }
      hooks = image;
    }
    const { mayDispatch } = opts;
    if (mayDispatch) {
      const send = hooks.fetch ?? globalThis.fetch;
      hooks.fetch = ((input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
        if (mayDispatch()) return send(input, init);
        blocked = true;
        return Promise.reject(new Error("dispatch_blocked"));
      }) as typeof globalThis.fetch;
    }
    const dispatch = hooks.fetch ?? globalThis.fetch;
    hooks.fetch = (async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
      if (calls.length > 0) await flushPriorCalls();
      const attemptIndex = dispatchedCount++;
      const requestedModel = parseRequestModel(init);
      const response = await dispatch(input, init);
      calls.push({
        attemptIndex,
        requestedModel,
        requestId: own?.requestId(response),
        body: response.clone().json().then(parseBodyMeta, (): ParsedResponseBody => ({})),
        reported: false,
      });
      return response;
    }) as typeof globalThis.fetch;
    const result = await classify(model, { state, questions }, {
      apiKey,
      signal: opts.signal,
      timeoutMs: timeoutMs(opts.timeoutMs),
      maxRetries: 0,
      ...hooks,
    });
    finalResult = result;
    const latencyMs = Date.now() - started;
    const answeredModel = typeof result.model === "string" && result.model.trim() ? result.model : model.id;
    const { billed, inputTokens } = await flushUsage(latencyMs, result);
    if (result.stopReason !== "stop") {
      log({ model: answeredModel, ok: false, latency_ms: latencyMs, ...billed, error: blocked ? "dispatch_blocked" : errorKind(result.errorMessage, result.stopReason) });
      return null;
    }
    log({ model: answeredModel, ok: true, latency_ms: latencyMs, input_tokens: inputTokens, ...billed, answers: answerSummary(result.answers, questions) });
    return { answers: result.answers, model: answeredModel, latencyMs, inputTokens };
  } catch {
    const latencyMs = Date.now() - started;
    const { billed } = finalFlushed ? summarizeBilling() : await flushUsage(latencyMs, null);
    log({ ok: false, latency_ms: latencyMs, ...billed, error: blocked ? "dispatch_blocked" : "exception" });
    return null;
  } finally {
    if (!finalFlushed && calls.some((call) => !call.reported)) {
      await flushUsage(Date.now() - started, finalResult);
    }
  }
}

/**
 * One extraction field: what to read, typed. The model returns its value, or null with `p_null` when the
 * input does not hold it.
 */
export interface ExtractField {
  type: "text" | "number" | "date" | "time" | "boolean";
  instructions: string;
}
export interface ExtractAnswer {
  value: string | number | boolean | null;
  pNull: number | null;
  confidence: number | null;
  span: [number, number] | null;
}
export interface ExtractResult {
  answers: Record<string, ExtractAnswer>;
  model: string;
  latencyMs: number;
  inputTokens: number | null;
}

interface ExtractOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  logFields?: Record<string, unknown>;
  image?: JudgeImage;
  onUsage: JudgeUsageSink | null;
  onFailure?: (error: string) => void;
}
export type ExtractFn = (purpose: string, fields: Record<string, ExtractField>, state: string, opts: ExtractOptions) => Promise<ExtractResult | null>;

export const extract: ExtractFn = (purpose, fields, state, opts) => {
  const run = judgeSettings().transport?.extract;
  if (run) return run(purpose, fields, state, opts);
  opts.onFailure?.("not_configured");
  console.log(`[judge] ${JSON.stringify({ judge: purpose, model: null, ...(opts.image ? { image: true } : {}), ...opts.logFields, ok: false, error: "not_configured" })}`);
  return Promise.resolve(null);
};
