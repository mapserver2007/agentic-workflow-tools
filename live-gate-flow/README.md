# AI Workflow Live Gate Flow

Cursor / VS Code extension that visualizes **live gate progress** for `workflow-orchestrator` sessions.

**v0.15.3 — Step② の DONE 順序**: `g2`（レポート工程の確認）は、tracker の見出しや PASS バナーだけでは DONE にしない。`g2r`（レポート完成確認）が DONE になってから DONE にする。調査中（Step①）に `g2` が先に点灯する問題を解消。

**v0.15.2 — 呼ばれない箱を削除**: `ticket` / `bound` / `mdocs` をカタログ、Step① の内部順序、証跡契約から削除。kit に対応するゲート呼び出しが無い。maintenance-docs ワークフロー本体は別カタログとして残す。

**v0.15.1 — 点灯しない箱を非表示**: `ticket` / `bound` / `mdocs` を `ORCH_SKIP` に追加。kit 上これらは独立ゲートではなく、証跡が無いので常に SKIP だった。① は `s1-env` まで、③ は `impl3` → `rec3` のみ表示。証跡契約は残す。

**v0.15.0 — kit 契約追従**: 最新の workflow-gate に合わせ、Step① の人間 ack をやめ `requirements_digest`（64桁 SHA-256。legacy `requirements_ack` は在るときだけ一致必須）で `exit1` / `s1-env` を完了にする。`g4v` の artifact は `gate_results` の `gen` / `build` / `lint` / `test` がクオートなし整数 `0` のときだけ DONE（`G-* = PASS|SKIP` と文字列 `"0"` は不可）。foundation profile の `bin/foundation-gate self` をコードゲート証跡に加える。`workflow-gate.sh step5` は検証→PR（`g4v`）であり、レビュー GO の `wait5` は `review-start`（exit 0 または `kind=review_start`）。Step③ complete は `untracked_files` を必須にする。箱の並びは変更なし。

**v0.14.13 — Step ③/④ tip 追従**: tip（オレンジのポインタと「○○を進行中…」）が envelope の `maxStep` 境界だけで決まり、`--step3.md` がある間は ④ が PROGRESS でも `rec3` に残っていた表示ずれを修正。`resolveImplTestPhase` を追加し、⑤ の `review_start` と同じ考え方で **`test4` の成功 stop** または **`quality-gate` / `g4v` の PROGRESS** で maxStep を ④ へ昇格。④ 内でも `g4e` → `test4` → `g4v` → `rec4` → `wait5` と先端を追う（`--step4.md` 出現後も検証中なら tip は `g4v`）。`test4` の start だけでは昇格しない。あわせて `subagent_stop` が model を持たない場合に run が閉じず work gate が DONE にならない不具合と、archives 探索が `reportsGlob` 設定を無視して固定パスだった点を修正。箱の DONE/PROGRESS 契約・ワークフロー本体は変更なし。

**v0.14.12 — review GO evidence**: campaign-scoped `kind=review_start` を必須 STOP ゲート `wait5` の DONE 証跡として扱う。`wait5=DONE` の後もレビュー完了までは `review=PROGRESS` とし、PR URL / safe-wrapper / review report だけでは `wait5` を完了扱いにしない。既存 flow log の古い `wait5=SKIP` は現行 `review_start` 証跡で復元時に補正する。ワークフロー本体は変更なし。

**v0.14.11 — artifact-only campaign 復元**: report と Step① artifact が失われても、未アーカイブの `--step2.md`〜`--step4.md` artifact から concrete campaign を復元する。Step①〜④ artifact は同一 slug に統合し、report がある場合は report 行を優先する。Step⑤/⑥ artifact と progress-only / turns-only session は campaign 発見の根拠にせず、concrete campaign がある間は Step① bootstrap を表示しない。ワークフロー本体は変更なし。

**v0.14.10 — 前提列 UI 非表示**: `pre-arch` / `pre-warn`（および mdocs/gotchas の session-start ゲート）を `ORCH_SKIP` 等に追加。可視ゲートが無いフェーズ列（「前提」）は WebView から描画しない。証跡契約・tip ロジック・ワークフロー本体は変更なし。

