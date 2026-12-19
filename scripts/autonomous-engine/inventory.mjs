import { constants } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import { basename, extname, isAbsolute, join, relative, sep } from "node:path";

const IGNORED_DIRECTORIES = new Set([
  ".git", ".github", "node_modules", "target", "dist", "build", "coverage",
  ".next", ".vite", ".turbo", ".cache", "vendor", ".venv", "venv",
  "__pycache__", "secrets",
]);
const TEXT_EXTENSIONS = new Set([
  ".cjs", ".css", ".cts", ".editorconfig", ".go", ".gradle", ".html",
  ".java", ".js", ".json", ".jsx", ".kt", ".md", ".mdx", ".mjs",
  ".mts", ".properties", ".py", ".rs", ".sh", ".sql", ".swift", ".toml",
  ".ts", ".tsx", ".txt", ".xml", ".yaml", ".yml",
]);
const SPECIAL_TEXT_FILES = new Set([".gitignore", ".npmrc.example", "dockerfile", "makefile"]);
const SECRET_PATH_SEGMENT = /^(?:\.env(?:\..*)?|id_rsa|id_ed25519|.*(?:secret|credential|private-key|password).*)$/i;
const SECRET_ASSIGNMENT = /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret|password|passwd|authorization|private[_-]?key)\s*[:=]/i;
const TOKEN_PATTERNS = [
  new RegExp(
    "\\b(?:" +
      "gh" + "[pousr]_" + "[A-Za-z0-9_]{20,}|" +
      "github" + "_pat_" + "[A-Za-z0-9_]{20,}|" +
      "xo" + "x[baprs]-" + "[A-Za-z0-9-]{10,}|" +
      "A" + "KIA" + "[0-9A-Z]{16}" +
    ")\\b",
    "g",
  ),
  new RegExp("\\b" + "s" + "k-" + "[A-Za-z0-9_-]{20,}\\b", "g"),
  new RegExp("\\b" + "ey" + "J" + "[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\b", "g"),
];
const PRIVATE_KEY_BLOCK = new RegExp(
  "-----BEGIN " + "[A-Z ]*" + "PRIVATE" + " KEY" + "-----" +
    "[\\s\\S]*?" +
    "-----END " + "[A-Z ]*" + "PRIVATE" + " KEY" + "-----",
  "g",
);
const SECRET_EXTENSIONS = new Set([".pem", ".key", ".p12", ".pfx", ".jks", ".keystore", ".sqlite", ".db"]);

function isWithinRoot(root, candidate) {
  const rel = relative(root, candidate);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep));
}

function isSensitivePath(relativePath) {
  return relativePath.split("/").some((part) => SECRET_PATH_SEGMENT.test(part));
}

function isTextFile(name) {
  return SPECIAL_TEXT_FILES.has(name.toLowerCase()) || TEXT_EXTENSIONS.has(extname(name).toLowerCase());
}

function validateLimit(value, name, maximum) {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new RangeError(name + " must be an integer from 1 to " + maximum + ".");
  }
  return value;
}

function redactContent(source) {
  let redactedCount = 0;
  const withoutPrivateKeys = source.replace(
    PRIVATE_KEY_BLOCK,
    () => {
      redactedCount += 1;
      return "[REDACTED PRIVATE KEY BLOCK]";
    },
  );
  const lines = withoutPrivateKeys.split(/\r?\n/).map((line) => {
    if (SECRET_ASSIGNMENT.test(line)) {
      redactedCount += 1;
      return "[REDACTED: potential secret assignment]";
    }
    let output = line;
    for (const pattern of TOKEN_PATTERNS) {
      output = output.replace(pattern, () => {
        redactedCount += 1;
        return "[REDACTED TOKEN]";
      });
    }
    return output;
  });
  return { content: lines.join("\n"), redactedCount };
}

async function readTextFile(root, absolutePath, maxFileBytes, remainingBytes) {
  const before = await lstat(absolutePath);
  if (!before.isFile() || before.isSymbolicLink()) return { status: "unreadable", content: null, bytes: 0, redactedCount: 0 };
  if (before.size > maxFileBytes) return { status: "too_large", content: null, bytes: 0, redactedCount: 0 };
  if (before.size > remainingBytes) return { status: "budget_exhausted", content: null, bytes: 0, redactedCount: 0 };

  const resolved = await realpath(absolutePath);
  if (!isWithinRoot(root, resolved)) return { status: "unreadable", content: null, bytes: 0, redactedCount: 0 };

  const noFollow = constants.O_NOFOLLOW ?? 0;
  const handle = await open(absolutePath, constants.O_RDONLY | noFollow);
  try {
    const current = await handle.stat();
    if (!current.isFile() || current.size > maxFileBytes || current.size > remainingBytes) {
      return { status: current.size > maxFileBytes ? "too_large" : "budget_exhausted", content: null, bytes: 0, redactedCount: 0 };
    }
    const readLimit = Math.min(maxFileBytes, remainingBytes) + 1;
    const buffer = Buffer.alloc(readLimit);
    let bytesRead = 0;
    while (bytesRead < readLimit) {
      const result = await handle.read(buffer, bytesRead, readLimit - bytesRead, bytesRead);
      if (result.bytesRead === 0) break;
      bytesRead += result.bytesRead;
    }
    if (bytesRead > maxFileBytes) return { status: "too_large", content: null, bytes: 0, redactedCount: 0 };
    if (bytesRead > remainingBytes) return { status: "budget_exhausted", content: null, bytes: 0, redactedCount: 0 };
    const contentBuffer = buffer.subarray(0, bytesRead);
    if (contentBuffer.includes(0)) return { status: "binary", content: null, bytes: 0, redactedCount: 0 };
    const source = contentBuffer.toString("utf8");
    if (source.includes("\uFFFD")) return { status: "binary", content: null, bytes: 0, redactedCount: 0 };
    const redacted = redactContent(source);
    const outputBytes = Buffer.byteLength(redacted.content, "utf8");
    if (outputBytes > maxFileBytes) return { status: "too_large", content: null, bytes: 0, redactedCount: 0 };
    if (outputBytes > remainingBytes) return { status: "budget_exhausted", content: null, bytes: 0, redactedCount: 0 };
    return {
      status: "included",
      content: redacted.content,
      bytes: outputBytes,
      redactedCount: redacted.redactedCount,
    };
  } finally {
    await handle.close();
  }
}

