import { readdir, readFile, stat } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { join } from "node:path";

const root = "dist/assets";
const limitBytes = 1_000_000;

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

try {
  const files = await walk(root);
  let total = 0;
  for (const file of files) {
    const compressed = gzipSync(await readFile(file)).byteLength;
    total += compressed;
    console.log(`${file}: ${(compressed / 1024).toFixed(1)} KiB gzip`);
  }
  console.log(`Total compressed assets: ${(total / 1024).toFixed(1)} KiB / ${(limitBytes / 1024).toFixed(0)} KiB budget`);
  if (total > limitBytes) {
    console.error("Bundle size budget exceeded.");
    process.exitCode = 1;
  }
} catch (error) {
  console.error("Bundle size check failed. Run the production build first.", error);
  process.exitCode = 1;
}
