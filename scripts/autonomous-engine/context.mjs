import { createHash } from "node:crypto";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import path from "node:path";

const DEFAULTS = Object.freeze({
  maxFiles: 250,
  maxFileBytes: 48 * 1024,
  maxTotalBytes: 384 * 1024,
  maxEntries: 10_000,
});

const ALLOWED_EXTENSIONS = new Set([
  ".c", ".cc", ".cpp", ".css", ".go", ".h", ".hpp", ".html", ".java",
  ".js", ".json", ".jsx", ".md", ".mjs", ".mts", ".py", ".rs", ".sh",
  ".sql", ".toml", ".ts", ".tsx", ".txt", ".vue", ".yaml", ".yml",
]);

const IGNORED_DIRECTORIES = new Set([
  ".git", ".next", ".turbo", ".venv", "__pycache__", "build", "coverage",
  "dist", "node_modules", "out", "release", "target", "vendor",
]);

const IGNORED_FILES = new Set([
  ".npmrc", ".pypirc", ".netrc", ".ds_store", "credentials",
  "id_rsa", "id_ed25519",
]);

const SECRET_FILE_PATTERN = /(^|\/)(\.env(?:\..*)?|secrets?|credentials?)(\.[^/]*)?(\/|$)/i;
const SECRET_CONTENT_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{30,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bsk-[A-Za-z0-9_-]{24,}\b/,
  /["']?(?:api[_-]?key|access[_-]?token|client[_-]?secret|password|secret|token)["']?\s*[:=]\s*["']?[^\s"'\x60]{16,}/i,
];

function validateLimits(options) {
  const limits = { ...DEFAULTS, ...options };
  const bounds = {
    maxFiles: [1, 1000],
    maxFileBytes: [1, 256 * 1024],
    maxTotalBytes: [1, 2 * 1024 * 1024],
    maxEntries: [1, 50_000],
  };
  for (const [key, [min, max]] of Object.entries(bounds)) {
    if (!Number.isSafeInteger(limits[key]) || limits[key] < min || limits[key] > max) {
      throw new RangeError(`${key} must be an integer from ${min} to ${max}.`);
    }
  }
  return limits;
}

function isInsideRoot(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

function shouldIgnorePath(relativePath, entryName, isDirectory) {
  const normalized = relativePath.split(path.sep).join("/");
  const lowerName = entryName.toLowerCase();
  if (isDirectory && IGNORED_DIRECTORIES.has(lowerName)) return true;
  if (IGNORED_FILES.has(lowerName) || SECRET_FILE_PATTERN.test(normalized)) return true;
  if (/\.(?:pem|key|p12|pfx|sqlite|sqlite3|db|tfstate)$/i.test(entryName)) return true;
  if (/^\.env(?:\..*)?$/i.test(entryName)) return true;
  return false;
}

function looksLikeText(buffer) {
  if (buffer.includes(0)) return false;
  const sample = buffer.subarray(0, Math.min(buffer.length, 8192)).toString("utf8");
  return !sample.includes("\uFFFD");
}

function containsLikelySecret(content) {
  return SECRET_CONTENT_PATTERNS.some((pattern) => pattern.test(content));
}

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

async function collectFiles(root, limits) {
  const files = [];
  const warnings = [];
  let visitedEntries = 0;
  let truncated = false;

  async function walk(directory) {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      warnings.push(`Could not read directory ${path.relative(root, directory) || "."}: ${error.code ?? "read_error"}`);
      return;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name, "en"));
    for (const entry of entries) {
      visitedEntries += 1;
      if (visitedEntries > limits.maxEntries || files.length >= limits.maxFiles) {
        truncated = true;
        return;
      }

      const absolutePath = path.join(directory, entry.name);
      const relativePath = path.relative(root, absolutePath).split(path.sep).join("/");
      if (entry.isSymbolicLink()) continue;
      if (shouldIgnorePath(relativePath, entry.name, entry.isDirectory())) continue;

      if (entry.isDirectory()) {
        await walk(absolutePath);
        if (truncated) return;
        continue;
      }
      if (!entry.isFile() || !ALLOWED_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;

      try {
        const metadata = await lstat(absolutePath);
        if (!metadata.isFile() || metadata.size > limits.maxFileBytes) {
          files.push({
            path: relativePath,
            sizeBytes: metadata.size,
            status: "omitted",
            reason: metadata.size > limits.maxFileBytes ? "file_size_limit" : "not_regular_file",
          });
          continue;
        }
        files.push({ path: relativePath, sizeBytes: metadata.size, status: "pending" });
      } catch (error) {
        warnings.push(`Could not inspect ${relativePath}: ${error.code ?? "stat_error"}`);
      }
    }
  }

  await walk(root);
  return { files, warnings, truncated, visitedEntries };
}

export async function createRepositoryInventory(options = {}) {
  const limits = validateLimits(options);
  const requestedRoot = path.resolve(options.root ?? process.cwd());
  const root = await realpath(requestedRoot);
  const rootStat = await lstat(root);
  if (!rootStat.isDirectory()) throw new TypeError("Repository root must be a directory.");

  const collected = await collectFiles(root, limits);
  const files = [];
  let includedBytes = 0;
  let omittedFiles = 0;
  let totalTruncated = false;

  for (const item of collected.files) {
    if (item.status === "omitted") {
      files.push(item);
      omittedFiles += 1;
      continue;
    }

    const absolutePath = path.resolve(root, ...item.path.split("/"));
    try {
      const resolvedPath = await realpath(absolutePath);
      if (!isInsideRoot(root, resolvedPath)) {
        files.push({ path: item.path, sizeBytes: item.sizeBytes, status: "omitted", reason: "outside_repository" });
        omittedFiles += 1;
        continue;
      }
      const metadata = await lstat(absolutePath);
      if (!metadata.isFile() || metadata.isSymbolicLink()) {
        files.push({ path: item.path, sizeBytes: item.sizeBytes, status: "omitted", reason: "not_regular_file" });
        omittedFiles += 1;
        continue;
      }
      if (metadata.size > limits.maxFileBytes) {
        files.push({ path: item.path, sizeBytes: metadata.size, status: "omitted", reason: "file_size_limit" });
        omittedFiles += 1;
        continue;
      }
      if (includedBytes + metadata.size > limits.maxTotalBytes) {
        files.push({ path: item.path, sizeBytes: metadata.size, status: "omitted", reason: "context_budget" });
        omittedFiles += 1;
        totalTruncated = true;
        continue;
      }

      const buffer = await readFile(absolutePath);
      if (!looksLikeText(buffer)) {
        files.push({ path: item.path, sizeBytes: metadata.size, status: "omitted", reason: "binary_content" });
        omittedFiles += 1;
        continue;
      }
      const content = buffer.toString("utf8");
      if (containsLikelySecret(content)) {
        files.push({ path: item.path, sizeBytes: metadata.size, sha256: sha256(buffer), status: "omitted", reason: "possible_secret" });
        omittedFiles += 1;
        continue;
      }

      includedBytes += buffer.length;
      files.push({
        path: item.path,
        sizeBytes: buffer.length,
        sha256: sha256(buffer),
        status: "included",
        content,
      });
    } catch (error) {
      files.push({
        path: item.path,
        sizeBytes: item.sizeBytes,
        status: "omitted",
        reason: error.code === "ENOENT" ? "file_changed_during_scan" : "read_error",
      });
      omittedFiles += 1;
    }
  }

  files.sort((a, b) => a.path.localeCompare(b.path, "en"));
  return {
    schemaVersion: 1,
    kind: "repository-context",
    generatedAt: new Date().toISOString(),
    rootName: path.basename(root),
    readOnly: true,
    limits,
    summary: {
      includedFiles: files.filter((file) => file.status === "included").length,
      omittedFiles,
      includedBytes,
      visitedEntries: collected.visitedEntries,
      truncated: collected.truncated || totalTruncated,
    },
    warnings: collected.warnings,
    files,
  };
}

export function serializeRepositoryContext(snapshot) {
  if (!snapshot || snapshot.schemaVersion !== 1 || snapshot.kind !== "repository-context") {
    throw new TypeError("A valid repository-context snapshot is required.");
  }
  return JSON.stringify(snapshot, null, 2);
}