**v0.14.9 — S5 three-box UI**: Step ⑤ の表示を **review + po5 + g6** の 3 箱に絞る。`devin` / `url` は `ORCH_SKIP`（neverAuto の冗長 SKIP 箱）。④ 末尾の `wait5`（レビュー GO）→ ⑤ `review` へ一直線。`review` の `必須 a/b · 推奨 c/d · 不要 e/f` サブラベルとドロワー 3 行は維持。証跡契約・tip ロジック・ワークフロー本体は変更なし。

**v0.14.8 — 0.14.7 の再ビルド**: 機能変更なし。rev-run / rev-doc / グループ UI / S6 two-box を含む 0.14.7 と同一内容を version 0.14.8 として再パッケージ。

**v0.14.7 — Step ⑤ review PROGRESS + グループ UI / S6 two-box**: `review_start` が無くても、progress の PR URL prompt / `bin/github-pr-(reviews|comment|reply)-safe` shell（rev-run）または `{slug}-review.md`（rev-doc）があれば `review` を PROGRESS・tip=`review` にする。DONE 契約は緩めない（`PRレビュー検証完了` / tracker 承認のみ）。review 行に `必須 a/b · 推奨 c/d · 不要 e/f` サブラベル、ドロワーに 3 グループ詳細。campaign が異なる review 信号は捨てる。メンバー tracker 横断（rev-ack）は偽 DONE リスクのため却下。SKIP/PENDING ラベル分離（P4）は別課題。Step ⑥ は **完了チェック6項目**（`chk6`）と **保管処理の実行**（`garch`）の 2 箱のみ表示。`mdoc6` / `move` / `gotcha` は skip（偽 DONE 回避・冗長表示削除）。review 出口 + PO 完了承認後に tip が `chk6`（ユーザー待ち）→ `garch` へ進む。`--step5.md` / `--step6.md` 残骸だけでは S6 に昇格しない。archive 済み slug の残存 artifact は dropdown に出さない。ワークフロー本体は変更なし。

**v0.14.6 — g4v Form C 削除**: `g4v` artifact から Form C（lowercase `build/lint/test=PASS` + `gen=PASS|SKIP`）を削除。この形は `none`（PROGRESS）のまま。新規の artifact 正は Form B（exit-code `build/lint/test/gen=0`）。workflow SoT は exit code であり、Form C を残すと UI だけ DONE になる。Form A（`G-BUILD/LINT/TEST=PASS` + `G-GEN=PASS|SKIP`）・shell（verify / step4 バナー）は変更なし。

**v0.14.5 — g4v Form C**: `g4v` の artifact fallback に Form C を追加。`--step4.md` の lowercase `gate_results`（`build/lint/test=PASS` + `gen=PASS|SKIP`、大文字表記）でも DONE。`SKIPPED` は非対応（`SKIP` に統一）。Form A（`G-BUILD/LINT/TEST=PASS` + `G-GEN=PASS|SKIP`）・Form B（exit-code `0`）・shell（verify / step4 バナー）は変更なし。

**v0.14.4 — bootstrap stale artifact isolation**: 空の campaign slug は全件ではなく「証跡なし」として扱い、過去キャンペーンの artifact / report / archive が bootstrap の gate DONE 判定に混入しないよう修正。名前付き campaign の証跡評価は従来どおり。

**v0.14.3 — bootstrap 即時検出**: `/workflow-orchestrator` 起動直後の空ドロップダウンを解消。bootstrap は `{session_id}.turns.jsonl` **または** `{session_id}.progress.jsonl` 先頭80物理行の `workflow-orchestrator` 言及で起動（スラッシュ任意。`workflow-orchestrator-extra` などの連結語は除外）。report / `--step1` 成果物出現時、選択中の bootstrap は同じ session から一意に解決できる concrete campaign へ引き継ぎ、特定不能なら誤遷移せず選択解除。

**v0.14.2 — bootstrap ラベル一意化**: Step① 調査中（report / `--step1` 成果物がまだ無い）行が複数ある場合、ドロップダウンで全部が同じ `— Step① 調査中 —` になり区別できなかった。2件以上のときだけ最終アクティブ時刻（HH:MM）と短縮セッションIDを付与し（例 `— Step① 調査中 (11:33 · 1111…0001) —`）、衝突時は `#n` で必ず一意化する。1件のみのときは従来ラベルを維持。`slug` / 選択ロジック / campaign 検出条件は変更なし（表示のみ）。

