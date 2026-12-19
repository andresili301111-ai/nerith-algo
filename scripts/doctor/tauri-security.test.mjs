import test from "node:test";
import assert from "node:assert/strict";
import { inspectTauriSecurity } from "./tauri-security.mjs";

const safeConfig = {
  app: {
    security: {
      csp: "default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'self'; style-src 'self'",
    },
  },
};
const safeCapabilities = [{
  path: "src-tauri/capabilities/default.json",
  value: { windows: ["main"], permissions: ["core:default", "opener:default", "dialog:default"] },
}];

test("accepts a restrictive CSP and window-scoped least-privilege capabilities", () => {
  assert.deepEqual(inspectTauriSecurity(safeConfig, safeCapabilities), []);
});

test("reports missing CSP fallback and object restrictions as warnings", () => {
  const config = { app: { security: { csp: "style-src 'self' 'unsafe-inline'" } } };
  const findings = inspectTauriSecurity(config, safeCapabilities);
  assert.ok(findings.some((finding) => finding.code === "csp-default-src-missing"));
  assert.ok(findings.some((finding) => finding.code === "csp-object-src"));
  assert.ok(findings.every((finding) => finding.severity === "warning"));
});

test("rejects unsafe-eval, wildcard sources, and sensitive Tauri permissions", () => {
  const config = {
    app: {
      security: {
        csp: "default-src 'self'; script-src 'self' 'unsafe-eval' https://*.example.com; object-src 'none'",
      },
    },
  };
  const capabilities = [{
    path: "src-tauri/capabilities/default.json",
    value: { windows: ["main"], permissions: ["core:default", "fs:default"] },
  }];
  const findings = inspectTauriSecurity(config, capabilities);
  assert.ok(findings.some((finding) => finding.code === "csp-unsafe-eval" && finding.severity === "error"));
  assert.ok(findings.some((finding) => finding.code === "csp-wildcard" && finding.severity === "error"));
  assert.ok(findings.some((finding) => finding.code === "capability-dangerous-permission" && finding.severity === "error"));
});

test("rejects capabilities that are not scoped to a window", () => {
  const capabilities = [{
    path: "src-tauri/capabilities/default.json",
    value: { permissions: ["core:default"] },
  }];
  assert.ok(inspectTauriSecurity(safeConfig, capabilities).some((finding) => finding.code === "capability-window-scope"));
});
