#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

const isWindows = process.platform === "win32";
const npm = isWindows ? "npm.cmd" : "npm";
const npx = isWindows ? "npx.cmd" : "npx";
const root = process.cwd();
const strictTools = process.argv.includes("--strict") || process.env.DOCTOR_STRICT_TOOLS === "1";
const jsonMode = process.argv.includes("--json");
const profileArg = process.argv.find((arg) => arg.startsWith("--profile="));
const profileIndex = process.argv.indexOf("--profile");
const profile = profileArg?.split("=")[1] ?? (profileIndex >= 0 ? process.argv[profileIndex + 1] : "frontend");
const validProfiles = new Set(["frontend", "native", "all"]);

if (!validProfiles.has(profile)) {
  console.error("Unknown Doctor profile. Use frontend, native, or all.");
  process.exit(2);
}

function commandExists(command) {
  if (command.includes("/") || command.includes("\\\\") || command.includes(":")) return existsSync(command);
  const probe = isWindows ? "where.exe" : "which";
  const result = spawnSync(probe, [command], { stdio: "ignore", shell: false });
  return result.status === 0;
}

const results = [];
const startedAt = Date.now();

function runCheck({ name, command, args = [], hint, tool = command, optional = false, advisoryExitCodes = [], timeout = 15 * 60 * 1000 }) {
  if (!jsonMode) {
    console.log("\n" + "=".repeat(76));
    console.log("CHECK: " + name);
    console.log("COMMAND: " + command + " " + args.join(" "));
    console.log("=".repeat(76));
  }

  if (!commandExists(tool)) {
    const status = optional && !strictTools ? "skipped" : "failed";
    results.push({ name, status, exitCode: null, durationMs: 0, hint, spawnError: tool + " is not installed." });
    if (!jsonMode) console.log((status === "skipped" ? "SKIP: " : "FAIL: ") + name + " — " + tool + " is not installed.");
    return;
  }

  const checkStarted = Date.now();
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: jsonMode ? ["ignore", "pipe", "pipe"] : "inherit",
    encoding: jsonMode ? "utf8" : undefined,
    maxBuffer: 30 * 1024 * 1024,
    shell: isWindows && /\.(cmd|bat)$/i.test(command),
    timeout,
    env: { ...process.env, CI: process.env.CI ?? "" },
    windowsHide: true,
  });
  const durationMs = Date.now() - checkStarted;
  const exitCode = result.status ?? 1;
  const timedOut = result.error?.code === "ETIMEDOUT";
  const status = exitCode === 0 ? "passed" : advisoryExitCodes.includes(exitCode) ? "warning" : "failed";
  results.push({
    name,
    status,
    exitCode,
    durationMs,
    hint,
    timedOut: timedOut || undefined,
    spawnError: result.error?.message,
    ...(jsonMode ? {
      stdout: (result.stdout ?? "").slice(-50000),
      stderr: (result.stderr ?? "").slice(-50000),
    } : {}),
  });

  if (!jsonMode) {
    const label = status === "passed" ? "PASS" : status === "warning" ? "WARN" : "FAIL";
    console.log("\n" + label + ": " + name + " (" + (durationMs / 1000).toFixed(1) + "s)");
    if (status !== "passed" && hint) console.log(hint);
    if (timedOut) console.error("The check exceeded its timeout.");
    if (result.error) console.error(result.error.message);
  }
}

