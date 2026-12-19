#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createDryRunReport } from "./core.mjs";

const queuePath = resolve(process.cwd(), process.argv[2] ?? "autonomous/tasks.json");

try {
  const queue = JSON.parse(await readFile(queuePath, "utf8"));
  const report = createDryRunReport(queue);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.queueValid) process.exitCode = 1;
} catch (error) {
  const report = {
    engine: "NERITH AUTONOMOUS ENGINE",
    engineVersion: "0.1.0",
    mode: "dry-run",
    queueValid: false,
    selectedTaskId: null,
    reason: "queue_unavailable",
    errors: [error instanceof Error ? error.message : String(error)],
    sideEffects: false,
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exitCode = 1;
}
