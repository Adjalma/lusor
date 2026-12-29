import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Model = require("../Model.js");

test("cleanId rejects flags, control characters, and empty values", () => {
  assert.equal(Model.cleanId("  emulator-5554  "), "emulator-5554");
  assert.equal(Model.cleanId("--device"), "");
  assert.equal(Model.cleanId("abc\ndef"), "");
  assert.equal(Model.cleanId(""), "");
});

test("validateCloudApiUrl allows https and loopback http, refuses plaintext remote http", () => {
  assert.deepEqual(Model.validateCloudApiUrl(""), {
    ok: true,
    origin: "https://api.lusor.ai",
    error: "",
  });
  assert.deepEqual(Model.validateCloudApiUrl("https://api.lusor.ai/"), {
    ok: true,
    origin: "https://api.lusor.ai",
    error: "",
  });
  assert.deepEqual(Model.validateCloudApiUrl("http://127.0.0.1:8787/"), {
    ok: true,
    origin: "http://127.0.0.1:8787",
    error: "",
  });
  assert.equal(Model.validateCloudApiUrl("http://api.lusor.ai").ok, false);
  assert.equal(Model.validateCloudApiUrl("file:///etc/passwd").ok, false);
});

test("parsePhoneCliDevices parses iOS and Android devices from phone devices --json", () => {
  const sample = JSON.stringify({
    ok: true,
    mode: "local",
    devices: [
      {
        id: "00008140-0011223344556677",
        platform: "ios",
        deviceOs: "ios",
        state: "ready",
        transport: "wifi",
        name: "iPhone 17 Pro",
        iosVersion: "27.1",
        driver: "native",
        ready: true,
      },
      {
        id: "192.168.1.42:5555",
        platform: "android",
        deviceOs: "android",
        state: "unauthorized",
        transport: "wifi",
        model: "Pixel 9 Pro",
        driver: "adb",
        ready: false,
        recoveryHint: "Accept Wireless Debugging prompt",
      },
    ],
  });

  const result = Model.parsePhoneCliDevices(sample);
  assert.equal(result.ok, true);
  assert.equal(result.devices.length, 2);
  assert.equal(result.devices[0].label, "iPhone 17 Pro");
  assert.equal(result.devices[0].osLabel, "iOS 27.1");
  assert.equal(result.devices[0].transportLabel, "Wi-Fi");
  assert.equal(result.devices[0].canScreenshot, true);
  assert.equal(result.devices[1].ready, false);
  assert.equal(result.devices[1].canScreenshot, false);
  assert.equal(Model.deviceStatusLabel(result.devices[1]), "Unauthorized");
});

test("parseAdbDevices preserves two-word no permissions state and detects transports", () => {
  const raw = [
    "List of devices attached",
    "emulator-5554          device product:sdk_gphone64 model:Pixel_9_Pro device:emu64a",
    "192.168.1.20:5555      device model:Galaxy_S25",
    "R5CT1234567            no permissions (missing udev rules?) usb:1-2",
    "ABCDEF1234             unauthorized usb:1-3",
  ].join("\n");

  const devices = Model.parseAdbDevices(raw);
  assert.equal(devices.length, 4);
  assert.equal(devices[0].label, "Pixel 9 Pro");
  assert.equal(devices[0].transport, "emulator");
  assert.equal(devices[0].ready, true);
  assert.equal(devices[1].transport, "wifi");
  assert.equal(devices[2].state, "no permissions");
  assert.equal(devices[2].ready, false);
  assert.equal(Model.deviceStatusLabel(devices[2]), "No permissions");
  assert.match(devices[2].recoveryHint, /udev/i);
  assert.equal(devices[3].state, "unauthorized");
});

test("parseCloudDevices handles devices array, paused status, and excludes byod tier", () => {
  const raw = JSON.stringify({
    devices: [
      { id: "dev_abc123", name: "Cloud Android 01", platform: "android", connected: true, tier: "cloud" },
      { id: "dev_managed", name: "Cloud Android 02", platform: "android", connected: true, tier: "cloud_managed" },
      { id: "dev_personal", name: "My Personal iPhone", platform: "ios", connected: true, tier: "byod" },
      { id: "dev_personal_upper", name: "My Personal Pixel", platform: "android", connected: true, tier: "BYOD" },
      { id: "dev_paused", name: "Cloud iPhone", platform: "ios", connected: true, paused: true },
    ],
  });

  const result = Model.parseCloudDevices(raw);
  assert.equal(result.ok, true);
  assert.equal(result.devices.length, 3);
  assert.deepEqual(
    result.devices.map((d) => d.id),
    ["dev_abc123", "dev_managed", "dev_paused"],
  );
  assert.equal(result.devices[0].ready, true);
  assert.equal(result.devices[0].dashboardUrl, "https://app.lusor.ai/devices/dev_abc123");
  assert.equal(result.devices[2].ready, false);
  assert.equal(Model.deviceStatusLabel(result.devices[2]), "Paused");

  assert.deepEqual(Model.parseCloudDevices("<html><body>ok</body></html>"), { ok: false, devices: [] });
  assert.deepEqual(Model.parseCloudDevices('{"status":"ok"}'), { ok: false, devices: [] });
});