const frontendChecks = [
  {
    name: "Doctor and diagnostic script syntax",
    command: process.execPath,
    args: ["--check", "scripts/doctor.mjs"],
    hint: "Fix syntax errors in the Doctor orchestrator before running other checks.",
  },
  {
    name: "TypeScript and production build",
    command: npm,
    args: ["run", "build"],
    hint: "Fix TypeScript diagnostics and production bundler errors.",
  },
  {
    name: "Production bundle budget",
    command: npm,
    args: ["run", "check:bundle"],
    hint: "Inspect unexpectedly large assets and split heavy features without removing functionality.",
  },
  {
    name: "Browser end-to-end regression suite",
    command: npm,
    args: ["run", "test:e2e"],
    hint: "Review Playwright traces and failing user journeys.",
    timeout: 20 * 60 * 1000,
  },
  {
    name: "Autonomous orchestration core tests",
    command: process.execPath,
    args: ["--test", "scripts/autonomous-engine/core.test.mjs"],
    hint: "Fix task-schema, path-safety, queue-selection, or dry-run regressions.",
  },
  {
    name: "Fallow pull request regression gate",
    command: npx,
    args: ["--yes", "fallow@3.36.0", "audit", "--base", "origin/main", "--format", "json", "--quiet", "--no-cache", "--fail-on-parse-error"],
    hint: "Fix new or worsened dead-code, duplication, complexity, architecture, and related findings introduced by this change.",
    timeout: 10 * 60 * 1000,
  },
  {
    name: "Fallow codebase intelligence (advisory)",
    command: npx,
    args: ["--yes", "fallow@3.36.0", "--format", "json", "--quiet", "--no-cache", "--fail-on-parse-error"],
    hint: "Review unused code, dependency hygiene, circular imports, duplication, complexity, and architecture findings. Findings are advisory until a reviewed baseline is established.",
    advisoryExitCodes: [1],
    timeout: 10 * 60 * 1000,
  },
  {
    name: "Fallow security candidate analysis (advisory)",
    command: npx,
    args: ["--yes", "fallow@3.36.0", "security", "--format", "json", "--quiet", "--no-cache"],
    hint: "Review deterministic security candidates manually; this is triage support, not proof of exploitability or a replacement for vulnerability scanning.",
    advisoryExitCodes: [1],
    timeout: 10 * 60 * 1000,
  },
  {
    name: "Oxlint JavaScript and TypeScript static analysis (advisory)",
    command: npx,
    args: ["--yes", "oxlint@1.97.0"],
    hint: "Review source-level correctness, React, TypeScript, import, and accessibility diagnostics. Existing findings are advisory until triaged.",
    advisoryExitCodes: [1],
    timeout: 10 * 60 * 1000,
  },
  {
    name: "npm dependency vulnerability audit",
    command: npm,
    args: ["audit", "--audit-level=moderate"],
    hint: "Upgrade or replace vulnerable dependencies; do not suppress advisories without a documented reason.",
    timeout: 10 * 60 * 1000,
  },
];

const nativeChecks = [
  {
    name: "Rust formatting",
    command: "cargo",
    tool: "rustfmt",
    args: ["fmt", "--manifest-path", "src-tauri/Cargo.toml", "--all", "--", "--check"],
    hint: "Run cargo fmt --manifest-path src-tauri/Cargo.toml --all and review the diff.",
    optional: true,
  },
  {
    name: "Rust workspace tests",
    command: "cargo",
    args: ["test", "--locked", "--manifest-path", "src-tauri/Cargo.toml", "--all-targets", "--all-features"],
    hint: "Fix failing native unit and integration tests.",
    optional: true,
    timeout: 20 * 60 * 1000,
  },
  {
    name: "Rust type and dependency check",
    command: "cargo",
    args: ["check", "--locked", "--manifest-path", "src-tauri/Cargo.toml", "--all-targets", "--all-features"],
    hint: "Resolve native Rust compilation and feature-configuration errors.",
    optional: true,
    timeout: 20 * 60 * 1000,
  },
  {
    name: "Rust documentation build",
    command: "cargo",
    args: ["doc", "--locked", "--manifest-path", "src-tauri/Cargo.toml", "--no-deps", "--all-features"],
    hint: "Fix missing or broken Rust documentation and intra-doc links.",
    optional: true,
    timeout: 15 * 60 * 1000,
  },
  {
    name: "Rust static analysis (Clippy)",
    command: "cargo",
    tool: "clippy-driver",
    args: ["clippy", "--locked", "--manifest-path", "src-tauri/Cargo.toml", "--all-targets", "--all-features", "--", "-D", "warnings"],
    hint: "Resolve Clippy diagnostics rather than suppressing them globally.",
    optional: true,
    timeout: 20 * 60 * 1000,
  },
  {
    name: "Rust dependency vulnerability audit",
    command: "cargo",
    tool: isWindows ? "cargo-audit.exe" : "cargo-audit",
    args: ["audit", "--file", "src-tauri/Cargo.lock", "--deny", "warnings"],
    hint: "Review RustSec advisories and update affected crates where possible.",
    optional: true,
    timeout: 10 * 60 * 1000,
  },
  {
    name: "Rust dependency policy (cargo-deny)",
    command: "cargo",
    tool: isWindows ? "cargo-deny.exe" : "cargo-deny",
    args: ["deny", "--manifest-path", "src-tauri/Cargo.toml", "--all-features", "check", "advisories", "bans", "licenses", "sources"],
    hint: "Review vulnerable, duplicate, unknown-source, or disallowed dependency findings.",
    optional: true,
    timeout: 10 * 60 * 1000,
  },
  {
    name: "Tauri CSP and capability security review",
    command: process.execPath,
    args: ["scripts/doctor/tauri-security.mjs"],
    hint: "Review CSP warnings; sensitive Tauri capabilities and unsafe CSP directives are blocking.",
    advisoryExitCodes: [10],
  },
  {
    name: "Doctor Tauri security rule tests",
    command: process.execPath,
    args: ["--test", "scripts/doctor/tauri-security.test.mjs"],
    hint: "Fix regressions in the custom Tauri security policy checks.",
  },
  {
    name: "GitHub Actions workflow correctness",
    command: "arbitre",
    args: ["--profile", "correctness"],
    hint: "Fix invalid workflow syntax, expressions, action inputs, shell issues, and broken job dependencies.",
    optional: true,
    timeout: 5 * 60 * 1000,
  },
  {
    name: "GitHub Actions security and policy review (advisory)",
    command: "arbitre",
    args: ["--profile", "pedantic"],
    hint: "Review security and policy findings such as unpinned actions, broad permissions, injection risks, and runner safeguards. Existing findings stay advisory until triaged and baselined.",
    optional: true,
    advisoryExitCodes: [1],
    timeout: 5 * 60 * 1000,
  },
];

