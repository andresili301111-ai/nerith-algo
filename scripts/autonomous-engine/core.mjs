const TASK_ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
const STATUSES = new Set(["queued", "in_progress", "blocked", "done", "failed"]);
const RISKS = new Set(["low", "medium", "high"]);
const TASK_KEYS = new Set(["schemaVersion", "id", "objective", "allowedPaths", "forbiddenPaths", "acceptanceCriteria", "riskLevel", "maxAttempts", "attemptCount", "status"]);
const QUEUE_KEYS = new Set(["schemaVersion", "tasks"]);
const PROTECTED_SEGMENTS = new Set([".git", ".github", "node_modules", "secrets"]);

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasOnlyKeys(value, allowed) {
  return Object.keys(value).every((key) => allowed.has(key));
}

function normalizePath(value) {
  return value.toLowerCase();
}

function overlapsPath(left, right) {
  const a = normalizePath(left);
  const b = normalizePath(right);
  return a === b || a.startsWith(b + "/") || b.startsWith(a + "/");
}

function includesProtectedSegment(value) {
  return value.split("/").some((part) => {
    const segment = normalizePath(part);
    return PROTECTED_SEGMENTS.has(segment) || segment === ".env" || segment.startsWith(".env.");
  });
}

function isSafeRelativePath(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 240) return false;
  if (value.includes("\\") || value.startsWith("/") || /^[a-zA-Z]:/.test(value)) return false;
  return value.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

function validateTaskSchema(task, errors) {
  if (!hasOnlyKeys(task, TASK_KEYS)) errors.push("Task contains unsupported properties.");
  if (task.schemaVersion !== 1) errors.push("schemaVersion must equal 1.");
}

function validateTaskIdentityFields(task, errors) {
  if (typeof task.id !== "string" || !TASK_ID.test(task.id)) errors.push("id must be a 3–64 character lowercase slug.");
  if (typeof task.objective !== "string" || task.objective.trim().length < 12 || task.objective.length > 2000) {
    errors.push("objective must contain 12–2000 characters.");
  }
}

function validateTaskIdentity(task, errors) {
  validateTaskSchema(task, errors);
  validateTaskIdentityFields(task, errors);
}

function hasOverlappingPaths(allowedPaths, forbiddenPaths) {
  return allowedPaths.some((allowed) =>
    forbiddenPaths.some((forbidden) => overlapsPath(allowed, forbidden))
  );
}

function validateAllowedPaths(task, errors) {
  const valid = Array.isArray(task.allowedPaths) &&
    task.allowedPaths.length > 0 &&
    task.allowedPaths.every(isSafeRelativePath);
  if (!valid) errors.push("allowedPaths must contain one or more safe POSIX relative paths.");
  if (Array.isArray(task.allowedPaths) && task.allowedPaths.some(includesProtectedSegment)) {
    errors.push("allowedPaths must not include protected repository paths.");
  }
}

function validateForbiddenPaths(task, errors) {
  const valid = Array.isArray(task.forbiddenPaths) &&
    task.forbiddenPaths.every(isSafeRelativePath);
  if (!valid) errors.push("forbiddenPaths must be an array of safe POSIX relative paths.");
}

function validatePathOverlap(task, errors) {
  if (Array.isArray(task.allowedPaths) && Array.isArray(task.forbiddenPaths) &&
      hasOverlappingPaths(task.allowedPaths, task.forbiddenPaths)) {
    errors.push("allowedPaths must not overlap forbiddenPaths.");
  }
}

function validateTaskPaths(task, errors) {
  validateAllowedPaths(task, errors);
  validateForbiddenPaths(task, errors);
  validatePathOverlap(task, errors);
}

function validateTaskCriteria(task, errors) {
  const validCriteria = Array.isArray(task.acceptanceCriteria) &&
    task.acceptanceCriteria.length > 0 &&
    task.acceptanceCriteria.every((item) =>
      typeof item === "string" && item.trim().length >= 5 && item.length <= 500
    );
  if (!validCriteria) errors.push("acceptanceCriteria must contain non-empty, bounded strings.");
}

function validateAttemptBounds(task, errors) {
  if (!Number.isInteger(task.maxAttempts) || task.maxAttempts < 1 || task.maxAttempts > 3) {
    errors.push("maxAttempts must be an integer from 1 to 3.");
  }
  if (!Number.isInteger(task.attemptCount) || task.attemptCount < 0 || task.attemptCount > 3) {
    errors.push("attemptCount must be an integer from 0 to 3.");
  }
  if (task.attemptCount > task.maxAttempts) errors.push("attemptCount cannot exceed maxAttempts.");
}

function validateTaskLimits(task, errors) {
  if (!RISKS.has(task.riskLevel)) errors.push("riskLevel must be low, medium, or high.");
  if (!STATUSES.has(task.status)) errors.push("status is not supported.");
  validateAttemptBounds(task, errors);
}

export function validateTask(task) {
  if (!isRecord(task)) return { valid: false, errors: ["Task must be an object."] };

  const errors = [];
  validateTaskIdentity(task, errors);
  validateTaskPaths(task, errors);
  validateTaskCriteria(task, errors);
  validateTaskLimits(task, errors);

  return { valid: errors.length === 0, errors };
}

export function validateQueue(queue) {
  if (!isRecord(queue) || !hasOnlyKeys(queue, QUEUE_KEYS) || queue.schemaVersion !== 1 || !Array.isArray(queue.tasks)) {
    return { valid: false, errors: ["Queue must contain only schemaVersion 1 and a tasks array."], tasks: [] };
  }

  const errors = [];
  const ids = new Set();
  for (const [index, task] of queue.tasks.entries()) {
    const result = validateTask(task);
    for (const error of result.errors) errors.push(`tasks[${index}]: ${error}`);
    if (typeof task?.id === "string") {
      if (ids.has(task.id)) errors.push(`tasks[${index}]: duplicate task id "${task.id}".`);
      ids.add(task.id);
    }
  }
  return { valid: errors.length === 0, errors, tasks: queue.tasks };
}

export function selectNextTask(queue) {
  const validation = validateQueue(queue);
  if (!validation.valid) {
    return { ok: false, task: null, errors: validation.errors, reason: "invalid_queue" };
  }

  const task = validation.tasks.find((candidate) =>
    candidate.status === "queued" && candidate.attemptCount < candidate.maxAttempts
  );
  return task
    ? { ok: true, task, errors: [], reason: "task_selected" }
    : { ok: true, task: null, errors: [], reason: "queue_empty" };
}

export function createDryRunReport(queue, now = new Date()) {
  const selection = selectNextTask(queue);
  return {
    engine: "NERITH AUTONOMOUS ENGINE",
    engineVersion: "0.1.1",
    mode: "dry-run",
    timestamp: now.toISOString(),
    queueValid: selection.ok,
    selectedTaskId: selection.task?.id ?? null,
    reason: selection.reason,
    errors: selection.errors,
    sideEffects: false,
  };
}
