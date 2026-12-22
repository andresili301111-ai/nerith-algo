#!/usr/bin/env node
import { spawnSync } from "node:child_process";

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const checks = [
  {
    name: "TypeScript + production build",
    command: npm,
    args: ["run", "build"],
    hint: "Check TypeScript errors and Vite production-build output.",
  },
  {
    name: "Trading logic regression tests",
    command: process.execPath,
    args: ["scripts/test-trading.mjs"],
    hint: "Check trading indicators, risk limits, paper-order reservations, strategy signals, and backtest validation.",
  },
  {
    name: "Compressed bundle budget",
    command: npm,
    args: ["run", "check:bundle"],
    hint: "The production assets must stay within the configured gzip budget.",
  },
  {
    name: "Browser + application regression tests",
    command: npm,
    args: ["run", "test:e2e"],
    hint: "Playwright checks the current end-to-end flows in Chromium.",
  },
  {
    name: "Dependency vulnerability audit",
    command: npm,
    args: ["audit", "--audit-level=high"],
    hint: "Requires network access to the npm advisory registry.",
  },
];

const results = [];
const startedAt = Date.now();
const CHECK_TIMEOUT_MS = 8 * 60 * 1000;

console.log("\nNERITH ALGO — DOCTOR");
console.log("Running automated checks. This does not modify project files.\n");

for (const check of checks) {
  console.log("\n" + "=".repeat(72));
  console.log("CHECK: " + check.name);
  console.log("=".repeat(72));

  const result = spawnSync(check.command, check.args, {
    stdio: "inherit",
    shell: process.platform === "win32",
    env: { ...process.env, CI: process.env.CI ?? "" },
    timeout: CHECK_TIMEOUT_MS,
    killSignal: "SIGTERM",
  });

  const timedOut = result.error?.code === "ETIMEDOUT";
  const passed = result.status === 0 && !timedOut;
  results.push({ ...check, passed, status: result.status, signal: result.signal });

  if (passed) {
    console.log("\nPASS: " + check.name);
  } else {
    console.error("\nFAIL: " + check.name);
    console.error(check.hint);
    if (timedOut) console.error("Timed out after " + (CHECK_TIMEOUT_MS / 60000) + " minutes; child process was terminated so Doctor can finish with a clear failure.");
    else if (result.error) console.error(result.error.message);
  }
}

const durationSeconds = ((Date.now() - startedAt) / 1000).toFixed(1);
const failed = results.filter((result) => !result.passed);

console.log("\n" + "=".repeat(72));
console.log("DOCTOR REPORT");
console.log("=".repeat(72));
for (const result of results) {
  console.log((result.passed ? "PASS " : "FAIL ") + result.name);
}
console.log("\n" + (results.length - failed.length) + "/" + results.length + " checks passed · " + durationSeconds + "s");

if (failed.length) {
  console.error("\nDoctor found " + failed.length + " failing check(s). Review the first error in each failed section.");
  process.exitCode = 1;
} else {
  console.log("\nAll configured checks passed. This is strong automated coverage, not a proof that every logical bug is absent.");
}
