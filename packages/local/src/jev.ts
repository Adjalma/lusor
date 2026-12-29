
import { randomUUID } from "node:crypto";
import { judgeUsageCost, type JudgeUsageSink } from "./judge.js";
import { sendMetered, type MeteredReply } from "./metered.js";
import { judgeSettings } from "./judge-config.js";
import { isJevText, JevError, type JevAnswer, type JevImage, type JevQuestion, type JevText } from "./checker.js";

interface JevConfig { url: string; key: string; model: string; price: number; header: [string, string] | null }

export type JevInput = JevImage[] | Record<string, JevImage> | JevText;

export interface JevAskOptions {
  signal?: AbortSignal;
  onUsage: JudgeUsageSink | null;
  logFields?: Record<string, unknown>;
  fetch?: typeof globalThis.fetch;
  mayDispatch?: () => boolean;
  partial?: boolean;
  acceptAnswers?: (answers: Record<string, JevAnswer>) => boolean;
}

export type JevFallbackFn = (
  purpose: string,
  images: JevInput,
  questions: Record<string, JevQuestion>,
  opts: JevAskOptions,
  primaryError: Error,
) => Promise<Record<string, JevAnswer>>;

export type JevFallback = JevFallbackFn & {
  readonly isConfigured?: () => boolean;
};

export interface JevPayload {
  model: string;
  state: unknown;
  assets?: Record<string, { type: "image"; format: string; data_base64: string }>;
  questions: Record<string, JevQuestion>;
}

const DEFAULT_MODEL = "jev-latest";
const ATTEMPT_MS = 15_000;

let registeredFallback: JevFallback | null = null;

export function registerJevFallback(fn: JevFallback | null): void {
  registeredFallback = fn;
}

export function registeredJevFallback(): JevFallback | null {
  return registeredFallback;
}

function activeFallback(): JevFallback | null {
  if (!registeredFallback) return null;
  if (registeredFallback.isConfigured && !registeredFallback.isConfigured()) return null;
  return registeredFallback;
}