if (!jsonMode) {
  console.log("\nNERITH ALGO — DOCTOR");
  console.log("Profile: " + profile + (strictTools ? " · strict tools" : ""));
  console.log("Source-read-only diagnostics: Doctor does not auto-edit source files or dependency manifests; build and test outputs may be generated.");
}

if (profile === "frontend" || profile === "all") {
  for (const check of frontendChecks) runCheck(check);
}

if (profile === "native" || profile === "all") {
  if (!existsSync("src-tauri/Cargo.toml")) {
    results.push({ name: "Native project manifest", status: "failed", exitCode: null, durationMs: 0, hint: "src-tauri/Cargo.toml is missing." });
  } else {
    for (const check of nativeChecks) runCheck(check);
  }
}

const failed = results.filter((result) => result.status === "failed");
const warnings = results.filter((result) => result.status === "warning");
const skipped = results.filter((result) => result.status === "skipped");
const passed = results.filter((result) => result.status === "passed");
const report = {
  schemaVersion: 1,
  tool: "NERITH Doctor",
  profile,
  strictTools,
  startedAt: new Date(startedAt).toISOString(),
  durationMs: Date.now() - startedAt,
  summary: { passed: passed.length, warnings: warnings.length, skipped: skipped.length, failed: failed.length },
  checks: results,
};

if (jsonMode) {
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
} else {
  console.log("\n" + "=".repeat(76));
  console.log("NERITH DOCTOR REPORT");
  console.log("=".repeat(76));
  for (const result of results) {
    const prefix = result.status === "passed" ? "PASS" : result.status === "warning" ? "WARN" : result.status === "skipped" ? "SKIP" : "FAIL";
    console.log(prefix + " " + result.name);
  }
  console.log("\nPassed: " + passed.length + " · Warnings: " + warnings.length + " · Skipped: " + skipped.length + " · Failed: " + failed.length);
  console.log("Duration: " + (report.durationMs / 1000).toFixed(1) + "s");
}

if (failed.length > 0) {
  if (!jsonMode) console.error("\nDoctor found blocking failures. Fix the first concrete error in each failed section.");
  process.exitCode = 1;
} else if (!jsonMode && (warnings.length > 0 || skipped.length > 0)) {
  console.log("\nDoctor completed with advisory findings or unavailable optional tools. Review the report before release.");
} else if (!jsonMode) {
  console.log("\nAll configured checks passed. Automated checks reduce risk but cannot prove the absence of every defect.");
}
