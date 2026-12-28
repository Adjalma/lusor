import { describe, expect, test } from "bun:test";
import type { CaptureOptions } from "../src/extensions/mobile-use/arguments.js";
import type { CaptureBundle, CaptureBundleResult } from "../src/extensions/mobile-use/capture.js";
import type { MobileSession } from "../src/extensions/mobile-use/session.js";
import { createSettle } from "../src/extensions/mobile-use/settle.js";

function makeBundle(elements: string): CaptureBundle {
  return {
    originalAt: "2026-01-01T00:00:00.000Z",
    snapshot_id: `snap-${elements}`,
    elements,
    element_count: 1,
    screen_dimensions: "1080x2400",
    screen_width: 1080,
    screen_height: 2400,
    nodes: [],
    has_raw_tree: true,
    interactive: [],
    options: { ui: true },
  };
}

interface PostWaitLog {
  settled: boolean;
  skip?: string;
  waited_ms: number;
  max_ms: number;
}

interface HarnessOptions {
  maxDelayMs: number;
  uiReadMsEstimate?: number;
  beforeElements?: string;
  captures: Array<{ elements: string; durationMs: number }>;
}

async function runPostActionWait(opts: HarnessOptions) {
  let now = 10_000;
  const realDateNow = Date.now;
  Date.now = () => now;

  const waits: number[] = [];
  const logs: PostWaitLog[] = [];
  const returnedBundles: CaptureBundle[] = [];
  let captureIndex = 0;

  try {
    const mobile = {
      config: {
        session_id: "test-session",
        platform: "android",
        adb_post_delay_ms: opts.maxDelayMs,
      },
      console: {
        info(msg: string) {
          const prefix = "[post-wait] ";
          if (msg.startsWith(prefix)) {
            logs.push(JSON.parse(msg.slice(prefix.length)) as PostWaitLog);
          }
        },
      },
      uiReadMsEstimate: opts.uiReadMsEstimate,
      postSettleAction: {
        verb: "tap",
        before: `${opts.beforeElements ?? "old"}\u0000`,
      },
      async sleepWithAbort(ms: number) {
        waits.push(ms);
        now += ms;
        return false;
      },
      async captureUiViaSidecar(): Promise<CaptureBundleResult> {
        const next = opts.captures[captureIndex++];
        if (!next) {
          return { ok: false, error: "unexpected extra capture" };
        }
        now += next.durationMs;
        const bundle = makeBundle(next.elements);
        returnedBundles.push(bundle);
        return { ok: true, bundle };
      },
    } as unknown as MobileSession;

    const settle = createSettle(mobile);
    const captureOpts: CaptureOptions = { ui: true };
    const result = await settle.postActionWait("tap", captureOpts, undefined);
    return {
      result,
      waits,
      captureCount: captureIndex,
      returnedBundles,
      log: logs[0],
    };
  } finally {
    Date.now = realDateNow;
  }
}

describe("adaptive postActionWait", () => {
  test("slow UI read with changed screen reuses single capture in 1 read", async () => {
    const { result, waits, captureCount, returnedBundles, log } = await runPostActionWait({
      maxDelayMs: 1000,
      uiReadMsEstimate: 600,
      beforeElements: "old",
      captures: [{ elements: "new", durationMs: 400 }],
    });

    expect(result.aborted).toBe(false);
    expect(captureCount).toBe(1);
    expect(waits).toEqual([300]);
    expect(result.bundle).toBe(returnedBundles[0]);
    expect(log?.settled).toBe(true);
    expect(log?.skip).toBe("single_read");
  });

  test("fast UI reads preserve the two-capture confirmation path", async () => {
    const { result, waits, captureCount, returnedBundles, log } = await runPostActionWait({
      maxDelayMs: 1000,
      uiReadMsEstimate: 100,
      beforeElements: "old",
      captures: [
        { elements: "new", durationMs: 100 },
        { elements: "new", durationMs: 100 },
      ],
    });

    expect(result.aborted).toBe(false);
    expect(captureCount).toBe(2);
    expect(waits).toEqual([300, 100]);
    expect(result.bundle).toBe(returnedBundles[1]);
    expect(log?.settled).toBe(true);
    expect(log?.skip).toBeUndefined();
  });

  test("slow UI read with unchanged screen after max elapsed reuses single capture", async () => {
    const { result, waits, captureCount, returnedBundles, log } = await runPostActionWait({
      maxDelayMs: 1000,
      uiReadMsEstimate: 800,
      beforeElements: "old",
      captures: [{ elements: "old", durationMs: 800 }],
    });

    expect(result.aborted).toBe(false);
    expect(captureCount).toBe(1);
    expect(waits).toEqual([300]);
    expect(result.bundle).toBe(returnedBundles[0]);
    expect(log?.settled).toBe(false);
    expect(log?.skip).toBe("single_read");
  });

  test("slow UI read with unchanged screen while settle budget remains waits until max and does not return stale bundle", async () => {
    const { result, waits, captureCount, log } = await runPostActionWait({
      maxDelayMs: 1000,
      uiReadMsEstimate: 500,
      beforeElements: "old",
      captures: [{ elements: "old", durationMs: 200 }],
    });

    expect(result.aborted).toBe(false);
    expect(captureCount).toBe(1);
    expect(waits).toEqual([300, 500]);
    expect(result.bundle).toBeUndefined();
    expect(log?.settled).toBe(false);
    expect(log?.skip).toBe("not_settled");
  });

  test("max <= 0 skips immediately as disabled with 0 captures and 0 waits", async () => {
    const { result, waits, captureCount, log } = await runPostActionWait({
      maxDelayMs: 0,
      uiReadMsEstimate: 100,
      beforeElements: "old",
      captures: [{ elements: "new", durationMs: 100 }],
    });

    expect(result.aborted).toBe(false);
    expect(captureCount).toBe(0);
    expect(waits).toEqual([]);
    expect(result.bundle).toBeUndefined();
    expect(log?.settled).toBe(false);
    expect(log?.skip).toBe("disabled");
  });
});
