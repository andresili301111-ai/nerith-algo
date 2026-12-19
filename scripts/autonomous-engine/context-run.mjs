#!/usr/bin/env node
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { createRepositoryInventory, serializeRepositoryContext } from "./context.mjs";

const args = process.argv.slice(2);
const outputIndex = args.indexOf("--output");
const outputPath = outputIndex >= 0 ? args[outputIndex + 1] : null;
const rootArg = args.find((arg) => !arg.startsWith("--") && arg !== outputPath);
const root = path.resolve(rootArg ?? process.cwd());

if (outputIndex >= 0 && (!outputPath || outputPath.startsWith("--"))) {
  process.stderr.write("Usage: node scripts/autonomous-engine/context-run.mjs [repository-root] [--output path]\n");
  process.exit(2);
}

try {
  const snapshot = await createRepositoryInventory({ root });
  const serialized = serializeRepositoryContext(snapshot) + "\n";
  if (outputPath) {
    const destination = path.resolve(outputPath);
    const relative = path.relative(root, destination);
    if (relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))) {
      throw new Error("Context output must be outside the scanned repository.");
    }
    await writeFile(destination, serialized, { encoding: "utf8", flag: "wx" });
    process.stdout.write(JSON.stringify({
      ok: true,
      output: destination,
      summary: snapshot.summary,
      readOnly: snapshot.readOnly,
    }) + "\n");
  } else {
    process.stdout.write(serialized);
  }
  if (snapshot.summary.truncated) process.exitCode = 2;
} catch (error) {
  process.stderr.write(`Repository context failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