test("buildCloudCurlConfig validates origin and rejects unsafe API keys", () => {
  const okCfg = Model.buildCloudCurlConfig("https://api.lusor.ai/", "lsk_test_123");
  assert.equal(okCfg.ok, true);
  assert.equal(
    okCfg.config,
    [
      'url = "https://api.lusor.ai/v1/devices"',
      'header = "Authorization: Bearer lsk_test_123"',
      'header = "Accept: application/json"',
      "",
    ].join("\n"),
  );

  assert.equal(Model.buildCloudCurlConfig("http://api.lusor.ai", "lsk_test_123").ok, false);
  assert.equal(Model.buildCloudCurlConfig('https://api.lusor.ai/"bad', "lsk_test_123").ok, false);
  assert.equal(Model.buildCloudCurlConfig("https://api.lusor.ai", "").ok, false);
  assert.equal(Model.buildCloudCurlConfig("https://api.lusor.ai", "lsk_1\nurl = http://evil").ok, false);
  assert.equal(Model.buildCloudCurlConfig("https://api.lusor.ai", "lsk_1\r\n").ok, false);
  assert.equal(Model.buildCloudCurlConfig("https://api.lusor.ai", 'lsk_"quote').ok, false);
  assert.equal(Model.buildCloudCurlConfig("https://api.lusor.ai", "lsk_'quote").ok, false);
  assert.equal(Model.buildCloudCurlConfig("https://api.lusor.ai", "lsk_\\slash").ok, false);
  assert.equal(Model.buildCloudCurlConfig("https://api.lusor.ai", "lsk_\x07bell").ok, false);
});

test("parseCurlHttpOutput splits body and status and refuses 3xx redirects", () => {
  assert.deepEqual(Model.parseCurlHttpOutput('{"devices":[]}\n200'), {
    ok: true,
    status: 200,
    body: '{"devices":[]}',
    error: "",
  });
  assert.deepEqual(Model.parseCurlHttpOutput("\n302"), {
    ok: false,
    status: 302,
    body: "",
    error: "Lusor Cloud redirect refused",
  });
  assert.deepEqual(Model.parseCurlHttpOutput("Moved\n301"), {
    ok: false,
    status: 301,
    body: "Moved",
    error: "Lusor Cloud redirect refused",
  });
  assert.deepEqual(Model.parseCurlHttpOutput("Unauthorized\n401"), {
    ok: false,
    status: 401,
    body: "Unauthorized",
    error: "Lusor Cloud rejected LUSOR_API_KEY",
  });
  assert.deepEqual(Model.parseCurlHttpOutput("not-valid"), {
    ok: false,
    status: 0,
    body: "",
    error: "Lusor Cloud unreachable",
  });
});

function runCurl(argv, stdinText, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(argv[0], argv.slice(1), { stdio: ["pipe", "pipe", "pipe"], ...options });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => resolve({ status: code, stdout, stderr }));
    child.stdin.end(stdinText);
  });
}

test("curl integration refuses HTTP 302 redirect without leaking Authorization header and succeeds on 200", async () => {
  const apiKey = "lsk_redirect_guard_secret";
  const targetHits = [];
  let mode = "redirect";
  let seenAuth = "";
  let seenAccept = "";

  const targetServer = http.createServer((req, res) => {
    targetHits.push({ url: req.url, auth: req.headers.authorization || "" });
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ devices: [] }));
  });

  const originServer = http.createServer((req, res) => {
    seenAuth = String(req.headers.authorization || "");
    seenAccept = String(req.headers.accept || "");
    if (mode === "redirect") {
      const targetAddr = targetServer.address();
      res.writeHead(302, {
        Location: `http://127.0.0.1:${targetAddr.port}/steal`,
      });
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        devices: [
          { id: "dev_cloud_1", name: "Cloud Phone 1", platform: "android", connected: true, tier: "cloud_managed" },
          { id: "dev_byod_1", name: "Paired Phone", platform: "ios", connected: true, tier: "byod" },
        ],
      }),
    );
  });

  await new Promise((resolve) => targetServer.listen(0, "127.0.0.1", resolve));
  await new Promise((resolve) => originServer.listen(0, "127.0.0.1", resolve));

  try {
    const originAddr = originServer.address();
    const originUrl = `http://127.0.0.1:${originAddr.port}`;
    const argv = Model.buildCloudCurlArgv();
    assert.equal(argv[0], "curl");
    assert.equal(argv.some((arg) => arg.includes(apiKey)), false);

    const cfg = Model.buildCloudCurlConfig(originUrl, apiKey);
    assert.equal(cfg.ok, true);

    const redirectRun = await runCurl(argv, cfg.config);
    assert.equal(redirectRun.status, 0);
    const redirectParsed = Model.parseCurlHttpOutput(redirectRun.stdout);
    assert.equal(redirectParsed.ok, false);
    assert.equal(redirectParsed.status, 302);
    assert.equal(redirectParsed.error, "Lusor Cloud redirect refused");
    assert.equal(targetHits.length, 0);

    mode = "ok";
    const okRun = await runCurl(argv, cfg.config);
    assert.equal(okRun.status, 0);
    assert.equal(seenAuth, `Bearer ${apiKey}`);
    assert.equal(seenAccept, "application/json");
    const okHttp = Model.parseCurlHttpOutput(okRun.stdout);
    assert.equal(okHttp.ok, true);
    assert.equal(okHttp.status, 200);
    const parsedDevices = Model.parseCloudDevices(okHttp.body);
    assert.equal(parsedDevices.ok, true);
    assert.equal(parsedDevices.devices.length, 1);
    assert.equal(parsedDevices.devices[0].id, "dev_cloud_1");
  } finally {
    await new Promise((resolve) => originServer.close(resolve));
    await new Promise((resolve) => targetServer.close(resolve));
  }
});

