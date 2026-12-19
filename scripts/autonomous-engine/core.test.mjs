import test from "node:test";
import assert from "node:assert/strict";
import { createDryRunReport, selectNextTask, validateQueue, validateTask } from "./core.mjs";

const validTask = (overrides = {}) => ({
  schemaVersion: 1,
  id: "trading-core-audit",
  objective: "Audit the existing trading core and report concrete gaps.",
  allowedPaths: ["src/core/trading", "tests"],
  forbiddenPaths: [".github/workflows", "src-tauri"],
  acceptanceCriteria: ["Report identifies reproducible issues.", "No source files are modified."],
  riskLevel: "low",
  maxAttempts: 2,
  attemptCount: 0,
  status: "queued",
  ...overrides,
});

test("accepts a valid task", () => {
  assert.deepEqual(validateTask(validTask()), { valid: true, errors: [] });
});

test("rejects path traversal, absolute paths, and ambiguous separators", () => {
  assert.equal(validateTask(validTask({ allowedPaths: ["src/../../.github"] })).valid, false);
  assert.equal(validateTask(validTask({ allowedPaths: ["/tmp"] })).valid, false);
  assert.equal(validateTask(validTask({ allowedPaths: ["src\\private"] })).valid, false);
});

test("rejects protected paths regardless of case or parent-child overlap", () => {
  assert.equal(validateTask(validTask({ allowedPaths: [".github/workflows"] })).valid, false);
  assert.equal(validateTask(validTask({ allowedPaths: ["SRC/.GIT/config"] })).valid, false);
  assert.equal(validateTask(validTask({ allowedPaths: ["node_modules/pkg"] })).valid, false);
  assert.equal(validateTask(validTask({ allowedPaths: ["src/.env"] })).valid, false);
  assert.equal(validateTask(validTask({ allowedPaths: ["config/.env.production"] })).valid, false);
  assert.equal(validateTask(validTask({ allowedPaths: ["src/secrets/keys"] })).valid, false);
});

test("rejects allowed paths that overlap forbidden paths across case variants", () => {
  assert.equal(validateTask(validTask({ allowedPaths: ["src"], forbiddenPaths: ["SRC/core/trading"] })).valid, false);
  assert.equal(validateTask(validTask({ allowedPaths: ["src/core/trading"], forbiddenPaths: ["src"] })).valid, false);
});

test("rejects unknown task and queue properties", () => {
  assert.equal(validateTask(validTask({ command: "echo unsafe" })).valid, false);
  assert.equal(validateQueue({ schemaVersion: 1, tasks: [], execute: true }).valid, false);
});

test("rejects excessive attempts and invalid status", () => {
  assert.equal(validateTask(validTask({ attemptCount: 3 })).valid, false);
  assert.equal(validateTask(validTask({ status: "running" })).valid, false);
});

test("rejects duplicate IDs in queue", () => {
  const result = validateQueue({ schemaVersion: 1, tasks: [validTask(), validTask()] });
  assert.equal(result.valid, false);
  assert.match(result.errors.join(" "), /duplicate task id/);
});

test("selects the first queued task and skips blocked or exhausted tasks", () => {
  const queue = {
    schemaVersion: 1,
    tasks: [
      validTask({ id: "blocked-task", status: "blocked" }),
      validTask({ id: "exhausted-task", attemptCount: 2 }),
      validTask({ id: "next-task" }),
    ],
  };
  assert.equal(selectNextTask(queue).task.id, "next-task");
});

test("returns a safe empty-queue result", () => {
  const result = selectNextTask({ schemaVersion: 1, tasks: [] });
  assert.equal(result.ok, true);
  assert.equal(result.task, null);
  assert.equal(result.reason, "queue_empty");
});

test("dry-run report declares no side effects", () => {
  const report = createDryRunReport({ schemaVersion: 1, tasks: [validTask()] }, new Date("2026-12-19T00:00:00.000Z"));
  assert.equal(report.mode, "dry-run");
  assert.equal(report.selectedTaskId, "trading-core-audit");
  assert.equal(report.sideEffects, false);
  assert.equal(report.engineVersion, "0.1.1");
});
