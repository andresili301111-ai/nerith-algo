#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

const isWindows = process.platform === "win32";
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

const results = [];
const startedAt = Date.now();

const commandRunners = {
  npm: (args, options) => spawnSync("npm", args, { ...options, shell: isWindows }),
  npx: (args, options) => spawnSync("npx", args, { ...options, shell: isWindows }),
  node: (args, options) => spawnSync("node", args, options),
  cargo: (args, options) => spawnSync("cargo", args, options),
  "cargo-deny": (args, options) => spawnSync("cargo-deny", args, options),
  arbitre: (args, options) => spawnSync("arbitre", args, options),
};

function spawnAllowedCommand(command, args, options) {
  const runner = commandRunners[command];
  return runner
    ? runner(args, options)
    : { status: 127, error: new Error("Unsupported Doctor command: " + command) };
}

function isMissingTool(result) {
  return result.error?.code === "ENOENT";
}

function getMissingToolStatus(check) {
  return check.optional && !strictTools ? "skipped" : "failed";
}

function isAdvisoryExitCode(check, result) {
  return check.advisoryExitCodes?.includes(result.status) ?? false;
}

function parseFallowAudit(result) {
  try {
    return JSON.parse(result.stdout ?? "");
  } catch {
    return null;
  }
}

function getFallowAuditStatus(result) {
  const report = parseFallowAudit(result);
  const statuses = { pass: "passed", warn: "warning", fail: "failed" };
  return report ? (statuses[report.verdict] ?? "failed") : "failed";
}

function isFindingKey(key) {
  return /(issues|findings|unused|clone_groups|circular_dependencies|violations|diagnostics)$/i.test(key);
}

function hasFindingCount(value) {
  if (typeof value === "number") return value > 0;
  return Array.isArray(value) && value.length > 0;
}

