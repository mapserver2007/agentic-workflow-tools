# AI Workflow Live Gate Flow

Cursor / VS Code extension that visualizes **live gate progress** for `workflow-orchestrator` sessions.

**v0.13.1 — g4v artifact fallback**: `g4v` が shell（verify / step4 バナー）に加え、`--step4.md` の `gate_results`（`G-BUILD/LINT/TEST=PASS` + `G-GEN=PASS|SKIP`、または exit-code 形式 `build/lint/test/gen=0`）でも DONE。Cursor が `exit_code` を渡さない・`output_tail` 切り捨てで開始バナーが消えるケース（BACKLOG-1502）を吸収。Hook / workflow は変更なし。Front matter はハイフン付きネストキー（`G-BUILD`）も保持。

**v0.13.0 — Campaign-centric UI**: Dropdown selects a **campaign** (`reports/{slug}.md`), not a Cursor `session_id`. Related member sessions' progress.jsonl are **merged** (subagent + shell) so work gates like `impl3` stay DONE when Follow lands on a child session. Flow logs key on `{campaignSlug}.jsonl` (one-shot migrate from old session logs). Follow Active promotes to the campaign; transcript actors bind to the primary session.

**v0.12.1 — nested mapping + g4v wrapper**: (1) Front matter fills nested mapping parent keys (`gate_results:` / `gen: 0` → non-empty `gate_results`) while keeping dotted keys, so rec4 no longer misses. (2) `g4v` accepts verify directly **or** `workflow-gate.sh step4` with `=== quality-gate verify ===` (FAIL banner still fails). (3) Banner contracts prefer pass/fail banners over wrapper `exit≠0`.

**v0.12.0 — gate evidence defects**: (1) anyOf/allOf verdicts aggregate **direct child verdicts only** (g4e no longer PASS from an inner step3 leaf). (2) Subagent attribution prefers role declarations (`Step③ 実装` …) and, for artifact paths, the **highest step**. (3) Front matter keeps YAML block lists (`changed_files:` / `- path`) so rec3/rec4 keys are non-empty. (4) `shellCommandKey` / `gatesForCommand` match only when the script is a segment **leading token** (quoted mentions ignored).

**v0.11.0 — DONE latch (flow log)**: within the same session flow log and same `campaignSlug`, once a gate reaches `done`, later detect snapshots keep DONE even if Step① artifacts were deleted (Advisory). Live `fail` still overrides. Empty/`—` campaign does not latch. Chain execution badges only — drawer GATE rows stay live.

**v0.10.0 — Work-gate visibility**: catalog adds `investigate`（調査作業）, `deep`（多角分析）, `impl3`（実装作業）, `test4`（テスト作業） separate from result-save gates (`gc` / `rec3` / `rec4`). New `subagentRun` evidence contract marks DONE only on successful `subagent_stop` (deep needs A/B ×2). Failed stops → FAIL; start-only → PROGRESS. `--step1/3/4.md` Subagent attribution maps to work gates. deep is SKIP when `analysis_depth !== deep`. C-merge of deep-thinking is not observable from progress.jsonl.

**v0.9.0 — Follow Active**: default mode auto-selects the session when `{session_id}.progress.jsonl` appends `kind=prompt`, then runs Refresh-equivalent detect→restore. Manual Session dropdown selection **Pins** (stops follow). **Follow** button / `AI Workflow: Follow Active Session` returns to follow mode (next prompt). Reset clears selection and returns to Follow.

**v0.8.2 — session dropdown**: drop the `log-only` suffix from session labels (progress/turns-only sessions remain listed).

**v0.8.1 — GATE label**: drawer filter / kind badge display renamed from EVIDENCE to **GATE** (internal `kind: 'evidence'` unchanged).

**v0.8.0 — GATE rows + log-only sessions**: the gate-log drawer synthesizes **GATE** rows from ORCH contract evaluation (`explainGateEvidence`) so DONE/FAIL/未達 reasons appear even when the selected session has no shell/subagent rows for that gate (e.g. `ga` with normalize artifact). Unmet contracts show as grey `info`, not green. Sessions that only have `{id}.progress.jsonl` / `{id}.turns.jsonl` (no state `.json`) are also listed and selectable.

