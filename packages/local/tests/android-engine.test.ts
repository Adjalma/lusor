import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StructuredNode } from "@lusor/format";
import {
  AndroidEngineDriver,
  androidEngineDexPath,
  packageFromEngineNodes,
} from "../src/drivers/android-engine.js";

const dir = mkdtempSync(join(tmpdir(), "lusor-android-engine-"));
const fakeDex = join(dir, "classes.dex");
writeFileSync(fakeDex, "dex\n035\0");

afterAll(() => rmSync(dir, { recursive: true, force: true }));

function makeNode(resource_id: string | null, text: string | null = null): StructuredNode {
  return {
    stable_id: "node_001",
    class_name: "android.widget.TextView",
    resource_id,
    text,
    content_desc: null,
    bounds: { left: 0, top: 0, right: 100, bottom: 40 },
    depth: 1,
    visibility_pct: 100,
    flags: {
      clickable: true,
      long_clickable: false,
      scrollable: false,
      checkable: false,
      enabled: true,
      focusable: true,
      focused: false,
    },
  };
}

const SAMPLE_NODES: StructuredNode[] = [
  makeNode("com.android.settings:id/search", "Search settings"),
  makeNode("com.android.settings:id/title", "Settings"),
  makeNode("com.android.systemui:id/status", null),
];

const FALLBACK_XML = [
  '<hierarchy rotation="0">',
  '<node index="0" text="Fallback" resource-id="com.example.fallback:id/label" class="android.widget.TextView" package="com.example.fallback" content-desc="" checkable="false" checked="false" clickable="true" enabled="true" focusable="true" focused="false" scrollable="false" long-clickable="false" password="false" selected="false" bounds="[0,0][100,50]" />',
  "</hierarchy>",
].join("");

function makeFakeAdb(name: string, body: string): { bin: string; logPath: string } {
  const bin = join(dir, name);
  const logPath = join(dir, `${name}.log`);
  const script = [
    `#!${process.execPath}`,
    'import { appendFileSync } from "node:fs";',
    'import { createInterface } from "node:readline";',
    `const LOG = ${JSON.stringify(logPath)};`,
    `const NODES = ${JSON.stringify(SAMPLE_NODES)};`,
    `const FALLBACK_XML = ${JSON.stringify(FALLBACK_XML)};`,
    "const args = process.argv.slice(2);",
    'const log = (entry) => appendFileSync(LOG, `${JSON.stringify(entry)}\\n`);',
    body,
  ].join("\n");
  writeFileSync(bin, `${script}\n`, { mode: 0o755 });
  return { bin, logPath };
}

