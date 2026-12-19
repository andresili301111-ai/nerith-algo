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
  const withoutPrivateKeys = source.replace(PRIVATE_KEY_BLOCK, () => {
    redactedCount += 1;
    return "[REDACTED PRIVATE KEY BLOCK]";
  });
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

function emptyContentResult(status) {
  return { status, content: null, bytes: 0, redactedCount: 0 };
}

function fileSizeStatus(size, maxFileBytes, remainingBytes) {
  if (size > maxFileBytes) return "too_large";
  if (size > remainingBytes) return "budget_exhausted";
  return null;
}

async function readBoundedBuffer(handle, maxFileBytes, remainingBytes) {
  const readLimit = Math.min(maxFileBytes, remainingBytes) + 1;
  const buffer = Buffer.alloc(readLimit);
  let bytesRead = 0;
  while (bytesRead < readLimit) {
    const result = await handle.read(buffer, bytesRead, readLimit - bytesRead, bytesRead);
    if (result.bytesRead === 0) break;
    bytesRead += result.bytesRead;
  }
  const status = fileSizeStatus(bytesRead, maxFileBytes, remainingBytes);
  return status
    ? { status, buffer: null }
    : { status: "ok", buffer: buffer.subarray(0, bytesRead) };
}

function decodeTextBuffer(buffer) {
  if (buffer.includes(0)) return null;
  const source = buffer.toString("utf8");
  return source.includes("\\uFFFD") ? null : source;
}

function createIncludedContentResult(source, maxFileBytes, remainingBytes) {
  const redacted = redactContent(source);
  const bytes = Buffer.byteLength(redacted.content, "utf8");
  const status = fileSizeStatus(bytes, maxFileBytes, remainingBytes);
  return status
    ? emptyContentResult(status)
    : {
        status: "included",
        content: redacted.content,
        bytes,
        redactedCount: redacted.redactedCount,
      };
}

async function readTextFile(root, absolutePath, maxFileBytes, remainingBytes) {
  const before = await lstat(absolutePath);
  if (!before.isFile() || before.isSymbolicLink()) return emptyContentResult("unreadable");
  const initialStatus = fileSizeStatus(before.size, maxFileBytes, remainingBytes);
  if (initialStatus) return emptyContentResult(initialStatus);

  const resolved = await realpath(absolutePath);
  if (!isWithinRoot(root, resolved)) return emptyContentResult("unreadable");

  const handle = await open(absolutePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const current = await handle.stat();
    const afterOpen = await lstat(absolutePath);
    if (
      !current.isFile() ||
      !afterOpen.isFile() ||
      afterOpen.isSymbolicLink() ||
      current.dev !== afterOpen.dev ||
      current.ino !== afterOpen.ino
    ) {
      return emptyContentResult("unreadable");
    }
    const currentStatus = fileSizeStatus(current.size, maxFileBytes, remainingBytes);
    if (currentStatus) return emptyContentResult(currentStatus);

    const readResult = await readBoundedBuffer(handle, maxFileBytes, remainingBytes);
    if (readResult.status !== "ok") return emptyContentResult(readResult.status);
    const source = decodeTextBuffer(readResult.buffer);
    if (source === null) return emptyContentResult("binary");
    return createIncludedContentResult(source, maxFileBytes, remainingBytes);
  } finally {
    await handle.close();
  }
}

function createInventoryState() {
  return {
    files: [],
    skipped: {
      ignoredDirectories: 0,
      symlinks: 0,
      sensitivePaths: 0,
      unsupportedFiles: 0,
      unreadableFiles: 0,
      unreadableDirectories: 0,
    },
    contentBytes: 0,
    redactedItems: 0,
    scannedEntries: 0,
    truncated: false,
    stopTraversal: false,
  };
}

async function readDirectoryEntries(directory, state, maxEntries) {
  const entries = [];
  let limitReached = false;
  try {
    const directoryHandle = await opendir(directory);
    for await (const entry of directoryHandle) {
      state.scannedEntries += 1;
      if (state.scannedEntries > maxEntries) {
        state.truncated = true;
        limitReached = true;
        break;
      }
      entries.push(entry);
    }
  } catch {
    state.skipped.unreadableDirectories += 1;
    return { entries: [], limitReached: false };
  }
  entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  return { entries, limitReached };
}