**v0.7.0 — DONE = workflow PASS evidence**: execution badges now require observable evidence equivalent to `workflow-gate.sh` / `quality-gate` / artifact front matter PASS. Weak proxies are gone (`hasSessionJson` alone no longer marks `pre-arch` / `pre-warn` DONE; file existence alone does not DONE shell gates). Contracts live in `gateEvidenceContract.ts`; shell runs need `progress.jsonl` `extra.exit_code` + `extra.output_tail` from an updated `session-progress-emitter.sh`. Drawer SHELL rows show fail (red) / inconclusive (orange) / pass. MDOCS/GOTCHAS share the contract interface but remain detect-unwired.

**v0.6.17 — MAIN auto-updates after the first prompt**: the transcript watcher binds to the parent `agent-transcripts` directory with a `{sessionId}/**/*.jsonl` pattern, so selection works before the per-session folder exists. Failed binds no longer latch the session id, so the next detect/onChange retries. After the first prompt creates transcript files, MAIN fills in without a manual Refresh.

**v0.6.15 — ack gates the Step ① envelope + estimates are visible again**: `s1-env` (調査結果の保存) no longer reaches DONE while `exit1` (調査完了確認) is still PROGRESS — an envelope without `requirements_ack` is a draft, so the artifact evidence, the bulk phase mark and the stream `pass` all wait for the ack (or for a Step ②+ envelope that proves Step ① closed). Actor rows show static fallbacks as `~slug` again instead of `-`, subagent artifact gates regained their SKILL row, and `workflow-gate.sh step1 / step3 / step5` map to `s1-env` / `rec3` / `g5` so their SCRIPT rows are measured.

**v0.6.14 — envelope evidence must be the envelope**: `{slug}--step1-normalize.md` / `--step1-depth-triage.md` no longer stand in for the Step ① envelope, so a `status: complete` intermediate artifact can't mark `s1-env` (調査結果の保存) DONE while `gc` (実現可否の確認) is still PROGRESS. The phase status now comes only from an exact `{slug}--stepN.md`, and file-backed gates (`gc`, `s1-env`, `g2r`, `rec3`, `rec4`) reach DONE only from the file itself — a subagent run that merely mentions the path stays PROGRESS.

**v0.6.13 — Step ② ADR-0024 contract** (`report → g2r → g2 → po2`, `wait3` removed; nested `implementation_approval` no longer clobbers envelope `status`; `po2` DONE from approval evidence):

**v0.6.5 — shell gate attribution + display-time progress dedupe**:

| Path | Behavior |
|------|----------|
| **hydrate / select** | Restore from `{storageUri}/flow-logs/{campaignSlug}.jsonl`. `gateActors` is **always recomputed** from catalog + **merged member `progress.jsonl`** + **primary session agent-transcripts** + skill `config.yaml` (+ settings). |
| **Refresh** | Campaign-scoped **detect → appendIfChanged → restore** (not log-only). Updates progress, execution badges, and actors. |
| **Write (watcher)** | While a campaign is selected, watch reports / artifacts / turns / progress → same detect → append path. |
| **Unselected / Reset** | Empty initial state. GOTCHAS / maintenance-docs are **not** watched or detected. |
| **Skills** (workflow-orchestrator etc.) | Run as usual; they do **not** write flow logs. |

