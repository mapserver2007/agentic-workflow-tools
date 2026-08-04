# Workflow Progress — Live Gate Flow

Cursor / VS Code extension that visualizes **live gate progress** for workspaces using the Agent skill kit:

- `workflow-orchestrator`
- `maintenance-docs-workflow`
- `maintenance-gotchas-workflow`

No manual workflow tabs. The LIVE GATE FLOW panel stays empty until a running workflow is detected from skill-kit artifacts.

## Prerequisites (consumer workspace)

The opened workspace should follow skill-kit layout (relative to workspace root):

| Purpose | Default path |
|---------|----------------|
| Orchestrator campaigns | `docs/agent-tasks/reports/*.md` (exclude `archives/`) |
| Step envelopes | `.cursor/.artifacts/*--step*.md` |
| Docs maintenance queue | `docs/agent-tasks/maintenance-docs/*.md` |
| Gotchas | `docs/GOTCHAS.md` |

Detection priority: **mdocs → orchestrator → gotchas → empty**.

## Install (local VSIX)

From the tool repository root:

```bash
make install-live-gate-flow
```

This runs `npm install`, `npm run compile`, and packages a `.vsix` under `live-gate-flow/`.

In Cursor / VS Code: **Extensions → … → Install from VSIX…** and select the generated `.vsix`.

## Develop (F5)

1. Open the **tool repository root** (`agentic-workflow-tools`) as the workspace.
2. `make install-live-gate-flow` (or `cd live-gate-flow && npm install && npm run compile` if you only need a build).
3. Run launch config **Run Extension** (opens Extension Development Host).
4. In the Extension Host window, open a consumer workspace that has the skill kit, then run command **Workflow Progress: Open Live Gate Flow**.

## Commands

| Command | ID |
|---------|-----|
| Open Live Gate Flow | `workflowProgress.open` |
| Refresh detection | `workflowProgress.refresh` |
| Reset (clear chain) | `workflowProgress.reset` |

## Settings

| Key | Default |
|-----|---------|
| `workflowProgress.reportsGlob` | `docs/agent-tasks/reports/*.md` |
| `workflowProgress.artifactsGlob` | `.cursor/.artifacts/*--step*.md` |
| `workflowProgress.maintenanceDocsGlob` | `docs/agent-tasks/maintenance-docs/*.md` |
| `workflowProgress.gotchasPath` | `docs/GOTCHAS.md` |

## Architecture

- **Extension Host**: `FileSystemWatcher` + detector → `GateStateStore` → Webview `postMessage`
- **Webview**: renders stats / NEXT ACTION|AI PROCESSING / LIVE GATE FLOW / stream
- **Catalogs**: skill Step Gate Matrix / Phase definitions bundled in `src/catalogs.ts` (no consumer domain terms)

```
Host (detect/watcher/state) --state--> Webview (chain + stream)
```

## Limits (v1)

- Does **not** subscribe to Cursor Hook stdout
- Does **not** poll `workflow-gate.sh`
- Gate lighting is **inferred** from reports / envelopes / queue front matter (best-effort)
- Not published to Marketplace

## Package layout

This package lives under `live-gate-flow/` in the tools repository. Commit sources only (`src/`, `media/`, `package.json`, …). Do not commit `node_modules/` or `out/` (ignored at the repo root). Do not commit into consumer application repositories.