**v0.14.1 — review_start → PROGRESS**: `progress.jsonl` の `kind=review_start`（`extra.gate_id=review` または未指定）を読み、完了証跡が無い間は `review` 箱を PROGRESS・tip=`review` にする。完了は従来どおり reports の `PRレビュー検証完了` / tracker レビュー完了承認で DONE・tip=`po5`。member セッション横断でマージ。campaign 検出は report/artifact 必須（progress-only では新規発見しない）。emitter 書き込みは対象外。

**v0.14.0 — S5 boundary-only gates**: Step ⑤ はオーケストレータ境界のみ表示（`wait5` → `devin` → `url` → `review` → `po5` → `g6`）。委譲レビュースキル内部（旧 `acr*` / `post` / `rev-go` / `g5`）はカタログから削除。DONE は reports の `PRレビュー検証完了` または tracker のレビュー完了承認（スキル差し替え耐性）。`--step5.md` / ACR 向け progress は要求しない。ワークフロー本体は変更なし。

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

**v0.6.15 — ack gates the Step ① envelope + estimates are visible again**: `s1-env` (調査結果の保存) no longer reaches DONE while `exit1` (調査完了確認) is still PROGRESS — an envelope without `requirements_ack` is a draft, so the artifact evidence, the bulk phase mark and the stream `pass` all wait for the ack (or for a Step ②+ envelope that proves Step ① closed). Actor rows show static fallbacks as `~slug` again instead of `-`, subagent artifact gates regained their SKILL row, and workflow-gate SCRIPT rows are measured for the relevant step gates.

**v0.6.14 — envelope evidence must be the envelope**: `{slug}--step1-normalize.md` / `--step1-depth-triage.md` no longer stand in for the Step ① envelope, so a `status: complete` intermediate artifact can't mark `s1-env` (調査結果の保存) DONE while `gc` (実現可否の確認) is still PROGRESS. The phase status now comes only from an exact `{slug}--stepN.md`, and file-backed gates (`gc`, `s1-env`, `g2r`, `rec3`, `rec4`) reach DONE only from the file itself — a subagent run that merely mentions the path stays PROGRESS.

**v0.6.13 — Step ② ADR-0024 contract** (`report → g2r → g2 → po2`, `wait3` removed; nested `implementation_approval` no longer clobbers envelope `status`; `po2` DONE from approval evidence):

**v0.6.5 — shell gate attribution + display-time progress dedupe**:

| Path | Behavior |
|------|----------|
| **hydrate / select** | Restore from `{storageUri}/flow-logs/{campaignSlug}.jsonl`. `gateActors` is **always recomputed** from catalog + **merged member `progress.jsonl`** + **primary session agent-transcripts** + skill `config.yaml` (+ settings). |
| **Refresh** | Campaign-scoped **detect → appendIfChanged → restore** (not log-only). Updates progress, execution badges, and actors. |
| **Write (watcher)** | While a campaign is selected, watch reports / artifacts / turns / progress / reviews → same detect → append path. |
| **Unselected / Reset** | Empty initial state. GOTCHAS / maintenance-docs are **not** watched or detected. |
| **Skills** (workflow-orchestrator etc.) | Run as usual; they do **not** write flow logs. |

