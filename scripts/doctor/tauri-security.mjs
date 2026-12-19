#!/usr/bin/env node
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const dangerousPermission = /^(shell|fs|filesystem|process|http|updater|sql|os|notification|clipboard-manager):/i;

function finding(severity, code, message) {
  return { severity, code, message };
}

function parseCsp(csp) {
  return new Map(
    csp.split(";").map((part) => {
      const [name, ...values] = part.trim().split(/\s+/);
      return [name?.toLowerCase(), values];
    }).filter(([name]) => name)
  );
}

function inspectCspFallbacks(directives) {
  const findings = [];
  if (!directives.has("default-src")) {
    findings.push(finding("warning", "csp-default-src-missing", "CSP has no default-src fallback directive."));
  }
  if (!directives.has("script-src") && !directives.has("default-src")) {
    findings.push(finding("warning", "csp-script-src-missing", "CSP does not explicitly constrain script sources."));
  }
  if (!directives.has("object-src") || !directives.get("object-src").includes("'none'")) {
    findings.push(finding("warning", "csp-object-src", "CSP should explicitly set object-src 'none'."));
  }
  return findings;
}

function inspectCspExecution(csp) {
  return /\bunsafe-eval\b/i.test(csp)
    ? [finding("error", "csp-unsafe-eval", "CSP enables unsafe-eval.")]
    : [];
}

function inspectCspSources(csp) {
  const hasWildcard = csp.split(";").some((part) =>
    part.trim().split(/\s+/).slice(1).some((source) => source.includes("*"))
  );
  return hasWildcard
    ? [finding("error", "csp-wildcard", "CSP contains a wildcard source.")]
    : [];
}

function inspectCsp(csp) {
  if (typeof csp !== "string" || csp.trim().length === 0) {
    return [finding("error", "csp-missing", "Tauri Content Security Policy is missing.")];
  }
  const directives = parseCsp(csp);
  return [
    ...inspectCspFallbacks(directives),
    ...inspectCspExecution(csp),
    ...inspectCspSources(csp),
  ];
}

function inspectPermission(path, permission) {
  if (typeof permission !== "string" || permission.includes("*")) {
    return [finding("error", "capability-wildcard", path + " contains a wildcard or invalid permission.")];
  }
  if (dangerousPermission.test(permission)) {
    return [finding("error", "capability-dangerous-permission", path + " grants sensitive permission " + permission + ".")];
  }
  return [];
}

function inspectCapability(path, value) {
  const findings = [];
  if (!Array.isArray(value?.windows) || value.windows.length === 0) {
    findings.push(finding("error", "capability-window-scope", path + " must scope permissions to at least one window."));
  }
  if (!Array.isArray(value?.permissions)) {
    findings.push(finding("error", "capability-permissions", path + " must declare a permissions array."));
    return findings;
  }
  return findings.concat(value.permissions.flatMap((permission) => inspectPermission(path, permission)));
}

function inspectCapabilities(capabilityFiles) {
  if (!Array.isArray(capabilityFiles) || capabilityFiles.length === 0) {
    return [finding("error", "capabilities-missing", "No Tauri capability files were found.")];
  }
  return capabilityFiles.flatMap(({ path, value }) => inspectCapability(path, value));
}

export function inspectTauriSecurity(config, capabilityFiles) {
  return [
    ...inspectCsp(config?.app?.security?.csp),
    ...inspectCapabilities(capabilityFiles),
  ];
}

async function main() {
  const configPath = resolve("src-tauri/tauri.conf.json");
  const capabilityDirectory = resolve("src-tauri/capabilities");
  const config = JSON.parse(await readFile(configPath, "utf8"));
  const names = (await readdir(capabilityDirectory)).filter((name) => name.endsWith(".json"));
  const capabilityFiles = await Promise.all(names.map(async (name) => ({
    path: "src-tauri/capabilities/" + name,
    value: JSON.parse(await readFile(resolve(capabilityDirectory, name), "utf8")),
  })));
  const findings = inspectTauriSecurity(config, capabilityFiles);

  console.log("NERITH Tauri security configuration review");
  if (findings.length === 0) {
    console.log("PASS: CSP and capability declarations meet the configured checks.");
    return;
  }
  for (const item of findings) {
    console.log(item.severity.toUpperCase() + " [" + item.code + "] " + item.message);
  }
  const errors = findings.filter((item) => item.severity === "error");
  console.log("Findings: " + findings.length + " · Errors: " + errors.length);
  process.exitCode = errors.length > 0 ? 2 : 10;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error("Tauri security review could not complete:", error);
    process.exitCode = 2;
  });
}
