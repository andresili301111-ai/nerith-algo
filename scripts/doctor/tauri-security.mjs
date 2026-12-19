#!/usr/bin/env node
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const dangerousPermission = /^(shell|fs|filesystem|process|http|updater|sql|os|notification|clipboard-manager):/i;

export function inspectTauriSecurity(config, capabilityFiles) {
  const findings = [];
  const csp = config?.app?.security?.csp;

  if (typeof csp !== "string" || csp.trim().length === 0) {
    findings.push({ severity: "error", code: "csp-missing", message: "Tauri Content Security Policy is missing." });
  } else {
    const directives = new Map(
      csp.split(";").map((part) => {
        const [name, ...values] = part.trim().split(/\s+/);
        return [name?.toLowerCase(), values];
      }).filter(([name]) => name)
    );

    if (!directives.has("default-src")) {
      findings.push({ severity: "warning", code: "csp-default-src-missing", message: "CSP has no default-src fallback directive." });
    }
    if (!directives.has("script-src") && !directives.has("default-src")) {
      findings.push({ severity: "warning", code: "csp-script-src-missing", message: "CSP does not explicitly constrain script sources." });
    }
    if (!directives.has("object-src") || !directives.get("object-src").includes("'none'")) {
      findings.push({ severity: "warning", code: "csp-object-src", message: "CSP should explicitly set object-src 'none'." });
    }
    if (/\bunsafe-eval\b/i.test(csp)) {
      findings.push({ severity: "error", code: "csp-unsafe-eval", message: "CSP enables unsafe-eval." });
    }
    if (csp.split(";").some((part) => part.trim().split(/\s+/).slice(1).some((source) => source.includes("*")))) {
      findings.push({ severity: "error", code: "csp-wildcard", message: "CSP contains a wildcard source." });
    }
  }

  if (!Array.isArray(capabilityFiles) || capabilityFiles.length === 0) {
    findings.push({ severity: "error", code: "capabilities-missing", message: "No Tauri capability files were found." });
  } else {
    for (const { path, value } of capabilityFiles) {
      if (!Array.isArray(value?.windows) || value.windows.length === 0) {
        findings.push({ severity: "error", code: "capability-window-scope", message: path + " must scope permissions to at least one window." });
      }
      if (!Array.isArray(value?.permissions)) {
        findings.push({ severity: "error", code: "capability-permissions", message: path + " must declare a permissions array." });
        continue;
      }
      for (const permission of value.permissions) {
        if (typeof permission !== "string" || permission.includes("*")) {
          findings.push({ severity: "error", code: "capability-wildcard", message: path + " contains a wildcard or invalid permission." });
        } else if (dangerousPermission.test(permission)) {
          findings.push({ severity: "error", code: "capability-dangerous-permission", message: path + " grants sensitive permission " + permission + "." });
        }
      }
    }
  }

  return findings;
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
  for (const finding of findings) {
    console.log(finding.severity.toUpperCase() + " [" + finding.code + "] " + finding.message);
  }
  const errors = findings.filter((finding) => finding.severity === "error");
  console.log("Findings: " + findings.length + " · Errors: " + errors.length);
  if (errors.length > 0) process.exitCode = 2;
  else process.exitCode = 10;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error("Tauri security review could not complete:", error);
    process.exitCode = 2;
  });
}