- **Campaign** dropdown — one row per active `docs/agent-tasks/reports/{slug}.md` (archives excluded), plus Step①-pending artifact-only slugs, plus a single `— Step① 調査中 —` bootstrap when neither exists. Default mode is **Follow** (prompt on any member session → select that **campaign** + detect). Manual pick **Pins**. Internal session ids are not listed.
- **Flow logs** — under workspace `ExtensionContext.storageUri` as `{campaignSlug}.jsonl`. Old `{sessionId}.jsonl` lines matching the campaign are one-shot migrated.
- **Bootstrap** — if no campaign slug yet and `{session_id}.turns.jsonl` mentions `/workflow-orchestrator`, a Step ① tip=`ga` snapshot / bootstrap dropdown entry is used (not sticky: once artifacts appear, slug resolves and full detect runs).
- **Member merge** — `impl3` / `investigate` / `deep` / `test4` and shell gates read **all** related sessions' progress for the selected campaign (fixes child-session Follow SKIP).
- **Progress vs Execution** — box badges are driven by `gateExecution` (workflow PASS-equivalent evidence contracts), never by the `gateStates` phase estimate, and use exactly three labels: **DONE** / **PROGRESS** / **SKIP**. DONE requires an evidence class match (`shellBanner`, `artifactFm`, `trackerText`, `reportChecks`, `stopField`, `move`, **`subagentRun`**) — not session json alone, not phase bulk marks, and not a bare stream `pass`. **Work gates** (`investigate` / `deep` / `impl3` / `test4`) DONE only on successful Subagent stop(s); result-save gates (`gc` / `rec3` / `rec4` / …) still require artifacts / shell and are never DONE from Subagent observation alone. Shell gates need a PASS banner (or Finding Code) and/or `exit_code === 0` in `progress.jsonl`. Artifact gates need front-matter keys that match the workflow scripts (e.g. `gate_a: PASS`, `feasibility_gate: PASS`), not file existence alone. **STOP / advisory gates** without a mechanical SoT (`ticket`, `wait5`, ACR…, `neverAuto`) never auto-DONE. Exception: `po2` becomes DONE when the step2 envelope records `implementation_approval.status: approved` (or the campaign has advanced past Step ②). Phase bulk-done without contract evidence stays SKIP (former `INFER`). `deep` is SKIP when `analysis_depth` is not `deep`.
- **Flow graph** — SVG overlay: base / done (green) / infer (yellow dashed) / active (orange) edges; vertical within phase, orthogonal between phases.
- **Node styling** — only gates with DONE / PROGRESS evidence light up (type colour + glow); everything else renders as a greyscale box (off-path gates dashed and darker) with a SKIP badge.
- **Narrow panes** — phase columns never shrink below `--phase-min-w` (170px); the chain scrolls horizontally instead of reflowing, and the SVG overlay is sized to the scrollable content.
- **Gate event log** — clicking a gate slides a drawer with two timeline sources merged by time: (1) **GATE** rows from contract evaluation (pass / fail / 未達=`info` grey; max 2 per gate), (2) fine-grained `prompt` / `shell` / `subagent_*` from the selected session’s `progress.jsonl`. Kind filter chips include **GATE**. Shell commands fan out via `gatesForCommand` (e.g. `session-start` → `pre-arch` + `pre-warn`); Cursor duplicate rows (auto + resolved model) are deduped at display time only. SHELL rows show **pass** / **fail** / **active** (ran but inconclusive) from `output_tail` banners and `exit_code`. Coarse `stream` stays in the Live gate stream table. Click the gate again, click anywhere outside the drawer (the chain, the header), press Escape, or use × to close.
- **Actors** — each gate shows agent + tool rows. Model slugs come from `progress.jsonl` when recorded; gate attribution prefers **agent-transcripts** / `progress.jsonl` evidence and falls back to worker-dispatch static rules. Observed rows are solid; estimates use a `~` prefix and muted style. The row tooltip states the model source and whether gate attribution is measured.

### Actor labels

| Label | Meaning | Evidence source |
|-------|---------|-----------------|
| **MAIN** | Parent orchestrator | Model: latest resolved slug in `progress.jsonl` (`thought` / `response` / `prompt` / `shell`, `auto-*` labels skipped), else `mainAgentModel`. Attribution: parent transcript Shell / SKILL.md Read |
| **SUB** | Task worker | Model: `subagent_start.extra.subagent_model` for that gate, else skill `config.yaml`. Attribution: subagent task text (`--step1-normalize.md` → `ga`, `--step1.md` → `gc`, `--stepN.md` → `report`/`rec3`/`rec4`) from `progress.jsonl` or `subagents/*.jsonl` |
| **SKILL** | Skill procedure | `observed` when SKILL.md Read seen |
| **SCRIPT** | Auto script | Shell command mapped to gate. The adjacent MAIN/SUB row is the model that actually invoked it: parent scripts use the measured MAIN model; subagent scripts join transcript basename ↔ `subagent_id` in `progress.jsonl` (gate match fallback). |