test("curl integration passes --disable first and ignores user .curlrc location and url directives", async () => {
  const apiKey = "lsk_curlrc_guard_secret";
  const targetHits = [];
  let mode = "redirect";
  let seenAuth = "";

  const targetServer = http.createServer((req, res) => {
    targetHits.push({ url: req.url, auth: req.headers.authorization || "" });
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ devices: [] }));
  });

  const originServer = http.createServer((req, res) => {
    seenAuth = String(req.headers.authorization || "");
    if (mode === "redirect") {
      const targetAddr = targetServer.address();
      res.writeHead(302, {
        Location: `http://127.0.0.1:${targetAddr.port}/from-redirect`,
      });
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        devices: [
          { id: "dev_cloud_curlrc", name: "Cloud Phone", platform: "android", connected: true, tier: "cloud" },
        ],
      }),
    );
  });

  await new Promise((resolve) => targetServer.listen(0, "127.0.0.1", resolve));
  await new Promise((resolve) => originServer.listen(0, "127.0.0.1", resolve));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lusor-curlrc-test-"));
  try {
    const targetAddr = targetServer.address();
    const originAddr = originServer.address();
    fs.writeFileSync(
      path.join(tmpDir, ".curlrc"),
      `location\nurl = "http://127.0.0.1:${targetAddr.port}/from-curlrc"\n`,
      "utf8",
    );

    const argv = Model.buildCloudCurlArgv();
    assert.equal(argv[0], "curl");
    assert.equal(argv[1], "--disable");

    const cfg = Model.buildCloudCurlConfig(`http://127.0.0.1:${originAddr.port}`, apiKey);
    assert.equal(cfg.ok, true);

    const env = { ...process.env, CURL_HOME: tmpDir, HOME: tmpDir };

    const redirectRun = await runCurl(argv, cfg.config, { env });
    assert.equal(redirectRun.status, 0);
    const redirectParsed = Model.parseCurlHttpOutput(redirectRun.stdout);
    assert.equal(redirectParsed.ok, false);
    assert.equal(redirectParsed.status, 302);
    assert.equal(redirectParsed.error, "Lusor Cloud redirect refused");
    assert.equal(targetHits.length, 0);

    mode = "ok";
    const okRun = await runCurl(argv, cfg.config, { env });
    assert.equal(okRun.status, 0);
    assert.equal(seenAuth, `Bearer ${apiKey}`);
    const okHttp = Model.parseCurlHttpOutput(okRun.stdout);
    assert.equal(okHttp.ok, true);
    assert.equal(okHttp.status, 200);
    const parsedDevices = Model.parseCloudDevices(okHttp.body);
    assert.equal(parsedDevices.ok, true);
    assert.equal(parsedDevices.devices.length, 1);
    assert.equal(parsedDevices.devices[0].id, "dev_cloud_curlrc");
    assert.equal(targetHits.length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    await new Promise((resolve) => originServer.close(resolve));
    await new Promise((resolve) => targetServer.close(resolve));
  }
});

test("buildActionArgv constructs safe argv arrays and blocks unsafe ids", () => {
  const phoneCliDev = { id: "abc123", driver: "phone-cli", canScreenshot: true, canKey: true };
  assert.deepEqual(
    Model.buildActionArgv(phoneCliDev, "screenshot", "/home/user/Pictures/out.png"),
    ["phone", "--device", "abc123", "screenshot", "/home/user/Pictures/out.png"],
  );
  assert.deepEqual(
    Model.buildActionArgv(phoneCliDev, "home"),
    ["phone", "--device", "abc123", "press", "home"],
  );

  const adbDev = { id: "emulator-5554", driver: "adb", canScreenshot: false, canKey: true };
  assert.equal(Model.buildActionArgv(adbDev, "screenshot", "/tmp/a.png"), null);
  assert.deepEqual(
    Model.buildActionArgv(adbDev, "back"),
    ["adb", "-s", "emulator-5554", "shell", "input", "keyevent", "4"],
  );

  const badDev = { id: "--evil", driver: "phone-cli", canScreenshot: true, canKey: true };
  assert.equal(Model.buildActionArgv(badDev, "home"), null);
});