- **Campaign** dropdown — one row per active `docs/agent-tasks/reports/{slug}.md` (archives excluded), plus an artifact-only slug from an unarchived Step①〜④ artifact. Step① artifact-only rows use `step1-pending`; Step②〜④-only rows use `artifact-pending`; artifacts for the same slug are merged and a report row always takes priority. A single `— Step① 調査中 —` bootstrap is created only when no report and no unarchived Step①〜④ artifact exists. Default mode is **Follow** (prompt on any member session → select that **campaign** + detect). Manual pick **Pins**. Internal session ids are not listed.
- **Flow logs** — under workspace `ExtensionContext.storageUri` as `{campaignSlug}.jsonl`. Old `{sessionId}.jsonl` lines matching the campaign are one-shot migrated.
- **Bootstrap** — if no report or unarchived Step①〜④ artifact exists, and `{session_id}.turns.jsonl` **or** `{session_id}.progress.jsonl` mentions `workflow-orchestrator` (slash optional; hyphen/underscore concatenations excluded), a Step ① tip=`ga` snapshot / bootstrap dropdown entry is used. Step⑤/⑥ artifacts do not create a concrete campaign or suppress this bootstrap. Not sticky: once a report / Step①〜④ artifact appears, the selected bootstrap hands off to that campaign when uniquely resolvable.
- **Step ⑤ boundary** — `wait5` remains the required STOP gate (review GO). `workflow-gate.sh step5` is the pre-PR verification re-run (`g4v`), not the review GO. A campaign-scoped `kind=review_start` or `workflow-gate.sh review-start` exit 0 marks `wait5` DONE, but marks `review` only PROGRESS; review completion evidence then makes `review` DONE and moves the tip to `po5`. PR URL prompts, safe-wrapper shells, and review-report existence indicate review activity only and do not complete `wait5`.
- **Member merge** — `impl3` / `investigate` / `deep` / `test4` and shell gates read **all** related sessions' progress for the selected campaign (fixes child-session Follow SKIP).
- **Progress vs Execution** — box badges are driven by `gateExecution` (workflow PASS-equivalent evidence contracts), never by the `gateStates` phase estimate, and use exactly three labels: **DONE** / **PROGRESS** / **SKIP**. DONE requires an evidence class match (`shellBanner`, `artifactFm`, `trackerText`, `reportChecks`, `stopField`, `move`, **`subagentRun`**) — not session json alone, not phase bulk marks, and not a bare stream `pass`. **Work gates** (`investigate` / `deep` / `impl3` / `test4`) DONE only on successful Subagent stop(s); result-save gates (`gc` / `rec3` / `rec4` / …) still require artifacts / shell and are never DONE from Subagent observation alone. Shell gates need a PASS banner (or Finding Code) and/or `exit_code === 0` in `progress.jsonl`. Artifact gates need front-matter keys that match the workflow scripts (e.g. `gate_a: PASS`, `feasibility_gate: PASS`), not file existence alone. **Step ⑤** UI shows `wait5` (④末尾) → `review` → `po5` → `g6` (`devin` / `url` are skip — internal PR-create/URL wait); delegated review-skill internals are a black box. Boundary DONE uses reports `PRレビュー検証完了` or tracker review-completion approval — not `--step5.md` / skill-specific artifacts. **`review` PROGRESS** comes from member `progress.jsonl` `kind=review_start` (`extra.gate_id=review` or omitted), unquoted PR URL / `#N` prompts, leading-token `bin/github-pr-(reviews|comment|reply)-safe` shells, or `{slug}-review.md` existence, while exit evidence is absent; tip then moves to `review` (and effective maxStep promotes to 5). Campaign-tagged review signals must match the selected slug. The review node may show `必須 a/b · 推奨 c/d · 不要 e/f` from the review report (hidden if parse fails). **STOP / advisory gates** without a mechanical SoT (`neverAuto`, such as hidden `adr`) never auto-DONE. Exception: `po2` becomes DONE when the step2 envelope records `implementation_approval.status: approved` (or the campaign has advanced past Step ②). Phase bulk-done without contract evidence stays SKIP (former `INFER`). `deep` is SKIP when `analysis_depth` is not `deep`.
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
| Campaign artifacts | `.cursor/.artifacts/*--*.md`（Step①〜④ の envelope / `step1-normalize` / `step1-depth-triage`。Step⑤/⑥ は campaign 発見に使用しない） |
| Session state | `.cursor/.session/{session_id}.json` |
| Session turns (bootstrap) | `.cursor/.session/{session_id}.turns.jsonl`（`workflow-orchestrator` 言及の検出対象） |
| Session progress (model 実測 / bootstrap) | `.cursor/.session/{session_id}.progress.jsonl`（`session-progress-emitter.sh` hook が出力。拡張は読み取りのみ。bootstrap 検出のフォールバック） |
| Session tracker | `.cursor/.tracking/tracker-{session_id}.md` |
| Campaign review reports | `docs/agent-tasks/reviews/{slug}-review.md`（archives 除外。`review` PROGRESS + グループ UI） |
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
| `workflowProgress.reviewsGlob` | `docs/agent-tasks/reviews/*-review.md` |
| `workflowProgress.mainAgentModel` | `—` (MAIN fallback label; used only when `progress.jsonl` records no model) |
| `workflowProgress.transcriptRoot` | `` (empty → `~/.cursor/projects/{slug}/agent-transcripts`) |