| Observable | Fallback needed |
|------------|-----------------|
| MAIN / SUB **model slug** and SUB dispatch target (`progress.jsonl`); which gates were SUB-dispatched, who ran `workflow-gate.sh` / `quality-gate`, SKILL.md reads (transcripts) | No `progress.jsonl` (hook not installed) → `mainAgentModel` / `config.yaml` static values |

| Example (session with progress.jsonl) | Display |
|---------------------------------------|---------|
| `ga` after a normalize dispatch | `SUB composer-2.5-fast` (observed) + `SKILL requirement-analysis` |
| `pre-arch` / `g4v` | `<actual MAIN or SUB model>` + `SCRIPT …` (observed) |
| Auto model selection | Resolved slug shown (e.g. `claude-opus-5-thinking-high`); tooltip adds `選択 auto-smart` |
| No `progress.jsonl` / no transcript dir | Same as v0.4.0 static estimate (`~` prefix) |

## Prerequisites (consumer workspace)

| Purpose | Default path |
|---------|----------------|
| Orchestrator campaigns | `docs/agent-tasks/reports/*.md` (exclude `archives/`) |
| Campaign artifacts | `.cursor/.artifacts/*--*.md` (envelopes + `step1-normalize` / `step1-depth-triage` evidence) |
| Session state | `.cursor/.session/{session_id}.json` |
| Session turns (bootstrap) | `.cursor/.session/{session_id}.turns.jsonl` |
| Session progress (model 実測) | `.cursor/.session/{session_id}.progress.jsonl`（`session-progress-emitter.sh` hook が出力。拡張は読み取りのみ） |
| Session tracker | `.cursor/.tracking/tracker-{session_id}.md` |
| Skill model config | `.cursor/skills/workflow-orchestrator/config.yaml`, `.cursor/skills/requirement-analysis/config.yaml` (`models:` block) |
| Agent transcripts (Actor 実測) | `~/.cursor/projects/{slug}/agent-transcripts/{session_id}/`（Cursor 自動出力。拡張は読み取りのみ） |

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
| Refresh (detect + restore) | `workflowProgress.refresh` |
| Clear Campaign Selection | `workflowProgress.reset` |
| Follow Active Campaign | `workflowProgress.followActive` |
| Open Flow Log Folder | `workflowProgress.openFlowLogFolder` |

## Settings

| Key | Default |
|-----|---------|
| `workflowProgress.reportsGlob` | `docs/agent-tasks/reports/*.md` |
| `workflowProgress.artifactsGlob` | `.cursor/.artifacts/*--*.md` |
| `workflowProgress.sessionDir` | `.cursor/.session` (session JSON + `*.progress.jsonl`) |
| `workflowProgress.trackingDir` | `.cursor/.tracking` |
| `workflowProgress.mainAgentModel` | `—` (MAIN fallback label; used only when `progress.jsonl` records no model) |
| `workflowProgress.transcriptRoot` | `` (empty → `~/.cursor/projects/{slug}/agent-transcripts`) |

## Architecture

```
hydrate/select: FlowLogStore.read → recompute gateActors (progress.jsonl + transcripts + config) → merge GATE into detailEvents → Webview
Refresh/watcher: detect + loadEvidenceContext → appendIfChanged → restore
```

