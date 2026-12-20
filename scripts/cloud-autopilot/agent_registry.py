"""Specialist role registry for the NERITH multi-agent engineering system.

This registry defines responsibilities and guardrails. It does not itself spawn
independent model sessions; the coordinator runtime must explicitly dispatch roles.
"""
from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class AgentRole:
    id: str
    name: str
    mission: str
    owns: tuple[str, ...]
    may_change: tuple[str, ...]
    must_coordinate_with: tuple[str, ...]
    acceptance: tuple[str, ...]


AGENT_ROLES: tuple[AgentRole, ...] = (
    AgentRole("product", "Product & Requirements", "Turn product goals into measurable user workflows and acceptance criteria.", ("product scope", "user journeys"), ("docs/**",), ("architecture", "design_system", "qa"), ("Every task has a user outcome, non-goals, and measurable acceptance criteria.",)),
    AgentRole("architecture", "Application Architect", "Own module boundaries, dependency direction, contracts, and technical decisions.", ("cross-module architecture",), ("docs/**", "src/**"), ("all implementation agents", "security", "qa", "coordinator"), ("No circular dependencies; decisions and migration risks are documented.",)),
    AgentRole("frontend", "Frontend Application", "Deliver application screens, navigation, and complete React user flows.", ("src/app/**", "src/pages/**"), ("src/app/**", "src/pages/**"), ("design_system", "state_data", "qa"), ("Loading, empty, error, and success states work; existing routes remain intact.",)),
    AgentRole("design_system", "Design System & UX", "Maintain visual tokens, reusable components, interaction consistency, and accessibility.", ("design tokens and shared UI"), ("src/components/**", "src/styles/**", "docs/**"), ("frontend", "ide", "qa"), ("No competing design system; keyboard and focus states are tested.",)),
    AgentRole("ide", "IDE & Editor", "Own Monaco editor integration, editing lifecycle, tabs, diagnostics, and editor ergonomics.", ("editor workspace"), ("src/features/ide/**", "src/components/editor/**"), ("project_explorer", "terminal", "persistence", "qa"), ("Open/edit/save/reopen flows preserve content and report actionable errors.",)),
    AgentRole("project_explorer", "Project Explorer & Files", "Own project tree, file operations, search, workspace boundaries, and file safety.", ("project and file explorer"), ("src/features/projects/**", "src/features/files/**"), ("ide", "persistence", "security", "qa"), ("Path traversal and destructive operations are guarded; file changes are recoverable.",)),
    AgentRole("terminal", "Terminal & Tooling", "Own terminal UI, PTY lifecycle, process output, cancellation, and resource cleanup.", ("terminal and process lifecycle"), ("src/features/terminal/**", "src-tauri/src/**"), ("ide", "rust_tauri", "security", "qa"), ("Processes can start, stream, terminate, and clean up without leaked sessions.",)),
    AgentRole("backtesting", "Backtesting Engine", "Own deterministic strategy simulation, fills, fees, slippage, and performance calculations.", ("backtesting core"), ("src/features/backtesting/**", "src/core/trading/**"), ("analytics", "market_data", "qa"), ("Calculations are deterministic, edge cases are covered, and assumptions are explicit.",)),
    AgentRole("analytics", "Trading Analytics", "Own equity, drawdown, risk, trade statistics, exports, and analytical presentation.", ("analytics and reports"), ("src/features/analytics/**", "src/features/backtesting/**"), ("backtesting", "design_system", "qa"), ("Metrics reconcile against independently calculated fixtures and label limitations.",)),
    AgentRole("strategy_builder", "Visual Strategy Builder", "Own graph editing, node contracts, validation, serialization, and strategy authoring UX.", ("visual strategy builder"), ("src/features/strategy-builder/**", "src/features/visual-builder/**"), ("backtesting", "frontend", "architecture", "qa"), ("Graphs serialize safely; invalid graphs produce clear diagnostics; no fake execution.",)),
    AgentRole("market_data", "Market Data & Charts", "Own public market data adapters, normalization, caching, charting, and data quality.", ("market data and charts"), ("src/features/market-data/**", "src/features/charts/**"), ("backtesting", "exchange_readonly", "security", "qa"), ("Data source, timeframe, gaps, timestamps, and stale-data state are visible.",)),
    AgentRole("exchange_readonly", "Exchange Read-only Integrations", "Own public/read-only exchange connectivity and safe adapter boundaries.", ("read-only exchange adapters"), ("src/features/exchanges/**", "src/core/market-data/**"), ("market_data", "security", "legal_scope", "qa"), ("No private trading permissions or order placement; credentials are never logged.",)),
    AgentRole("rust_tauri", "Rust & Tauri Platform", "Own native commands, IPC contracts, desktop lifecycle, and cross-platform behavior.", ("Rust and Tauri backend"), ("src-tauri/**"), ("terminal", "security", "architecture", "qa"), ("IPC inputs are validated; native builds and platform-specific behavior are checked.",)),
    AgentRole("state_data", "Application State & Data Flow", "Own Zustand stores, domain state boundaries, selectors, and synchronization contracts.", ("global application state"), ("src/store/**", "src/state/**"), ("frontend", "persistence", "architecture", "qa"), ("State transitions are predictable and tested; no duplicated source of truth.",)),
    AgentRole("persistence", "Persistence & Workspace Storage", "Own local persistence, schema evolution, import/export, backups, and recovery.", ("local persistence"), ("src/core/storage/**", "src/features/persistence/**"), ("state_data", "ide", "project_explorer", "security", "qa"), ("Migrations are reversible or safely recoverable; corruption and quota errors are handled.",)),
    AgentRole("performance", "Performance & Bundle", "Own profiling, rendering performance, memory, startup, and bundle budgets.", ("performance budgets"), ("src/**", "scripts/**", "docs/**"), ("architecture", "frontend", "ide", "qa"), ("Claims include reproducible measurements; no optimization without a baseline.",)),
    AgentRole("security", "Security & Threat Modeling", "Independently audit trust boundaries, secrets, filesystem access, dependencies, and supply chain.", ("security review across modules",), ("docs/security/**", "tests/security/**"), ("all implementation agents", "rust_tauri", "qa"), ("Threats and mitigations are documented; security tests are not weakened.",)),
    AgentRole("qa", "Quality Engineering", "Design independent tests, regression coverage, failure injection, and release gates.", ("test strategy and quality gates"), ("tests/**", "docs/quality/**"), ("all implementation agents", "security", "coordinator"), ("Tests verify user-visible behavior and failure paths; never alter production code to hide failures.",)),
    AgentRole("research", "Open-source Research & Reuse", "Find mature compatible repositories, inspect licenses and maintenance, and recommend reuse or rejection.", ("third-party research and reuse records"), ("docs/THIRD_PARTY_NOTICES.md", "docs/research/**"), ("architecture", "security", "relevant module owner"), ("Every reuse decision includes license, activity, fit, integration cost, and attribution.",)),
    AgentRole("legal_scope", "Product Safety & Legal Scope", "Flag features that may require licensing, registration, exchange authorization, or regulated advice.", ("product capability boundaries"), ("docs/**"), ("product", "exchange_readonly", "backtesting", "security"), ("Potentially regulated execution, recommendations, or custody remain disabled pending qualified review.",)),
    AgentRole("integration", "Integration & Release Manager", "Integrate isolated work, resolve API conflicts, run full validation, and prepare reviewable PRs.", ("cross-agent integration"), ("src/**", "tests/**", "docs/**"), ("all agents", "qa", "security", "architecture"), ("No overlapping writes without coordination; full required checks pass; no automatic merge.",)),
)