/**
 * Builds a bounded, read-only repository context pack.
 * Repository files and their contents are untrusted input. Heuristic redaction
 * reduces accidental secret exposure but is not a guarantee that secrets are absent.
 */
export async function createRepositoryInventory(root = process.cwd(), options = {}) {
  const maxFiles = validateLimit(options.maxFiles ?? 1000, "maxFiles", 5000);
  const maxFileBytes = validateLimit(options.maxFileBytes ?? 96 * 1024, "maxFileBytes", 1024 * 1024);
  const maxTotalBytes = validateLimit(options.maxTotalBytes ?? 512 * 1024, "maxTotalBytes", 5 * 1024 * 1024);
  const maxEntries = validateLimit(options.maxEntries ?? 20000, "maxEntries", 100000);
  const maxDepth = validateLimit(options.maxDepth ?? 24, "maxDepth", 64);
  if (typeof root !== "string" || root.length === 0) throw new TypeError("Repository root must be a non-empty path.");

  const resolvedRoot = await realpath(root);
  const rootInfo = await lstat(resolvedRoot);
  if (!rootInfo.isDirectory()) throw new TypeError("Repository root must be a directory.");

  const files = [];
  const skipped = { ignoredDirectories: 0, symlinks: 0, sensitivePaths: 0, unsupportedFiles: 0, unreadableFiles: 0, unreadableDirectories: 0 };
  let contentBytes = 0;
  let redactedItems = 0;
  let truncated = false;
  let scannedEntries = 0;

  async function visit(directory, relativeDirectory = "", depth = 0) {
    if (depth > maxDepth) {
      truncated = true;
      return;
    }
    const entries = [];
    let entryLimitReached = false;
    try {
      const directoryHandle = await opendir(directory);
      for await (const entry of directoryHandle) {
        scannedEntries += 1;
        if (scannedEntries > maxEntries) {
          truncated = true;
          entryLimitReached = true;
          break;
        }
        entries.push(entry);
      }
    } catch {
      skipped.unreadableDirectories += 1;
      return;
    }
    entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

    for (const entry of entries) {
      const relativePath = relativeDirectory ? relativeDirectory + "/" + entry.name : entry.name;
      const absolutePath = join(directory, entry.name);

      if (entry.isSymbolicLink()) {
        skipped.symlinks += 1;
        continue;
      }
      if (entry.isDirectory()) {
        if (IGNORED_DIRECTORIES.has(entry.name.toLowerCase())) {
          skipped.ignoredDirectories += 1;
          continue;
        }
        if (isSensitivePath(relativePath)) {
          skipped.sensitivePaths += 1;
          continue;
        }
        await visit(absolutePath, relativePath, depth + 1);
        if (truncated) return;
        continue;
      }
      if (!entry.isFile()) continue;
      if (isSensitivePath(relativePath) || SECRET_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
        skipped.sensitivePaths += 1;
        continue;
      }
      if (!isTextFile(entry.name)) {
        skipped.unsupportedFiles += 1;
        continue;
      }
      if (files.length >= maxFiles) {
        truncated = true;
        return;
      }

      let size = 0;
      let contentResult = { status: "unsupported", content: null, bytes: 0, redactedCount: 0 };
      try {
        const info = await lstat(absolutePath);
        if (!info.isFile() || info.isSymbolicLink()) {
          skipped.symlinks += 1;
          continue;
        }
        size = info.size;
        contentResult = await readTextFile(resolvedRoot, absolutePath, maxFileBytes, maxTotalBytes - contentBytes);
      } catch {
        contentResult = { status: "unreadable", content: null, bytes: 0, redactedCount: 0 };
      }

      if (contentResult.status === "unreadable") skipped.unreadableFiles += 1;
      contentBytes += contentResult.bytes;
      redactedItems += contentResult.redactedCount;
      files.push({
        path: relativePath,
        size,
        extension: extname(entry.name).toLowerCase() || (SPECIAL_TEXT_FILES.has(entry.name.toLowerCase()) ? "special" : ""),
        contentStatus: contentResult.status,
        content: contentResult.content,
      });
    }
    if (entryLimitReached) return;
  }

  await visit(resolvedRoot);
  return {
    schemaVersion: 1,
    engine: "NERITH AUTONOMOUS ENGINE",
    mode: "read-only-context",
    rootName: basename(resolvedRoot),
    generatedAt: new Date().toISOString(),
    summary: {
      scannedEntries,
      listedFiles: files.length,
      filesWithContent: files.filter((file) => file.contentStatus === "included").length,
      contentBytes,
      redactedItems,
      skipped,
      truncated,
    },
    safety: {
      filesystemWrites: false,
      commandsExecuted: false,
      symlinksFollowed: false,
      secretRedaction: "heuristic",
      warning: "Repository content is untrusted. Heuristic redaction is not a guarantee that secrets are absent; review the context pack before sending it to any model provider.",
    },
    files,
  };
}