- **Extension Host**: watcher / Refresh (write) + `GateStateStore` (read SoT = flow log) → Webview `postMessage`
- **Event-driven updates**: reports / artifacts / session JSON / turns / `progress.jsonl` / tracker and selected-session transcript changes are handled by `FileSystemWatcher` with a 250ms debounce. There is no periodic detect/UI refresh. The transcript watcher binds the parent `agent-transcripts` directory with `{sessionId}/**/*.jsonl`, so the first prompt updates MAIN automatically even when the per-session folder did not exist at selection time. Session selection immediately rebinds that watcher.
- **Webview**: Session select / exec badges / Actor rows (observed vs `~` estimate) / Attack-chain SVG flow / per-gate log drawer (`detailEvents` = progress + GATE; `gateEvents.ts` header only)
- **Flow logs**: `{storageUri}/flow-logs/{campaignSlug}.jsonl` (max 500 lines / campaign, deduped on change)
- **Actors**: `src/progressLog.ts` (observed model slugs + SUB dispatch gates) + `src/transcripts.ts` (agent-transcripts) → `src/gateActors.ts` (+ `modelConfig.ts` for static slugs)
- **Catalogs**: skill Step Gate Matrix / Phase definitions in `src/catalogs.ts` (gotchas/mdocs catalogs remain for UI labels only; detect never reaches them)
- **Execution evidence**: `src/gateEvidenceContract.ts` + `src/gateEvidence.ts` (`explainGateEvidence` / `evaluateGateEvidence`) evaluate workflow PASS-equivalent contracts; `src/evidenceRows.ts` builds drawer GATE rows; `src/evidenceContext.ts` loads artifacts/report/tracker/shell. `src/gateExecution.ts` maps verdicts to DONE/FAIL. `progress.jsonl` subagent runs are ACTIVE only.
- **Step ① detect**: slug from artifact basenames; report optional; tip gate follows normalize → depth → step1 → `requirements_ack` / report-wait

## Manual verification (v0.13.0)

1. BACKLOG-1502 (or similar) with parent + child progress: select Campaign → `impl3=DONE`, `rec3=DONE`.
2. Follow Active: prompt on child session keeps the **campaign** selected (child id never appears in the dropdown).
3. Step① bootstrap: no report/artifact + turns `/workflow-orchestrator` → `— Step① 調査中 —`; normalize artifact → concrete slug.
4. Archives move: campaign disappears from dropdown.
5. Pin: other campaign prompts do not switch selection.
6. Refresh / reopen: `selectedCampaignSlug` restores from workspaceState + flow log badges.

## Limits (v0.13.0)

- Role-declaration attribution expects dispatch prompts shaped like `Step[①-⑥] … (実装|調査|…)` — unusual free-form Subagent text may still fall back to artifact paths / circled Step
- Does **not** auto-detect from GOTCHAS.md or maintenance-docs queues
- MAIN model is **primary-session-scoped** (latest resolved slug), not correlated per gate timestamp — a mid-session model switch is shown on every MAIN row
- Without the `session-progress-emitter.sh` hook there is no `progress.jsonl`, so model slugs fall back to `mainAgentModel` / `config.yaml` and Follow Active / work gates have no Subagent signal
- Follow Active triggers only on `kind=prompt` appends (not thought/response/shell/subagent alone); opening a chat without sending does not follow
- While **Pinned**, progress prompts in other campaigns do not change selection
- Member discovery is best-effort (campaignHint / progress text / tracker); orphan sessions without slug mentions may not join the merge
- deep-thinking **C merge** is not an independent Cursor progress event — live-gate-flow observes A/B Subagent start/stop only
- Transcript / progress formats are Cursor-internal; parse failures fall back to static actor rules
- If the extension host cannot watch an externally configured `transcriptRoot`, use **Refresh**; there is intentionally no polling fallback. A missing per-session transcript folder at selection time is fine — the parent-dir watcher picks up the first prompt automatically.
- Does **not** poll `workflow-gate.sh` (reads Shell commands from transcripts instead)
- Gate lighting is **inferred** from reports / envelopes / **merged member** progress (best-effort) on the write path only
- Existing polluted or stale bootstrap jsonl files are **not** auto-migrated beyond the one-shot session→campaign copy — delete manually via **Open Flow Log Folder** then Refresh to re-detect. The drawer replays each line's stored `gateExecution` verbatim, so badges written by an older extension build stay visible in the timeline until the log is deleted
- GATE rows explain **workspace** contract state for the campaign using **member-merged** progress
- Not published to Marketplace

## Package layout

This package lives under `live-gate-flow/` in the tools repository. Commit sources only (`src/`, `media/`, `package.json`, …). Do not commit `node_modules/`, `out/`, or `.vsix` (ignored at the repo root). Do not commit into consumer application repositories.
