import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRepositoryInventory } from "./inventory.mjs";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "nerith-inventory-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("creates a sorted read-only context pack and omits protected locations", async (t) => {
  const root = await fixture(t);
  await mkdir(join(root, "src"));
  await mkdir(join(root, ".git"));
  await mkdir(join(root, "node_modules", "private-package"), { recursive: true });
  await mkdir(join(root, "secrets"));
  await writeFile(join(root, "README.md"), "# Project\n");
  await writeFile(join(root, "src", "z.ts"), "export const z = 1;\n");
  await writeFile(join(root, "src", "a.ts"), "export const a = 1;\n");
  await writeFile(join(root, ".env"), "ignored");
  await writeFile(join(root, "secrets", "token.txt"), "not-for-context");
  await writeFile(join(root, ".git", "config"), "not-for-context");
  await writeFile(join(root, "node_modules", "private-package", "index.js"), "not-for-context");

  const report = await createRepositoryInventory(root);
  assert.deepEqual(report.files.map((file) => file.path), ["README.md", "src/a.ts", "src/z.ts"]);
  assert.equal(report.mode, "read-only-context");
  assert.equal(report.safety.filesystemWrites, false);
  assert.equal(report.safety.commandsExecuted, false);
  assert.equal(report.summary.filesWithContent, 3);
  assert.ok(report.summary.skipped.ignoredDirectories >= 2);
  assert.equal((await readFile(join(root, "README.md"), "utf8")), "# Project\n");
});

test("redacts likely secret assignments, common tokens, and private key blocks", async (t) => {
  const root = await fixture(t);
  const keyName = ["API", "KEY"].join("_");
  const apiValue = ["super", "secret", "value"].join("-");
  const token = ["ghp", "a".repeat(36)].join("_");
  const privateKeyHeader = ["-----BEGIN", "PRIVATE", "KEY-----"].join(" ");
  const privateKeyFooter = ["-----END", "PRIVATE", "KEY-----"].join(" ");
  const source = [
    keyName + " = " + JSON.stringify(apiValue),
    "const value = " + token,
    privateKeyHeader,
    "private-material",
    privateKeyFooter,
  ].join("\n");
  await writeFile(join(root, "config.ts"), source);
  const report = await createRepositoryInventory(root);
  const content = report.files[0].content;
  assert.ok(content.includes("[REDACTED: potential secret assignment]"));
  assert.ok(content.includes("[REDACTED TOKEN]"));
  assert.ok(content.includes("[REDACTED PRIVATE KEY BLOCK]"));
  assert.ok(!content.includes(apiValue));
  assert.ok(!content.includes("private-material"));
  assert.ok(report.summary.redactedItems >= 3);
});

test("never follows a symlink outside the repository", async (t) => {
  const root = await fixture(t);
  const outside = await mkdtemp(join(tmpdir(), "nerith-outside-"));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(join(outside, "exposed.ts"), "const secret = 'outside';");
  try {
    await symlink(outside, join(root, "linked"), "dir");
  } catch (error) {
    if (["EPERM", "EACCES", "ENOTSUP"].includes(error.code)) return t.skip("Directory symlinks are unavailable on this runner.");
    throw error;
  }
  const report = await createRepositoryInventory(root);
  assert.equal(report.files.length, 0);
  assert.equal(report.summary.skipped.symlinks, 1);
});

test("enforces per-file and total context budgets", async (t) => {
  const root = await fixture(t);
  await writeFile(join(root, "a.txt"), "a".repeat(12));
  await writeFile(join(root, "b.txt"), "b".repeat(12));
  const report = await createRepositoryInventory(root, { maxFileBytes: 16, maxTotalBytes: 16 });
  assert.equal(report.files.length, 2);
  assert.equal(report.files[0].contentStatus, "included");
  assert.equal(report.files[1].contentStatus, "budget_exhausted");
  assert.equal(report.summary.contentBytes, 12);
});

test("marks inventory truncation when the file-count limit is reached", async (t) => {
  const root = await fixture(t);
  await writeFile(join(root, "a.ts"), "a");
  await writeFile(join(root, "b.ts"), "b");
  await writeFile(join(root, "c.ts"), "c");
  const report = await createRepositoryInventory(root, { maxFiles: 2 });
  assert.equal(report.files.length, 2);
  assert.equal(report.summary.truncated, true);
});

test("bounds directory traversal by entry count and nesting depth", async (t) => {
  const root = await fixture(t);
  await mkdir(join(root, "nested", "deeper"), { recursive: true });
  await writeFile(join(root, "a.ts"), "a");
  await writeFile(join(root, "nested", "b.ts"), "b");
  await writeFile(join(root, "nested", "deeper", "c.ts"), "c");
  const entryLimited = await createRepositoryInventory(root, { maxEntries: 2 });
  assert.equal(entryLimited.summary.truncated, true);
  assert.ok(entryLimited.summary.scannedEntries <= 3);
  const depthLimited = await createRepositoryInventory(root, { maxDepth: 1 });
  assert.equal(depthLimited.summary.truncated, true);
  assert.ok(!depthLimited.files.some((file) => file.path === "nested/deeper/c.ts"));
});

test("rejects invalid limits and non-directory roots", async (t) => {
  const root = await fixture(t);
  await assert.rejects(() => createRepositoryInventory(root, { maxFiles: 0 }), /maxFiles/);
  const file = join(root, "file.txt");
  await writeFile(file, "file");
  await assert.rejects(() => createRepositoryInventory(file), /directory/);
});

test("classifies NUL and invalid UTF-8 files as binary without exposing content", async (t) => {
  const root = await fixture(t);
  await writeFile(join(root, "nul.txt"), Buffer.from([0x61, 0x00, 0x62]));
  await writeFile(join(root, "invalid.txt"), Buffer.from([0xff, 0xfe, 0xfd]));
  const report = await createRepositoryInventory(root);
  assert.deepEqual(report.files.map((file) => file.contentStatus), ["binary", "binary"]);
  assert.ok(report.files.every((file) => file.content === null));
});

test("rejects redacted content that expands beyond the per-file budget", async (t) => {
  const root = await fixture(t);
  const source = Array.from({ length: 30 }, () => "API_KEY=x").join("\\n");
  await writeFile(join(root, "config.txt"), source);
  const report = await createRepositoryInventory(root, { maxFileBytes: 1024, maxTotalBytes: 2048 });
  assert.equal(report.files[0].contentStatus, "too_large");
  assert.equal(report.files[0].content, null);
  assert.equal(report.summary.contentBytes, 0);
});
