# AI Workflow Live Gate Flow

Cursor / VS Code extension that visualizes **live gate progress** for `workflow-orchestrator` sessions.

**v0.3.7 — flow log SoT + execution badges + Attack-chain flow graph**:

| Path | Behavior |
|------|----------|
| **Read** (select / hydrate / Refresh) | Restore from `{storageUri}/flow-logs/{session_id}.jsonl` only. No workspace-file detect fallback. |
| **Write** (extension watcher) | While a session is selected, watch reports / artifacts / turns → session-scoped orchestrator detect → `appendIfChanged`. |
| **Unselected / Reset** | Empty initial state. GOTCHAS / maintenance-docs are **not** watched or detected. |
| **Skills** (workflow-orchestrator etc.) | Run as usual; they do **not** write flow logs. |

- **Session** dropdown — sessions from `.cursor/.session/{session_id}.json`. Unselected = empty. Explicit selection restores that session’s flow log (or empty if no log yet).
- **Flow logs** — under workspace `ExtensionContext.storageUri`. Live progress is appended only by this extension’s watcher.
- **Bootstrap** — if log is empty and `{session_id}.turns.jsonl` mentions `/workflow-orchestrator`, a Step ① snapshot is appended once (until reports appear).
- **Progress vs Execution** — `gateStates` (phase estimate) vs `gateExecution` badges (`DONE` / `SKIP` / `INFER` / …). Phase bulk-done without artifact evidence shows as **INFER**.
- **Flow graph** — SVG overlay: base / done (green) / infer (yellow dashed) / active (orange) edges; vertical within phase, orthogonal between phases.

## Prerequisites (consumer workspace)

| Purpose | Default path |
|---------|----------------|
| Orchestrator campaigns | `docs/agent-tasks/reports/*.md` (exclude `archives/`) |
| Campaign artifacts | `.cursor/.artifacts/*--*.md` (envelopes + `step1-normalize` / `step1-depth-triage` evidence) |
| Session state | `.cursor/.session/{session_id}.json` |
| Session turns (bootstrap) | `.cursor/.session/{session_id}.turns.jsonl` |
| Session tracker | `.cursor/.tracking/tracker-{session_id}.md` |

## Install (local VSIX)

From the tool repository root:

```bash
make build-live-gate-flow-vsix
```

This builds the extension and packages `live-gate-flow/live-gate-flow-<version>.vsix`. For compile only, use `make build-live-gate-flow`.

In Cursor / VS Code: **Extensions → … → Install from VSIX…** and select the generated `.vsix`.

If a previous polluted flow log (e.g. mistaken `gotchas` entries) remains, delete that session’s `{session_id}.jsonl` via **Open Flow Log Folder**, or clear selection and re-select after deleting the file.

## Develop (F5)

1. Open the **tool repository root** (`agentic-workflow-tools`) as the workspace.
2. `make build-live-gate-flow`
3. Run launch config **Run Extension** (opens Extension Development Host).
4. In the Extension Host window, open a consumer workspace that has the skill kit, then run command **AI Workflow: Open Live Gate Flow**.

## Commands

| Command | ID |
|---------|-----|
| Open Live Gate Flow | `workflowProgress.open` |
| Reload Flow Log | `workflowProgress.refresh` |
| Clear Session Selection | `workflowProgress.reset` |
| Open Flow Log Folder | `workflowProgress.openFlowLogFolder` |

## Settings

| Key | Default |
|-----|---------|
| `workflowProgress.reportsGlob` | `docs/agent-tasks/reports/*.md` |
| `workflowProgress.artifactsGlob` | `.cursor/.artifacts/*--*.md` |
| `workflowProgress.sessionDir` | `.cursor/.session` |
| `workflowProgress.trackingDir` | `.cursor/.tracking` |

## Architecture

```
Read:  select/hydrate/refresh → FlowLogStore.read → Webview
Write: SkillKitWatcher → detectOrchestratorProgress → appendIfChanged → emit from log
```

- **Extension Host**: watcher (write) + `GateStateStore` (read SoT = flow log) → Webview `postMessage`
- **Webview**: Session select / exec badges / Attack-chain SVG flow / stream
- **Flow logs**: `{storageUri}/flow-logs/{session_id}.jsonl` (max 500 lines / session, deduped on change; fingerprint includes `gateExecution`)
- **Catalogs**: skill Step Gate Matrix / Phase definitions in `src/catalogs.ts` (gotchas/mdocs catalogs remain for UI labels only; detect never reaches them)
- **Execution evidence**: `src/gateExecution.ts` maps artifacts such as `{slug}--step1-normalize.md` → gate `ga` DONE

## Limits (v0.3)

- Does **not** auto-detect from GOTCHAS.md or maintenance-docs queues
- Does **not** subscribe to Cursor Hook stdout
- Does **not** poll `workflow-gate.sh`
- Does **not** auto-follow the active Cursor chat session (manual Session dropdown)
- Gate lighting is **inferred** from reports / envelopes (best-effort) on the write path only
- Existing polluted jsonl files are **not** auto-migrated — delete manually if needed
- Not published to Marketplace

## Package layout

This package lives under `live-gate-flow/` in the tools repository. Commit sources only (`src/`, `media/`, `package.json`, …). Do not commit `node_modules/` or `out/` (ignored at the repo root). Do not commit into consumer application repositories.