export function buildJevPayload(model: string, images: JevInput, questions: Record<string, JevQuestion>): JevPayload {
  if (isJevText(images)) return { model, state: images.state, questions };
  const named: Record<string, JevImage> = Array.isArray(images)
    ? Object.fromEntries(images.map((im, i) => [String(i), im]))
    : images;
  const stamp = randomUUID();
  const refs = Object.fromEntries(Object.keys(named).map((k) => [k, `img-${k}-${stamp}`]));
  const state = Array.isArray(images) ? (images.length > 1 ? Object.values(refs) : refs["0"]) : refs;
  const assets = Object.fromEntries(
    Object.entries(named).map(([k, im]) => [refs[k]!, { type: "image" as const, format: im.mimeType.replace(/^image\//u, ""), data_base64: im.data }]),
  );
  return { model, state, assets, questions };
}

export function summarizeJevAnswers(answers: Record<string, JevAnswer>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(answers).map(([k, a]) => [
      k,
      a?.noul ?? (a?.choice !== undefined && typeof a.confidence === "number" ? `${a.choice}@${a.confidence}` : a?.choice) ?? a?.confidence ?? null,
    ]),
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isUsableJevAnswer(question: JevQuestion, raw: unknown): raw is JevAnswer {
  if (!isPlainObject(raw)) return false;
  switch (question.type) {
    case "noul":
      return typeof raw.noul === "number" && Number.isFinite(raw.noul);
    case "choice": {
      if (typeof raw.choice !== "string" || !Object.hasOwn(question.criteria, raw.choice)) return false;
      if (typeof raw.confidence === "number" && Number.isFinite(raw.confidence)) return true;
      if (!isPlainObject(raw.probabilities)) return false;
      const chosenProb = Object.hasOwn(raw.probabilities, raw.choice) ? raw.probabilities[raw.choice] : undefined;
      if (typeof chosenProb !== "number" || !Number.isFinite(chosenProb)) return false;
      if (Object.hasOwn(question.criteria, "none")) {
        const noneProb = Object.hasOwn(raw.probabilities, "none") ? raw.probabilities.none : undefined;
        if (typeof noneProb !== "number" || !Number.isFinite(noneProb)) return false;
      }
      return true;
    }
    case "box":
      return true;
    default: {
      const _exhaustive: never = question;
      return _exhaustive;
    }
  }
}

function jevConfig(): JevConfig | null {
  const base = process.env.LUSOR_JEV_BASE_URL?.trim();
  const key = process.env.LUSOR_JEV_API_KEY?.trim();
  if (!base || !key) return null;
  const listed = judgeSettings().prices[DEFAULT_MODEL]?.input ?? 0;
  const p = Number(process.env.LUSOR_JEV_PRICE_INPUT?.trim() || listed);
  const h = /^[ \t]*([A-Za-z0-9-]+):[ \t]*([\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?)[ \t]*$/.exec(process.env.LUSOR_JEV_HEADER ?? "");
  return { url: `${base.replace(/\/+$/u, "")}/systemone`, key, model: process.env.LUSOR_JEV_MODEL?.trim() || DEFAULT_MODEL,
    price: Number.isFinite(p) && p >= 0 ? p : listed, header: h ? [h[1]!, h[2]!] : null };
}

export function jevConfigProblem(): string | null {
  return jevConfig() || activeFallback() ? null : "LUSOR_JEV_BASE_URL and LUSOR_JEV_API_KEY must be set on the agent service";
}

async function runFallback(
  fallback: JevFallback,
  purpose: string,
  images: JevInput,
  questions: Record<string, JevQuestion>,
  opts: JevAskOptions,
  primaryError: Error,
): Promise<Record<string, JevAnswer>> {
  if (opts.signal?.aborted) throw new JevError("stopped");
  if (opts.mayDispatch && !opts.mayDispatch()) throw new JevError(`the screen checker request was not sent (${purpose})`);
  try {
    return await fallback(purpose, images, questions, opts, primaryError);
  } catch (e) {
    if (e instanceof JevError) throw e;
    throw new JevError(e instanceof Error ? e.message : String(e));
  }
}

export async function jevAsk(
  purpose: string,
  images: JevInput,
  questions: Record<string, JevQuestion>,
  opts: JevAskOptions,
): Promise<Record<string, JevAnswer>> {
  const c = jevConfig();
  if (!c) {
    const fallback = activeFallback();
    if (!fallback) throw new JevError(`the screen checker is not configured (${jevConfigProblem()})`);
    return runFallback(fallback, purpose, images, questions, opts, new JevError("direct screen checker is not configured"));
  }
  const body = JSON.stringify(buildJevPayload(c.model, images, questions));
  const headers: Record<string, string> = { Authorization: `Bearer ${c.key}`, "Content-Type": "application/json", ...(c.header ? { [c.header[0]]: c.header[1] } : {}) };
  const send = opts.fetch ?? globalThis.fetch;
  const started = Date.now();
  const log = (fields: Record<string, unknown>) => console.log(`[jev] ${JSON.stringify({ jev: purpose, model: c.model, ...opts.logFields, ...fields })}`);
  let billed: Record<string, unknown> = {};
  const meter = (reply: unknown) => {
    const usage = (reply as { usage?: { input_tokens?: unknown } } | null)?.usage;
    const input = typeof usage?.input_tokens === "number" && usage.input_tokens > 0 ? usage.input_tokens : 0;
    if (!input) return;
    const cost = judgeUsageCost(c.model, { input, output: 0 }, { input: c.price, output: 0 });
    billed = { input_tokens: input, cost_usd: cost.total };
    try {
      opts.onUsage?.({ requestId: randomUUID(), purpose: `map_jev:${purpose.split(":")[0]}`, model: c.model, latencyMs: Date.now() - started,
        usage: { input, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: input, cost, ...({ provider: "jev", model: c.model } as object) } });
    } catch { billed.usage_sink_error = true; }
  };
  let primaryError: JevError | null = null;
  let res: Record<string, unknown> | null = null;
  for (let attempt = 1; attempt <= 2 && !res; attempt++) {
    if (opts.signal?.aborted) throw new JevError("stopped");
    if (opts.mayDispatch && !opts.mayDispatch()) { log({ ok: false, attempt, error: "dispatch_refused" }); throw new JevError(`the screen checker request was not sent (${purpose})`); }
    let r: MeteredReply;
    try {
      r = await sendMetered(send, c.url, { method: "POST", headers, body }, ATTEMPT_MS, opts.signal, opts.onUsage, meter);
    } catch (e) {
      if (opts.signal?.aborted) throw new JevError("stopped");
      log({ ok: false, attempt, error: e instanceof Error && e.name === "TimeoutError" ? "timeout" : "network" });
      if (attempt === 2) {
        primaryError = new JevError(`the screen checker could not be reached (${purpose})`);
        break;
      }
      continue;
    }
    if (!r.ok) {
      const detail = (r.text ?? "").replace(/\s+/gu, " ").slice(0, 300);
      let requestId: string | null = null;
      r.headers.forEach((v, k) => { if (k.endsWith("request-id")) requestId = v; });
      log({ ok: false, attempt, error: `http_${r.status}`, request_id: requestId, detail, ...billed });
      primaryError = new JevError(`the screen checker answered HTTP ${r.status} (${purpose})`);
      break;
    }
    if (!isPlainObject(r.json)) {
      log({ ok: false, attempt, error: "malformed", ...billed });
      primaryError = new JevError(`the screen checker's answer could not be read (${purpose})`);
      break;
    }
    res = r.json;
  }
  if (!primaryError) {
    const latencyMs = Date.now() - started;
    const rawAnswers = isPlainObject(res?.answers) ? res.answers : {};
    const usable: Record<string, JevAnswer> = {};
    const missing: string[] = [];
    for (const [k, q] of Object.entries(questions)) {
      const candidate = rawAnswers[k];
      if (isUsableJevAnswer(q, candidate)) usable[k] = candidate;
      else missing.push(k);
    }
    const answeredCount = Object.keys(usable).length;
    const accepted = opts.acceptAnswers
      ? opts.acceptAnswers(usable)
      : missing.length === 0 || (opts.partial === true && answeredCount > 0);
    log({ ok: accepted && missing.length === 0, latency_ms: latencyMs, ...billed, answers: summarizeJevAnswers(usable) });
    if (accepted) return usable;
    primaryError = new JevError(
      missing.length > 0
        ? `the screen checker returned no answer for ${missing.join(", ")} (${purpose})`
        : `the screen checker returned no usable answer (${purpose})`,
    );
  }
  const fallback = activeFallback();
  if (!fallback) throw primaryError;
  return runFallback(fallback, purpose, images, questions, opts, primaryError);
}
