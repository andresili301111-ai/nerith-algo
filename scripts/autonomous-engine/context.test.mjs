import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRepositoryInventory, serializeRepositoryContext } from "./context.mjs";

async function withRepository(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), "nerith-context-"));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("builds a deterministic, read-only inventory of supported text files", async () => {
  await withRepository(async (root) => {
    await mkdir(path.join(root, "src"));
    await writeFile(path.join(root, "src", "b.ts"), "export const b = 2;\n");
    await writeFile(path.join(root, "src", "a.ts"), "export const a = 1;\n");
    const snapshot = await createRepositoryInventory({ root });
    assert.equal(snapshot.readOnly, true);
    assert.deepEqual(snapshot.files.map((file) => file.path), ["src/a.ts", "src/b.ts"]);
    assert.equal(snapshot.summary.includedFiles, 2);
    assert.match(snapshot.files[0].sha256, /^[a-f0-9]{64}$/);
    assert.equal((await readFile(path.join(root, "src", "a.ts"), "utf8")), "export const a = 1;\n");
  });
});

test("excludes secrets, generated directories, unsupported and binary files", async () => {
  await withRepository(async (root) => {
    await mkdir(path.join(root, "node_modules"), { recursive: true });
    await mkdir(path.join(root, "private"), { recursive: true });
    await writeFile(path.join(root, ".env"), "TOKEN=do-not-read-this-value");
    await writeFile(path.join(root, "private", "credentials.json"), '{"password":"super-secret-value-123456"}');
    await writeFile(path.join(root, "node_modules", "dependency.js"), "ignored");
    await writeFile(path.join(root, "image.png"), Buffer.from([0, 1, 2, 3]));
    await writeFile(path.join(root, "main.ts"), "const safe = true;");
    const snapshot = await createRepositoryInventory({ root });
    assert.deepEqual(snapshot.files.map((file) => file.path), ["main.ts"]);
    assert.equal(JSON.stringify(snapshot).includes("do-not-read-this-value"), false);
    assert.equal(JSON.stringify(snapshot).includes("super-secret-value-123456"), false);
  });
});

test("omits content with high-confidence credential markers", async () => {
  await withRepository(async (root) => {
    await writeFile(path.join(root, "config.ts"), 'export const token = "ghp_abcdefghijklmnopqrstuvwxyz1234567890";');
    const snapshot = await createRepositoryInventory({ root });
    assert.equal(snapshot.files[0].status, "omitted");
    assert.equal(snapshot.files[0].reason, "possible_secret");
    assert.equal(JSON.stringify(snapshot).includes("ghp_"), false);
  });
});

test("does not follow symbolic links", async () => {
  await withRepository(async (root) => {
    const outside = await mkdtemp(path.join(os.tmpdir(), "nerith-outside-"));
    try {
      await writeFile(path.join(outside, "private.ts"), "const privateValue = true;");
      await symlink(outside, path.join(root, "linked"), "dir");
      const snapshot = await createRepositoryInventory({ root });
      assert.equal(snapshot.files.some((file) => file.path.includes("private.ts")), false);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});

test("enforces file and total context budgets", async () => {
  await withRepository(async (root) => {
    await writeFile(path.join(root, "a.ts"), "a".repeat(12));
    await writeFile(path.join(root, "b.ts"), "b".repeat(12));
    const snapshot = await createRepositoryInventory({ root, maxFileBytes: 16, maxTotalBytes: 12 });
    assert.equal(snapshot.summary.includedFiles, 1);
    assert.equal(snapshot.summary.includedBytes, 12);
    assert.equal(snapshot.summary.truncated, true);
    assert.equal(snapshot.files.filter((file) => file.reason === "context_budget").length, 1);
  });
});

test("rejects unsafe or excessive limits", async () => {
  await withRepository(async (root) => {
    await assert.rejects(createRepositoryInventory({ root, maxFiles: 0 }), RangeError);
    await assert.rejects(createRepositoryInventory({ root, maxTotalBytes: 3 * 1024 * 1024 }), RangeError);
  });
});

test("serializes only a versioned repository context snapshot", async () => {
  const snapshot = { schemaVersion: 1, kind: "repository-context", files: [] };
  assert.match(serializeRepositoryContext(snapshot), /repository-context/);
  assert.throws(() => serializeRepositoryContext({ schemaVersion: 2 }), TypeError);
});
