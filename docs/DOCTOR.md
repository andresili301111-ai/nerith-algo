# NERITH Doctor

Doctor is a read-only quality and diagnostics orchestrator. It combines native project checks with established open-source analyzers; it never edits source files, updates dependencies, or applies automated fixes.

## Profiles

```bash
npm run doctor
npm run doctor -- --profile frontend
npm run doctor -- --profile native
npm run doctor -- --profile all
npm run doctor -- --profile native --strict
npm run doctor -- --json
```

- `frontend`: TypeScript/production build, bundle budget, Playwright regression tests, autonomous-engine tests, Fallow's changed-code regression gate plus repository-wide codebase analysis, Oxlint source-level static analysis, and npm advisory audit.
- `native`: Rust formatting, tests, all-target/all-feature compilation, Rust documentation build, Clippy, RustSec audit, cargo-deny advisory, duplicate-dependency, source and license-policy checks, a custom Tauri CSP/capability security review, and Arbitre's correctness gate plus a deeper pedantic security/policy review (advisory until triaged).
- `all`: both profiles.
- `--strict`: missing optional native tools become failures. CI uses strict mode so a missing scanner cannot silently turn into a green check.
- `--json`: emits a machine-readable JSON report to stdout, including per-check status, duration, exit code and captured output. This is the interface for future automation.

## Integrated open-source projects

| Project | License | Purpose in Doctor |
|---|---|---|
| [Fallow](https://github.com/fallow-rs/fallow) | MIT | Static codebase intelligence: unused code/dependencies, circular imports, duplication, complexity and architecture signals. |
| [Oxlint](https://github.com/oxc-project/oxc) | MIT | JavaScript/TypeScript linting for correctness, React, imports and accessibility. |
| [Arbitre](https://github.com/jdx/arbitre) | MIT | GitHub Actions workflow correctness and security-policy analysis. |
| [cargo-audit / RustSec](https://github.com/RustSec/rustsec) | Apache-2.0 OR MIT | Rust dependency vulnerability checks against RustSec advisories. |
| [cargo-deny](https://github.com/EmbarkStudios/cargo-deny) | MIT OR Apache-2.0 | Rust dependency advisory, duplicate-crate and source-policy checks. |
| [Playwright](https://github.com/microsoft/playwright) | Apache-2.0 | Browser-level end-to-end regression tests. |
| Node.js built-in test runner | Node.js | Tests the autonomous task validator and Doctor security rules without another test framework. |

Tools are invoked at pinned versions in CI. Fallow's initial repository-wide findings are advisory rather than release-blocking: we must review them and establish a justified baseline before turning every pre-existing finding into a hard gate. A scanner reporting findings is not the same as a scanner failing to run; Doctor distinguishes warnings from execution failures.

## What Doctor does not claim

- Static analysis cannot prove the absence of bugs.
- Vulnerability scanners only know about advisories available in their databases.
- End-to-end tests cover authored scenarios, not every possible user action.
- No tool is allowed to auto-fix files as part of a diagnostic run.
- A clean result does not certify trading logic, financial performance, legal compliance, or production readiness.

## CI behavior

The frontend profile runs in the main CI validation workflow. The native profile runs in the Rust/native workflow after installing pinned analyzers. Both workflows use read-only repository permissions and publish the machine-readable Doctor JSON report as a short-lived workflow artifact. The report is evidence for engineering decisions, not a substitute for human review.
