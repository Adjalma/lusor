#!/usr/bin/env node
/**
 * Zero-hardware smoke verification for the multi-form-factor CLI family and App Map schema.
 *
 * Checks:
 * 1. `npx -y device-cli@0.1.0 --version`
 * 2. `npx -y tvos-cli@0.1.0 --version`
 * 3. `npx -y watchos-cli@0.1.0 --version`
 * 4. `npx -y wear-cli@0.1.0 --version`
 * 5. `npx -y blood-phone@0.2.0 --version`
 * 6. `npx -y phone-cli@0.6.0 map validate --strict sample-app-map.json`
 * 7. `npx -y phone-cli@0.6.0 map show sample-app-map.json --format mermaid`
 */

import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DEFAULT_TIMEOUT_MS = 60_000;
const STARTER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SAMPLE_MAP_PATH = path.join(STARTER_DIR, "sample-app-map.json");

export const VERSION_CHECKS = [
  { label: "device-cli@0.1.0", argv: ["npx", "-y", "device-cli@0.1.0", "--version"], expected: "device-cli 0.1.0" },
  { label: "tvos-cli@0.1.0", argv: ["npx", "-y", "tvos-cli@0.1.0", "--version"], expected: "tvos-cli 0.1.0" },
  { label: "watchos-cli@0.1.0", argv: ["npx", "-y", "watchos-cli@0.1.0", "--version"], expected: "watchos-cli 0.1.0" },
  { label: "wear-cli@0.1.0", argv: ["npx", "-y", "wear-cli@0.1.0", "--version"], expected: "wear-cli 0.1.0" },
  { label: "blood-phone@0.2.0", argv: ["npx", "-y", "blood-phone@0.2.0", "--version"], expected: "blood-phone 0.2.0" },
];

/**
 * Runs a child command with a bounded timeout and captures stdout and stderr.
 * @param {string[]} argv
 * @param {{ timeoutMs?: number }} [options]
 * @returns {Promise<{ code: number | null, stdout: string, stderr: string }>}
 */
export function runCommand(argv, options = {}) {
  const [command, ...args] = argv;
  const timeoutMs = options.timeoutMs ?? Number(process.env.DEVICE_CLI_TIMEOUT_MS || DEFAULT_TIMEOUT_MS);

  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(new Error(`Command timed out after ${timeoutMs}ms: ${argv.join(" ")}`));
    }, timeoutMs);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

/**
 * Verifies every multi-form-factor npm CLI and validates the sample App Map.
 * @param {string} [mapPath]
 */
export async function verifyMultiDevice(mapPath = SAMPLE_MAP_PATH) {
  const totalSteps = VERSION_CHECKS.length + 2;
  const versions = {};

  for (let i = 0; i < VERSION_CHECKS.length; i += 1) {
    const check = VERSION_CHECKS[i];
    const res = await runCommand(check.argv);
    const line = res.stdout.trim();
    if (res.code !== 0 || !line.includes(check.expected)) {
      throw new Error(
        `${check.label} failed (exit ${res.code}): expected "${check.expected}", got stdout="${line}" stderr="${res.stderr.trim()}"`,
      );
    }
    versions[check.label] = line;
    console.log(`PASS ${i + 1}/${totalSteps} ${check.label} (${line})`);
  }

  const validateArgv = ["npx", "-y", "phone-cli@0.6.0", "map", "validate", "--strict", mapPath];
  const validateRes = await runCommand(validateArgv);
  const validateOut = validateRes.stdout.trim();
  if (validateRes.code !== 0 || !validateOut.includes("ok: valid app map")) {
    throw new Error(
      `phone-cli map validate --strict failed (exit ${validateRes.code}): ${validateRes.stderr || validateOut}`,
    );
  }
  console.log(`PASS ${VERSION_CHECKS.length + 1}/${totalSteps} phone-cli@0.6.0 map validate --strict (${validateOut})`);

  const mermaidArgv = ["npx", "-y", "phone-cli@0.6.0", "map", "show", mapPath, "--format", "mermaid"];
  const mermaidRes = await runCommand(mermaidArgv);
  const mermaidOut = mermaidRes.stdout.trim();
  if (mermaidRes.code !== 0 || !mermaidOut.includes("flowchart LR") || !mermaidOut.includes("Now Playing")) {
    throw new Error(
      `phone-cli map show --format mermaid failed (exit ${mermaidRes.code}): ${mermaidRes.stderr || mermaidOut}`,
    );
  }
  const mermaidLines = mermaidOut.split(/\r?\n/).length;
  console.log(`PASS ${totalSteps}/${totalSteps} phone-cli@0.6.0 map show --format mermaid (${mermaidLines} lines)`);

  console.log(`All ${totalSteps} multi-form-factor checks passed.`);
  return {
    versions,
    validateOut,
    mermaidLines,
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  verifyMultiDevice().catch((err) => {
    console.error(`FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