COORDINATOR = AgentRole(
    "coordinator",
    "Chief Engineering Coordinator",
    "Decompose one user command into dependency-aware tasks, assign one owner per task, manage shared contracts, integrate isolated work, resolve cross-agent conflicts, run full validation, and prepare reviewable PRs while stopping unsafe or low-value work.",
    ("global planning, dispatch, integration, and release coordination",),
    ("planning metadata and integration changes after independent review",),
    ("all agents",),
    ("Every task has one accountable owner, dependencies, scope, budget, and acceptance criteria; integration is gated by independent QA/security review and full required checks; no automatic merge.",),
)

ROLE_BY_ID = {role.id: role for role in AGENT_ROLES}


def validate_registry() -> list[str]:
    errors: list[str] = []
    ids = [role.id for role in AGENT_ROLES]
    if len(ids) != len(set(ids)):
        errors.append("duplicate agent id")
    if len(AGENT_ROLES) < 15:
        errors.append("specialist roster unexpectedly small")
    for role in AGENT_ROLES:
        if not role.mission or not role.owns or not role.acceptance:
            errors.append(f"incomplete role definition: {role.id}")
        if role.id in role.must_coordinate_with:
            errors.append(f"agent cannot coordinate with itself: {role.id}")
    if COORDINATOR.id in ROLE_BY_ID:
        errors.append("coordinator must not be duplicated as a specialist")
    return errors