function isTraversableReport(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasFindingData(value) {
  if (!isTraversableReport(value)) return false;
  for (const [key, child] of Object.entries(value)) {
    if (isFindingKey(key) && hasFindingCount(child)) return true;
    if (hasFindingData(child)) return true;
  }
  return false;
}

function getFallowArchitectureStatus(result) {
  const report = parseFallowAudit(result);
  if (!report || report.kind !== "architecture") return "failed";
  const summary = report.summary ?? {};
  const issueKeys = [
    "boundary_violations",
    "boundary_coverage_violations",
    "boundary_call_violations",
    "policy_violations",
    "circular_dependencies",
  ];
  return issueKeys.some((key) => (summary[key] ?? 0) > 0) ? "failed" : "passed";
}

function getFallowFullStatus(result) {
  const report = parseFallowAudit(result);
  if (!report) return "failed";
  return hasFindingData(report) ? "warning" : "passed";
}

function getFallowSecurityStatus(result) {
  const report = parseFallowAudit(result);
  if (!report) return "failed";
  const findings = report.security_findings?.length ?? 0;
  const unresolved = report.unresolved_callee_sites ?? 0;
  const diagnostics = report.workspace_diagnostics?.length ?? 0;
  return findings + unresolved + diagnostics > 0 ? "warning" : "passed";
}

function getOxlintStatus(result) {
  const output = result.stdout ?? "";
  if (/Found\s+[1-9]\d*\s+warnings?/i.test(output)) return "warning";
  if (result.status === 0) return "passed";
  return result.status === 1 ? "warning" : "failed";
}

const reportStatusHandlers = {
  "fallow-audit": getFallowAuditStatus,
  "fallow-architecture": getFallowArchitectureStatus,
  "fallow-full": getFallowFullStatus,
  "fallow-security": getFallowSecurityStatus,
  oxlint: getOxlintStatus,
};

function getCheckStatus(check, result) {
  const reportHandler = reportStatusHandlers[check.reportType];
  if (reportHandler) return reportHandler(result);
  if (isMissingTool(result)) return getMissingToolStatus(check);
  if (result.status === 0) return "passed";
  return isAdvisoryExitCode(check, result) ? "warning" : "failed";
}

function createOutputFields(result) {
  if (!jsonMode) return {};
  return {
    stdout: (result.stdout ?? "").slice(-250000),
    stderr: (result.stderr ?? "").slice(-250000),
  };
}

function createCheckRecord(check, result, durationMs, status) {
  const record = {
    name: check.name,
    status,
    exitCode: result.status ?? 1,
    durationMs,
    hint: check.hint,
    spawnError: result.error?.message,
  };
  if (result.error?.code === "ETIMEDOUT") record.timedOut = true;
  return { ...record, ...createOutputFields(result) };
}

function printCheckHeader(check) {
  console.log("\n" + "=".repeat(76));
  console.log("CHECK: " + check.name);
  console.log("COMMAND: " + check.command + " " + check.args.join(" "));
  console.log("=".repeat(76));
}

function getStatusLabel(status) {
  return { passed: "PASS", warning: "WARN", skipped: "SKIP", failed: "FAIL" }[status] ?? "FAIL";
}

function printCheckHint(check, status) {
  if (status !== "passed" && check.hint) console.log(check.hint);
}

function printSpawnError(result) {
  if (result.error) console.error(result.error.message);
}

function printCheckResult(check, result, durationMs, status) {
  console.log("\n" + getStatusLabel(status) + ": " + check.name + " (" + (durationMs / 1000).toFixed(1) + "s)");
  printCheckHint(check, status);
  printSpawnError(result);
}

function createSpawnOptions(check) {
  const options = {
    cwd: root,
    stdio: "inherit",
    timeout: check.timeout ?? 15 * 60 * 1000,
    env: { ...process.env, CI: process.env.CI ?? "" },
    windowsHide: true,
  };
  if (jsonMode || check.reportType) {
    options.stdio = ["ignore", "pipe", "pipe"];
    options.encoding = "utf8";
    options.maxBuffer = 30 * 1024 * 1024;
  }
  return options;
}

function getReportNumber(report, key) {
  const value = report?.[key];
  return typeof value === "number" ? value : 0;
}

function getReportArrayLength(report, key) {
  const value = report?.[key];
  return Array.isArray(value) ? value.length : 0;
}

function printFallowAuditSummary(result) {
  const report = parseFallowAudit(result);
  if (!report) {
    console.error("Fallow audit returned an unreadable report.");
    return;
  }
  const attribution = report.attribution ?? {};
  console.log("Fallow audit: " + report.verdict +
    " · new complexity findings: " + getReportNumber(attribution, "complexity_introduced") +
    " · new dead-code findings: " + getReportNumber(attribution, "dead_code_introduced"));
}

function printFallowArchitectureSummary(result) {
  const report = parseFallowAudit(result);
  console.log("Fallow architecture: " + getReportArrayLength(report, "boundary_violations") +
    " boundary violations · " + getReportArrayLength(report, "policy_violations") +
    " policy violations · " + getReportArrayLength(report, "circular_dependencies") + " cycles");
}

function printFallowFullSummary(result) {
  const report = parseFallowAudit(result);
  const summary = report?.summary ?? {};
  console.log("Fallow codebase: " + getReportNumber(summary, "total_issues") + " issues · " +
    getReportNumber(summary, "complexity_findings") + " complexity findings · " +
    getReportNumber(summary, "duplication_clone_groups") + " duplication groups");
}

function printFallowSecuritySummary(result) {
  const report = parseFallowAudit(result);
  console.log("Fallow security: " + getReportArrayLength(report, "security_findings") +
    " candidates · " + getReportNumber(report, "unresolved_callee_sites") + " unresolved call sites");
}

function printOxlintSummary(result) {
  process.stdout.write(result.stdout ?? "");
}

const reportPrinters = {
  "fallow-audit": printFallowAuditSummary,
  "fallow-architecture": printFallowArchitectureSummary,
  "fallow-full": printFallowFullSummary,
  "fallow-security": printFallowSecuritySummary,
  oxlint: printOxlintSummary,
};

function printReportOutput(check, result) {
  const printer = reportPrinters[check.reportType];
  if (printer) printer(result);
}

function runCheck(check) {
  if (!jsonMode) printCheckHeader(check);
  const checkStarted = Date.now();
  const result = spawnAllowedCommand(check.command, check.args, createSpawnOptions(check));
  const durationMs = Date.now() - checkStarted;
  const status = getCheckStatus(check, result);
  results.push(createCheckRecord(check, result, durationMs, status));
  if (check.reportType && !jsonMode) printReportOutput(check, result);
  if (!jsonMode) printCheckResult(check, result, durationMs, status);
}

const frontendChecks = [
  {
    name: "Doctor and diagnostic script syntax",
    command: "node",
    args: ["--check", "scripts/doctor.mjs"],
    hint: "Fix syntax errors in the Doctor orchestrator before running other checks.",
  },
  {
    name: "TypeScript and production build",
    command: "npm",
    args: ["run", "build"],
    hint: "Fix TypeScript diagnostics and production bundler errors.",
  },
  {
    name: "Production bundle budget",
    command: "npm",
    args: ["run", "check:bundle"],
    hint: "Inspect unexpectedly large assets and split heavy features without removing functionality.",
  },
  {
    name: "Browser end-to-end regression suite",
    command: "npm",
    args: ["run", "test:e2e"],
    hint: "Review Playwright traces and failing user journeys.",
    timeout: 20 * 60 * 1000,
  },
  {
    name: "Autonomous orchestration core tests",
    command: "node",
    args: ["--test", "scripts/autonomous-engine/core.test.mjs"],
    hint: "Fix task-schema, path-safety, queue-selection, or dry-run regressions.",
  },
  {
    name: "Autonomous engine dry-run CLI",
    command: "npm",
    args: ["run", "autonomous:dry-run"],
    hint: "Fix queue loading or dry-run report regressions.",
  },
  {
    name: "Autonomous repository context safety tests",
    command: "node",
    args: ["--test", "scripts/autonomous-engine/context.test.mjs"],
    hint: "Fix repository traversal, secret exclusion, symlink, and context-budget regressions.",
  },
  {
    name: "Fallow pull request regression gate",
    reportType: "fallow-audit",
    command: "npx",
    args: ["--yes", "fallow@3.36.0", "audit", "--base", "origin/main", "--format", "json", "--quiet", "--no-cache", "--fail-on-parse-error", "--worsened", "error"],
    hint: "Fix new or worsened dead-code, duplication, complexity, architecture, and related findings introduced by this change.",
    timeout: 10 * 60 * 1000,
  },
  {
    name: "Fallow architecture and policy gate",
    reportType: "fallow-architecture",
    command: "npx",
    args: ["--yes", "fallow@3.36.0", "architecture", "--format", "json", "--quiet", "--no-cache", "--fail-on-parse-error"],
    hint: "Fix forbidden cross-layer imports, dependency cycles, forbidden calls, and rule-pack policy violations.",
    timeout: 10 * 60 * 1000,
  },
  {
    name: "Fallow codebase intelligence (advisory)",
    reportType: "fallow-full",
    command: "npx",
    args: ["--yes", "fallow@3.36.0", "--format", "json", "--quiet", "--no-cache", "--fail-on-parse-error"],
    hint: "Review unused code, dependency hygiene, circular imports, duplication, complexity, and architecture findings. Findings are advisory until a reviewed baseline is established.",
    advisoryExitCodes: [1],
    timeout: 10 * 60 * 1000,
  },
  {
    name: "Fallow security candidate analysis (advisory)",
    reportType: "fallow-security",
    command: "npx",
    args: ["--yes", "fallow@3.36.0", "security", "--format", "json", "--quiet", "--no-cache"],
    hint: "Review deterministic security candidates manually; this is triage support, not proof of exploitability or a replacement for vulnerability scanning.",
    advisoryExitCodes: [1],
    timeout: 10 * 60 * 1000,
  },
  {
    name: "Oxlint JavaScript and TypeScript static analysis (advisory)",
    reportType: "oxlint",
    command: "npx",
    args: ["--yes", "oxlint@1.97.0"],
    hint: "Review source-level correctness, React, TypeScript, import, and accessibility diagnostics. Existing findings are advisory until triaged.",
    advisoryExitCodes: [1],
    timeout: 10 * 60 * 1000,
  },
  {
    name: "npm dependency vulnerability audit",
    command: "npm",
    args: ["audit", "--audit-level=moderate"],
    hint: "Upgrade or replace vulnerable dependencies; do not suppress advisories without a documented reason.",
    timeout: 10 * 60 * 1000,
  },
];

const nativeChecks = [
  {
    name: "Rust formatting",
    command: "cargo",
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
    args: ["clippy", "--locked", "--manifest-path", "src-tauri/Cargo.toml", "--all-targets", "--all-features", "--", "-D", "warnings"],
    hint: "Resolve Clippy diagnostics rather than suppressing them globally.",
    optional: true,
    timeout: 20 * 60 * 1000,
  },
  {
    name: "Rust dependency vulnerability audit",
    command: "cargo",
    args: ["audit", "--file", "src-tauri/Cargo.lock", "--deny", "warnings"],
    hint: "Review RustSec advisories and update affected crates where possible.",
    optional: true,
    timeout: 10 * 60 * 1000,
  },
  {
    name: "Rust dependency policy (cargo-deny)",
    command: "cargo-deny",
    args: ["--manifest-path", "src-tauri/Cargo.toml", "--all-features", "check", "advisories", "bans", "licenses", "sources"],
    hint: "Review vulnerable, duplicate, unknown-source, or disallowed dependency findings.",
    optional: true,
    timeout: 10 * 60 * 1000,
  },
  {
    name: "Tauri CSP and capability security review",
    command: "node",
    args: ["scripts/doctor/tauri-security.mjs"],
    hint: "Review CSP warnings; sensitive Tauri capabilities and unsafe CSP directives are blocking.",
    advisoryExitCodes: [10],
  },
  {
    name: "Doctor Tauri security rule tests",
    command: "node",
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
