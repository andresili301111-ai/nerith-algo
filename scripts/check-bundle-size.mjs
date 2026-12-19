import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { gzipSync } from "node:zlib";

const root = "dist/assets";

// The editor and its language workers are intentionally lazy-loaded. Counting
// those files as part of the first-screen bundle made the old single budget
// report a false failure even though the editor is not downloaded on startup.
const budgets = {
  initial: 400 * 1024,
  deferred: 2400 * 1024,
  total: 2700 * 1024,
};

async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await walk(path));
    else files.push(path);
  }
  return files;
}

const format = (bytes) => `${(bytes / 1024).toFixed(1)} KiB`;

try {
  const files = await walk(root);
  const totals = { initial: 0, deferred: 0 };

  for (const file of files) {
    const compressed = gzipSync(await readFile(file)).byteLength;
    const name = basename(file);
    const group = /^index-[^.]+\\.(?:js|css)$/.test(name) ? "initial" : "deferred";
    totals[group] += compressed;
    console.log(`[${group}] ${file}: ${format(compressed)} gzip`);
  }

  const total = totals.initial + totals.deferred;
  console.log("");
  console.log(`Initial app assets: ${format(totals.initial)} / ${format(budgets.initial)} budget`);
  console.log(`Deferred features/workers: ${format(totals.deferred)} / ${format(budgets.deferred)} budget`);
  console.log(`All assets: ${format(total)} / ${format(budgets.total)} budget`);

  const failures = [];
  for (const group of ["initial", "deferred"]) {
    if (totals[group] > budgets[group]) {
      failures.push(`${group} assets exceed budget by ${format(totals[group] - budgets[group])}`);
    }
  }
  if (total > budgets.total) {
    failures.push(`total assets exceed budget by ${format(total - budgets.total)}`);
  }

  if (failures.length) {
    for (const failure of failures) console.error(`Bundle budget exceeded: ${failure}`);
    process.exitCode = 1;
  }
} catch (error) {
  console.error("Bundle size check failed. Run the production build first.", error);
  process.exitCode = 1;
}
