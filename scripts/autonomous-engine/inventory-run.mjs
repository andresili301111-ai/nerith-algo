#!/usr/bin/env node
import { createRepositoryInventory } from "./inventory.mjs";

try {
  const report = await createRepositoryInventory(process.cwd());
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
} catch {
  process.stdout.write(JSON.stringify({
    schemaVersion: 1,
    engine: "NERITH AUTONOMOUS ENGINE",
    mode: "read-only-context",
    ok: false,
    error: { code: "inventory_failed", message: "Repository inventory could not be completed." },
    sideEffects: false,
  }, null, 2) + "\n");
  process.exitCode = 1;
}