async function addFileToInventory(entry, absolutePath, relativePath, state, limits) {
  if (isSensitivePath(relativePath) || SECRET_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
    state.skipped.sensitivePaths += 1;
    return;
  }
  if (!isTextFile(entry.name)) {
    state.skipped.unsupportedFiles += 1;
    return;
  }
  if (state.files.length >= limits.maxFiles) {
    state.truncated = true;
    state.stopTraversal = true;
    return;
  }

  let size = 0;
  let contentResult = { status: "unsupported", content: null, bytes: 0, redactedCount: 0 };
  try {
    const info = await lstat(absolutePath);
    if (!info.isFile() || info.isSymbolicLink()) {
      state.skipped.symlinks += 1;
      return;
    }
    size = info.size;
    contentResult = await readTextFile(
      limits.root,
      absolutePath,
      limits.maxFileBytes,
      limits.maxTotalBytes - state.contentBytes,
    );
  } catch {
    contentResult = { status: "unreadable", content: null, bytes: 0, redactedCount: 0 };
  }

  if (contentResult.status === "unreadable") state.skipped.unreadableFiles += 1;
  state.contentBytes += contentResult.bytes;
  state.redactedItems += contentResult.redactedCount;
  state.files.push({
    path: relativePath,
    size,
    extension: extname(entry.name).toLowerCase() || (SPECIAL_TEXT_FILES.has(entry.name.toLowerCase()) ? "special" : ""),
    contentStatus: contentResult.status,
    content: contentResult.content,
  });
}

async function processDirectoryEntry(entry, absolutePath, relativePath, depth, state, limits) {
  if (entry.isSymbolicLink()) {
    state.skipped.symlinks += 1;
    return;
  }
  if (entry.isDirectory()) {
    if (IGNORED_DIRECTORIES.has(entry.name.toLowerCase())) {
      state.skipped.ignoredDirectories += 1;
      return;
    }
    if (isSensitivePath(relativePath)) {
      state.skipped.sensitivePaths += 1;
      return;
    }
    await visitDirectory(absolutePath, relativePath, depth + 1, state, limits);
    return;
  }
  if (entry.isFile()) {
    await addFileToInventory(entry, absolutePath, relativePath, state, limits);
  }
}

async function visitDirectory(directory, relativeDirectory, depth, state, limits) {
  if (state.stopTraversal) return;
  if (depth > limits.maxDepth) {
    state.truncated = true;
    state.stopTraversal = true;
    return;
  }

  const listing = await readDirectoryEntries(directory, state, limits.maxEntries);
  for (const entry of listing.entries) {
    const relativePath = relativeDirectory ? relativeDirectory + "/" + entry.name : entry.name;
    await processDirectoryEntry(entry, join(directory, entry.name), relativePath, depth, state, limits);
    if (state.stopTraversal) return;
  }
  if (listing.limitReached) {
    state.truncated = true;
    state.stopTraversal = true;
  }
}

/**
 * Builds a bounded, read-only repository context pack.
 * Repository files and their contents are untrusted input. Heuristic redaction
 * reduces accidental secret exposure but is not a guarantee that secrets are absent.
 */
export async function createRepositoryInventory(root = process.cwd(), options = {}) {
  const limits = {
    maxFiles: validateLimit(options.maxFiles ?? 1000, "maxFiles", 5000),
    maxFileBytes: validateLimit(options.maxFileBytes ?? 96 * 1024, "maxFileBytes", 1024 * 1024),
    maxTotalBytes: validateLimit(options.maxTotalBytes ?? 512 * 1024, "maxTotalBytes", 5 * 1024 * 1024),
    maxEntries: validateLimit(options.maxEntries ?? 20000, "maxEntries", 100000),
    maxDepth: validateLimit(options.maxDepth ?? 24, "maxDepth", 64),
  };
  if (typeof root !== "string" || root.length === 0) throw new TypeError("Repository root must be a non-empty path.");

  const resolvedRoot = await realpath(root);
  const rootInfo = await lstat(resolvedRoot);
  if (!rootInfo.isDirectory()) throw new TypeError("Repository root must be a directory.");

  const state = createInventoryState();
  limits.root = resolvedRoot;
  await visitDirectory(resolvedRoot, "", 0, state, limits);

  return {
    schemaVersion: 1,
    engine: "NERITH AUTONOMOUS ENGINE",
    mode: "read-only-context",
    rootName: basename(resolvedRoot),
    generatedAt: new Date().toISOString(),
    summary: {
      scannedEntries: state.scannedEntries,
      listedFiles: state.files.length,
      filesWithContent: state.files.filter((file) => file.contentStatus === "included").length,
      contentBytes: state.contentBytes,
      redactedItems: state.redactedItems,
      skipped: state.skipped,
      truncated: state.truncated,
    },
    safety: {
      filesystemWrites: false,
      commandsExecuted: false,
      symlinksFollowed: false,
      secretRedaction: "heuristic",
      warning: "Repository content is untrusted. Heuristic redaction is not a guarantee that secrets are absent; review the context pack before sending it to any model provider.",
    },
    files: state.files,
  };
}