## Architecture

```
hydrate/select: FlowLogStore.read → recompute gateActors (progress.jsonl + transcripts + config) → merge GATE into detailEvents → Webview
Refresh/watcher: detect + loadEvidenceContext → appendIfChanged → restore
```

- **Extension Host**: watcher / Refresh (write) + `GateStateStore` (read SoT = flow log) → Webview `postMessage`
- **Event-driven updates**: reports / artifacts / session JSON / turns / `progress.jsonl` / tracker / `{slug}-review.md` and selected-session transcript changes are handled by `FileSystemWatcher` with a 250ms debounce. There is no periodic detect/UI refresh. The transcript watcher binds the parent `agent-transcripts` directory with `{sessionId}/**/*.jsonl`, so the first prompt updates MAIN automatically even when the per-session folder did not exist at selection time. Session selection immediately rebinds that watcher.
- **Webview**: Session select / exec badges / Actor rows (observed vs `~` estimate) / Attack-chain SVG flow / per-gate log drawer (`detailEvents` = progress + GATE; `gateEvents.ts` header only)
- **Flow logs**: `{storageUri}/flow-logs/{campaignSlug}.jsonl` (max 500 lines / campaign, deduped on change)
- **Actors**: `src/progressLog.ts` (observed model slugs + SUB dispatch gates) + `src/transcripts.ts` (agent-transcripts) → `src/gateActors.ts` (+ `modelConfig.ts` for static slugs)
- **Catalogs**: skill Step Gate Matrix / Phase definitions in `src/catalogs.ts` (gotchas/mdocs catalogs remain for UI labels only; detect never reaches them)
- **Execution evidence**: `src/gateEvidenceContract.ts` + `src/gateEvidence.ts` (`explainGateEvidence` / `evaluateGateEvidence`) evaluate workflow PASS-equivalent contracts; `src/evidenceRows.ts` builds drawer GATE rows; `src/evidenceContext.ts` loads artifacts/report/tracker/shell. `src/gateExecution.ts` maps verdicts to DONE/FAIL. `progress.jsonl` subagent runs are ACTIVE only.
- **Step ①–④ detect**: slug from valid artifact basenames; report optional; artifact-only campaigns remain concrete so review evidence can restore Step⑤ `review` instead of falling back to bootstrap

## Manual verification (v0.14.12)

1. BACKLOG-1502 (or similar) with parent + child progress: select Campaign → `impl3=DONE`, `rec3=DONE`.
2. Follow Active: prompt on child session keeps the **campaign** selected (child id never appears in the dropdown).
3. Step① bootstrap: no report/artifact + turns or progress `workflow-orchestrator` (slash optional) → `— Step① 調査中 —`; normalize artifact → concrete slug (selection hands off when unique).
4. Archives move: campaign disappears from dropdown.
5. Pin: other campaign prompts do not switch selection.
6. Refresh / reopen: `selectedCampaignSlug` restores from workspaceState + flow log badges.
7. Recovery: remove a campaign report and Step① artifact, leave an unarchived Step④ artifact plus review evidence, then Refresh → the concrete slug remains selected and Step⑤ `review` is PROGRESS; no Step① bootstrap row appears. Step⑤/⑥-only artifacts do not create a campaign.
8. Review GO: after Step④, add a campaign-scoped `kind=review_start` event → `wait5=DONE`, `review=PROGRESS`; add review completion evidence → `review=DONE`, tip=`po5`. Activity-only evidence must leave `wait5` incomplete.
9. Restore an existing flow log containing `wait5=SKIP` while the current campaign has `review_start` → Refresh/reopen changes only `wait5` to DONE; historical DONE gates remain latched.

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