function readLog(logPath: string): Array<Record<string, unknown>> {
  return readFileSync(logPath, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("packageFromEngineNodes", () => {
  test("picks the most common non-systemui resource-id package", () => {
    const nodes = [
      makeNode("com.android.settings:id/search"),
      makeNode("com.android.settings:id/title"),
      makeNode("com.android.systemui:id/status"),
      makeNode(null),
    ];
    expect(packageFromEngineNodes(nodes)).toBe("com.android.settings");
    expect(packageFromEngineNodes([makeNode(null)])).toBeUndefined();
  });

  test("falls back to com.android.systemui only when no app package is present", () => {
    expect(
      packageFromEngineNodes([
        makeNode("com.android.systemui:id/clock"),
        makeNode("com.android.systemui:id/battery"),
        makeNode("com.example.app:id/button"),
      ]),
    ).toBe("com.example.app");
    expect(
      packageFromEngineNodes([
        makeNode("android:id/content"),
        makeNode("com.android.systemui:id/clock"),
      ]),
    ).toBe("com.android.systemui");
  });
});

describe("androidEngineDexPath", () => {
  test("resolves an existing configured file and rejects missing paths or directories", () => {
    expect(androidEngineDexPath({ LUSOR_ANDROID_ENGINE_DEX: fakeDex })).toBe(fakeDex);
    expect(androidEngineDexPath({ LUSOR_ANDROID_ENGINE_DEX: "/definitely/missing/classes.dex" })).toBeUndefined();
    expect(androidEngineDexPath({ LUSOR_ANDROID_ENGINE_DEX: dir })).toBeUndefined();
  });
});

describe("AndroidEngineDriver", () => {
  test("uses LocalMain --serve --stdio NDJSON protocol, reuses warm daemon, and sends shutdown on close", async () => {
    const { bin, logPath } = makeFakeAdb(
      "adb-serve-stdio",
      `
      log({ kind: "argv", args });
      if (args[2] === "push") {
        process.exit(0);
      }
      if (args[2] === "shell" && args[3]?.includes("--serve --stdio")) {
        let seq = 0;
        const rl = createInterface({ input: process.stdin });
        rl.on("line", (line) => {
          const req = JSON.parse(line);
          log({ kind: "req", req });
          if (req.op === "ping") {
            process.stdout.write(JSON.stringify({ id: req.id, ok: true, op: "ping", seq, data: { mode: "daemon", transport: "stdio" } }) + "\\n");
            return;
          }
          if (req.op === "capture") {
            seq += 1;
            process.stdout.write(JSON.stringify({
              id: req.id,
              ok: true,
              op: "capture",
              seq,
              data: { seq, took_ms: 4, capture: { screen_dimensions: { width: 1080, height: 2400 }, nodes: NODES } },
            }) + "\\n");
            return;
          }
          if (req.op === "shutdown") {
            process.stdout.write(JSON.stringify({ id: req.id, ok: true, op: "shutdown", seq, data: { stopping: true } }) + "\\n");
            rl.close();
            process.exit(0);
          }
        });
      }
      `,
    );

    const driver = new AndroidEngineDriver("emulator-5554", dir, bin, { dexPath: fakeDex });
    try {
      const first = await driver.capture({ captureType: "get_ui_state" });
      expect(first.answered).toBe(true);
      if (!first.answered) throw new Error("expected answered capture");
      expect(first.reply.snapshot_id).toMatch(/^engine-/);
      expect(first.reply.package_name).toBe("com.android.settings");
      expect(first.reply.screen_dimensions).toBe("1080x2400");
      expect(first.reply.screen_width).toBe(1080);
      expect(first.reply.screen_height).toBe(2400);
      expect(first.reply.element_count).toBeGreaterThan(0);
      expect(first.reply.elements).toContain("Search settings");

      const second = await driver.capture({ captureType: "get_ui_state" });
      expect(second.answered).toBe(true);
      if (!second.answered) throw new Error("expected second answered capture");
      expect(second.reply.snapshot_id).toMatch(/^engine-/);
    } finally {
      await driver.close();
    }

    const entries = readLog(logPath);
    const argvs = entries.filter((e) => e.kind === "argv").map((e) => e.args as string[]);
    expect(argvs).toEqual([
      ["-s", "emulator-5554", "push", fakeDex, "/data/local/tmp/lusor-android-engine.dex"],
      [
        "-s",
        "emulator-5554",
        "shell",
        "CLASSPATH=/data/local/tmp/lusor-android-engine.dex /system/bin/app_process /system/bin com.lusor.agent.LocalMain --serve --stdio",
      ],
    ]);

    const reqs = entries.filter((e) => e.kind === "req").map((e) => e.req);
    expect(reqs).toEqual([
      { id: "1", op: "ping" },
      { id: "2", op: "capture" },
      { id: "3", op: "capture" },
      { id: "4", op: "shutdown" },
    ]);
  });

  test("supports legacy top-level capture replies", async () => {
    const { bin } = makeFakeAdb(
      "adb-legacy-capture",
      `
      if (args[2] === "push") process.exit(0);
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const req = JSON.parse(line);
        if (req.op === "ping") {
          process.stdout.write(JSON.stringify({ ok: true, op: "ping" }) + "\\n");
        } else if (req.op === "capture") {
          process.stdout.write(JSON.stringify({
            ok: true,
            op: "capture",
            capture: { screen_dimensions: { width: 720, height: 1280 }, nodes: NODES },
          }) + "\\n");
        } else if (req.op === "shutdown") {
          process.exit(0);
        }
      });
      `,
    );

    const driver = new AndroidEngineDriver("emulator-5554", dir, bin, { dexPath: fakeDex });
    try {
      const out = await driver.capture({ captureType: "get_ui_state" });
      expect(out.answered).toBe(true);
      if (!out.answered) throw new Error("expected answered capture");
      expect(out.reply.snapshot_id).toMatch(/^engine-/);
      expect(out.reply.screen_dimensions).toBe("720x1280");
    } finally {
      await driver.close();
    }
  });

  test("falls back to AdbDriver capture when DEX is absent or engine returns ok:false", async () => {
    const { bin } = makeFakeAdb(
      "adb-fallback",
      `
      if (args[2] === "push") process.exit(0);
      if (args[2] === "exec-out" && args[3] === "uiautomator") {
        process.stdout.write(FALLBACK_XML);
        process.exit(0);
      }
      if (args[2] === "shell" && args[3] === "wm" && args[4] === "size") {
        process.stdout.write("Physical size: 1080x2400\\n");
        process.exit(0);
      }
      if (args[2] === "shell" && args[3]?.includes("--serve --stdio")) {
        const rl = createInterface({ input: process.stdin });
        rl.on("line", (line) => {
          const req = JSON.parse(line);
          if (req.op === "ping") {
            process.stdout.write(JSON.stringify({ id: req.id, ok: true, op: "ping", data: {} }) + "\\n");
          } else if (req.op === "capture") {
            process.stdout.write(JSON.stringify({ id: req.id, ok: false, op: "capture", error: "null root" }) + "\\n");
          } else if (req.op === "shutdown") {
            process.exit(0);
          }
        });
      }
      `,
    );

    const missingDexDriver = new AndroidEngineDriver("emulator-5554", dir, bin, {
      dexPath: join(dir, "does-not-exist.dex"),
    });
    const fromMissing = await missingDexDriver.capture({ captureType: "get_ui_state" });
    expect(fromMissing.answered).toBe(true);
    if (fromMissing.answered) {
      expect(fromMissing.reply.snapshot_id).toMatch(/^adb-/);
      expect(fromMissing.reply.package_name).toBe("com.example.fallback");
    }

    const errorEngineDriver = new AndroidEngineDriver("emulator-5554", dir, bin, { dexPath: fakeDex });
    try {
      const fromError = await errorEngineDriver.capture({ captureType: "get_ui_state" });
      expect(fromError.answered).toBe(true);
      if (fromError.answered) {
        expect(fromError.reply.snapshot_id).toMatch(/^adb-/);
        expect(fromError.reply.elements).toContain("Fallback");
      }
    } finally {
      await errorEngineDriver.close();
    }
  });

  test("aborts pushDex promptly when AbortSignal fires", async () => {
    const { bin } = makeFakeAdb(
      "adb-slow-push",
      `
      if (args[2] === "push") {
        setTimeout(() => process.exit(0), 10_000);
      }
      `,
    );

    const driver = new AndroidEngineDriver("emulator-5554", dir, bin, {
      dexPath: fakeDex,
      pushTimeoutMs: 10_000,
    });
    const controller = new AbortController();
    const reason = new Error("push-cancelled");
    const started = performance.now();
    setTimeout(() => controller.abort(reason), 40);

    await expect(driver.capture({ captureType: "get_ui_state" }, controller.signal)).rejects.toBe(reason);
    expect(performance.now() - started).toBeLessThan(2_000);
    await driver.close();
  });

  test("aborts in-flight capture promptly, resets engine, and recovers on next capture", async () => {
    const { bin, logPath } = makeFakeAdb(
      "adb-abort-capture",
      `
      if (args[2] === "push") process.exit(0);
      if (args[2] === "shell" && args[3]?.includes("--serve --stdio")) {
        const fs = await import("node:fs");
        const countFile = ${JSON.stringify(join(dir, "abort-capture-count.txt"))};
        const run = fs.existsSync(countFile) ? Number(fs.readFileSync(countFile, "utf8")) + 1 : 1;
        fs.writeFileSync(countFile, String(run));
        log({ kind: "spawn", run });
        const rl = createInterface({ input: process.stdin });
        rl.on("line", (line) => {
          const req = JSON.parse(line);
          if (req.op === "ping") {
            process.stdout.write(JSON.stringify({ id: req.id, ok: true, op: "ping", data: {} }) + "\\n");
            return;
          }
          if (req.op === "capture") {
            if (run === 1) return;
            process.stdout.write(JSON.stringify({
              id: req.id,
              ok: true,
              op: "capture",
              data: { capture: { screen_dimensions: { width: 1080, height: 2400 }, nodes: NODES } },
            }) + "\\n");
            return;
          }
          if (req.op === "shutdown") {
            process.exit(0);
          }
        });
      }
      `,
    );

    const driver = new AndroidEngineDriver("emulator-5554", dir, bin, {
      dexPath: fakeDex,
      requestTimeoutMs: 10_000,
    });
    try {
      const controller = new AbortController();
      const reason = new Error("capture-cancelled");
      const started = performance.now();
      setTimeout(() => controller.abort(reason), 60);

      await expect(driver.capture({ captureType: "get_ui_state" }, controller.signal)).rejects.toBe(reason);
      expect(performance.now() - started).toBeLessThan(2_000);

      const recovered = await driver.capture({ captureType: "get_ui_state" });
      expect(recovered.answered).toBe(true);
      if (recovered.answered) {
        expect(recovered.reply.snapshot_id).toMatch(/^engine-/);
      }
    } finally {
      await driver.close();
    }

    const spawns = readLog(logPath).filter((e) => e.kind === "spawn").map((e) => e.run);
    expect(spawns).toEqual([1, 2]);
  });

  test("recovers after daemon crash or timeout instead of caching a dead process", async () => {
    const { bin, logPath } = makeFakeAdb(
      "adb-recover",
      `
      if (args[2] === "push") process.exit(0);
      if (args[2] === "exec-out" && args[3] === "uiautomator") {
        process.stdout.write(FALLBACK_XML);
        process.exit(0);
      }
      if (args[2] === "shell" && args[3] === "wm" && args[4] === "size") {
        process.stdout.write("Physical size: 1080x2400\\n");
        process.exit(0);
      }
      if (args[2] === "shell" && args[3]?.includes("--serve --stdio")) {
        const fs = await import("node:fs");
        const countFile = ${JSON.stringify(join(dir, "recover-count.txt"))};
        const run = fs.existsSync(countFile) ? Number(fs.readFileSync(countFile, "utf8")) + 1 : 1;
        fs.writeFileSync(countFile, String(run));
        log({ kind: "spawn", run });
        const rl = createInterface({ input: process.stdin });
        rl.on("line", (line) => {
          const req = JSON.parse(line);
          if (req.op === "ping") {
            process.stdout.write(JSON.stringify({ id: req.id, ok: true, op: "ping", data: {} }) + "\\n");
            return;
          }
          if (req.op === "capture") {
            if (run === 1) return;
            if (run === 2) process.exit(1);
            process.stdout.write(JSON.stringify({
              id: req.id,
              ok: true,
              op: "capture",
              data: { capture: { screen_dimensions: { width: 1080, height: 2400 }, nodes: NODES } },
            }) + "\\n");
            return;
          }
          if (req.op === "shutdown") {
            process.exit(0);
          }
        });
      }
      `,
    );

    const driver = new AndroidEngineDriver("emulator-5554", dir, bin, {
      dexPath: fakeDex,
      requestTimeoutMs: 120,
    });
    try {
      const timedOut = await driver.capture({ captureType: "get_ui_state" });
      expect(timedOut.answered).toBe(true);
      if (timedOut.answered) expect(timedOut.reply.snapshot_id).toMatch(/^adb-/);

      const crashed = await driver.capture({ captureType: "get_ui_state" });
      expect(crashed.answered).toBe(true);
      if (crashed.answered) expect(crashed.reply.snapshot_id).toMatch(/^adb-/);

      const recovered = await driver.capture({ captureType: "get_ui_state" });
      expect(recovered.answered).toBe(true);
      if (recovered.answered) expect(recovered.reply.snapshot_id).toMatch(/^engine-/);
    } finally {
      await driver.close();
    }

    const spawns = readLog(logPath).filter((e) => e.kind === "spawn").map((e) => e.run);
    expect(spawns).toEqual([1, 2, 3]);
  });

  test("rejects mismatched reply id, resets desynced engine, and falls back cleanly", async () => {
    const { bin, logPath } = makeFakeAdb(
      "adb-id-mismatch",
      `
      if (args[2] === "push") process.exit(0);
      if (args[2] === "exec-out" && args[3] === "uiautomator") {
        process.stdout.write(FALLBACK_XML);
        process.exit(0);
      }
      if (args[2] === "shell" && args[3] === "wm" && args[4] === "size") {
        process.stdout.write("Physical size: 1080x2400\\n");
        process.exit(0);
      }
      if (args[2] === "shell" && args[3]?.includes("--serve --stdio")) {
        const fs = await import("node:fs");
        const countFile = ${JSON.stringify(join(dir, "id-mismatch-count.txt"))};
        const run = fs.existsSync(countFile) ? Number(fs.readFileSync(countFile, "utf8")) + 1 : 1;
        fs.writeFileSync(countFile, String(run));
        log({ kind: "spawn", run });
        const rl = createInterface({ input: process.stdin });
        rl.on("line", (line) => {
          const req = JSON.parse(line);
          if (req.op === "ping") {
            process.stdout.write(JSON.stringify({ id: req.id, ok: true, op: "ping", data: {} }) + "\\n");
            return;
          }
          if (req.op === "capture") {
            const replyId = run === 1 ? "999" : req.id;
            process.stdout.write(JSON.stringify({
              id: replyId,
              ok: true,
              op: "capture",
              data: { capture: { screen_dimensions: { width: 1080, height: 2400 }, nodes: NODES } },
            }) + "\\n");
            return;
          }
          if (req.op === "shutdown") {
            process.exit(0);
          }
        });
      }
      `,
    );

    const driver = new AndroidEngineDriver("emulator-5554", dir, bin, { dexPath: fakeDex });
    try {
      const first = await driver.capture({ captureType: "get_ui_state" });
      expect(first.answered).toBe(true);
      if (first.answered) expect(first.reply.snapshot_id).toMatch(/^adb-/);

      const second = await driver.capture({ captureType: "get_ui_state" });
      expect(second.answered).toBe(true);
      if (second.answered) expect(second.reply.snapshot_id).toMatch(/^engine-/);
    } finally {
      await driver.close();
    }

    const spawns = readLog(logPath).filter((e) => e.kind === "spawn").map((e) => e.run);
    expect(spawns).toEqual([1, 2]);
  });
});
