# Phase 1 Correctness Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the approved media-hint, severity, boolean-attribute, region-cap, MCP privacy, Action, and SDK correctness issues without adding features.

**Architecture:** Extend the existing candidate/classification hint and attribute-change records with optional metadata. Keep production `diffPair` as the integration boundary, preserve the historical eval orchestration, and use conservative severity when structured evidence is unavailable.

**Tech Stack:** TypeScript ESM, Node.js >=20, `node:test`, Playwright, GitHub composite Actions.

**Spec:** `docs/superpowers/specs/2026-12-07-phase1-correctness-design.md`

## Global Constraints

- No new dependencies, paid model calls, fine-tuning, or new user-facing features.
- Do not change MCP's default image-return behavior; correct documentation only.
- Do not infer `breaking` from free-form VLM descriptions; missing text/geometry evidence falls back to `moderate`.
- Preserve legacy snapshot and historical eval behavior unless a task explicitly changes it.
- Run tests before and after each implementation task.
- Do not commit or push unless the user separately requests it.

## Review Focus

- Media hosts with no DOM changed fields: context must still reach both prompt and cache identity — Task 1 production test.
- VLM text/geometry responses without structured evidence: expected `moderate`, never a guessed `breaking` — Task 2 production tests.
- Absent versus present-empty attributes: `disabled=""` must be a regression while legacy non-empty values keep working — Task 3 production test.
- `maxRegions` values `0`, negative, fractional, and `NaN`: expected clear validation error — Task 2 validation test.
- Missing versus unreadable/non-file SDK baselines: only the former returns `baselineMissing` — Task 4 SDK tests.

---

### Task 1: Thread media context into the real classifier prompt

**Files:**
- Modify: `src/detect/regions.ts` (`CandidateRegion`)
- Modify: `src/classify/vlm-classify.ts` (`DomHint`, `buildSystemPrompt`)
- Modify: `src/eval/baselines.ts:144-177` (`classifyDetectedRegions`)
- Modify: `src/core/diff.ts:178-253`
- Test: `src/core/diff.test.ts`

**Interfaces:**
- Consumes: existing `mediaHintText(host): string` and `classifyDetectedRegions(...)`.
- Produces: optional `CandidateRegion.contextHint?: string` and `DomHint.context?: string`; existing serialized-hint cache keys include the context automatically.

- [ ] **Step 1: Write the failing production test**

Add `diffPair: attached media context reaches the classifier system prompt`. Use identical before/after DOM arrays containing an `H2` and a `CANVAS` with id `chart`, plus pixel-only changed PNGs inside the canvas. Script a `color-change` provider response and use one `MemoryCacheStore`.

Run once with heading `Weekly builds`, then repeat with identical images/provider/cache but heading `Monthly builds`. Assert two provider calls (the second context must not reuse the first entry); `provider.systems[0]` contains `canvas`, `#chart`, and `Weekly builds`; `provider.systems[1]` contains `Monthly builds`; final descriptions still contain their respective media context.

- [ ] **Step 2: Run the test and verify RED**

Run: `npm run build && node --test dist/core/diff.test.js`
Expected: the new test fails because the prompts lack media context and the second run incorrectly shares the first cache entry.

- [ ] **Step 3: Implement optional context propagation**

Add `contextHint?: string` to `CandidateRegion` and `context?: string` to `DomHint`.

In `diffPair`, set `contextHint: mediaHintText(h)` on each attached host and use that region property for the later description/evidence instead of maintaining a parallel rect-keyed map.

In `classifyDetectedRegions`, construct a hint when `useDomHint` is true and either changed fields or `contextHint` exists. Use `fields: region.domChangedFields ?? []`, retain the existing id/rect/counterpart fields, and pass `context: region.contextHint`.

In `buildSystemPrompt`, append trimmed context independently of `fields.length`; preserve the existing DOM hint sentence when fields exist. No signature or cache-key changes beyond the optional hint property.

- [ ] **Step 4: Run focused tests and verify GREEN**

Run: `npm run build && node --test dist/core/diff.test.js dist/classify/vlm-classify.test.js dist/eval/baselines.test.js`
Expected: all pass, including existing no-hint and cache tests.

---

### Task 2: Correct severity and validate production region caps

**Files:**
- Modify: `src/core/severity.ts:31-57`
- Modify: `src/core/diff.ts:98-135,208-236`
- Test: `src/core/severity.test.ts`
- Test: `src/core/diff.test.ts`

**Interfaces:**
- Consumes: `severityOfRegion(input: SeverityInput): Severity` and production `DiffOptions.maxRegions?: number`.
- Produces: clear `Error("maxRegions must be a positive integer")` for invalid production input; VLM severity calls preserve any source-region evidence.

- [ ] **Step 1: Write failing severity tests**

Add a unit test proving `100px → 88px` with `dw=-12` is `cosmetic`.

Add a production `diffPair` test where a pixel-only provider returns `text-change`; assert pair severity is `moderate` when no DOM text values exist.

Add a production test covering `spatial-shift` and `size-change` provider responses without rect deltas; assert both are `moderate`, not `cosmetic` or `breaking`.

- [ ] **Step 2: Write the failing region-cap test**

Add a production `diffPair` test iterating `[0, -1, 1.5, NaN]` and asserting rejection with `/maxRegions must be a positive integer/`.

- [ ] **Step 3: Run tests and verify RED**

Run: `npm run build && node --test dist/core/diff.test.js dist/core/severity.test.js`
Expected: shrink math is `moderate`, VLM cases are `cosmetic`, and cap validation does not produce the required error.

- [ ] **Step 4: Implement minimal fixes**

Validate `options.maxRegions` at the start of `diffPair` when defined: finite integer and `>=1`.

Use `w - rectDelta.dw` and `h - rectDelta.dh`, clamped to at least 1, for before dimensions.

Make `text-change` without `values.text`, `spatial-shift` without `rectDelta`, and `size-change` without `rectDelta` return `moderate`. Keep existing evidence-backed numeric, shift, resize, add/remove, color, and style behavior.

At the VLM scoring call in `diffPair`, pass `rectDelta` and `values` from the matched source region when present.

- [ ] **Step 5: Run focused tests and verify GREEN**

Run: `npm run build && node --test dist/core/diff.test.js dist/core/severity.test.js`
Expected: all pass.

---

### Task 3: Preserve attribute presence for empty boolean values

**Files:**
- Modify: `src/detect/dom-diff.ts:68-71,122-142`
- Modify: `src/describe/describe.ts:170-183`
- Modify: `src/core/a11y.ts:66-70`
- Test: `src/core/diff.test.ts`

**Interfaces:**
- Consumes: snapshot `attrs` maps, which already contain present-empty keys.
- Produces: optional `FieldChange.beforePresent?: boolean` and `afterPresent?: boolean`, populated for attribute changes; legacy callers without these fields retain value-based fallback behavior.

- [ ] **Step 1: Write the failing production test**

Add `diffPair: present-empty disabled is reported as an accessibility regression`. Use identical PNGs and matched button nodes, with before `attrs: {}` and after `attrs: { disabled: "" }`.

Assert `changed === true`, zero provider calls, summary contains `became disabled`, severity is `moderate`, `a11yImpact` mentions `disabled`, and evidence has `beforePresent === false` / `afterPresent === true`. Include a legacy `disabled="disabled"` case to preserve existing detection.

- [ ] **Step 2: Run the test and verify RED**

Run: `npm run build && node --test dist/core/diff.test.js`
Expected: the present-empty case returns unchanged.

- [ ] **Step 3: Implement presence-aware comparison and consumers**

In `compareNodes`, compare own-key presence in addition to values and populate both optional presence fields on attribute `FieldChange` records.

In attribute descriptions, treat explicit absence as removal/addition while retaining current non-empty/empty fallback wording. For `disabled`, derive state from `afterPresent` when defined, otherwise from `after !== ""`.

In `assessRegionA11y`, derive before/after disabled states from presence metadata when defined and from non-empty values otherwise.

- [ ] **Step 4: Run focused tests and verify GREEN**

Run: `npm run build && node --test dist/core/diff.test.js dist/detect/dom-diff.test.js dist/describe/describe.test.js dist/core/a11y.test.js`
Expected: all pass.

---

### Task 4: Make SDK baseline errors fail closed

**Files:**
- Modify: `src/sdk/playwright.ts:48-73`
- Create: `src/sdk/playwright.test.ts`
- Modify: `README.md:318-329`

**Interfaces:**
- Consumes: `checkAgainstBaseline(page, name, opts): Promise<BaselineVerdict>`.
- Produces: `baselineMissing: true` only for filesystem code `ENOENT`; all other read failures reject.

- [ ] **Step 1: Write failing SDK tests**

Use a temporary project root and a type-only dummy `Page` because neither test should reach page capture.

Test that a missing baseline resolves to `changed:false` and `baselineMissing:true`.

Create `.vlm-diff/baseline/home.png` as a directory so `readFile` fails with a non-ENOENT filesystem error; assert the call rejects instead of returning a clean verdict. Clean up each temporary root.

- [ ] **Step 2: Run tests and verify RED**

Run: `npm run build && node --test dist/sdk/playwright.test.js`
Expected: the non-ENOENT case currently resolves to `baselineMissing:true`.

- [ ] **Step 3: Implement the error-code guard and update usage docs**

In the catch block, rethrow unless `(err as NodeJS.ErrnoException).code === "ENOENT"`. Preserve the existing missing-baseline result otherwise.

Update the README example to throw or otherwise handle `baselineMissing` before checking `changed`, and document that other baseline read errors reject.

- [ ] **Step 4: Run the SDK test and verify GREEN**

Run: `npm run build && node --test dist/sdk/playwright.test.js`
Expected: both tests pass.

---

### Task 5: Correct MCP privacy copy and Action missing-baseline behavior

**Files:**
- Modify: `README.md` (MCP/privacy, Action behavior, current test count)
- Modify: `src/mcp/server.ts:94-109,145-155`
- Modify: `action.yml:64-110`
- Modify: `.github/workflows/ci.yml:71-90`

**Interfaces:**
- Consumes: existing `include_images` option and Action `steps.check.outputs` contract.
- Produces: missing Action baseline writes `{"exitCode":2,"pages":[]}` to `/tmp/vlm-diff-check.json`, outputs `exit_code=2` and `fail=1`, then fails in the existing policy step.

- [ ] **Step 1: Correct MCP data-flow documentation**

State that direct VLM escalation sends cropped regions to the configured provider, while MCP `diff_screenshots` returns the full before and annotated after frames and `snapshot_url` returns a full screenshot to the MCP host. Explain that a cloud-hosted agent may forward those images to its model service. Mention `include_images:false` for text-only diff responses.

Update the two MCP tool descriptions consistently without changing runtime behavior.

- [ ] **Step 2: Implement fail-closed missing-baseline Action behavior**

In the no-baseline branch, emit an error, write the exact valid JSON result above, set `exit_code=2` and `fail=1`, and exit the shell step successfully so upload/comment/final-policy steps still run. Preserve the existing clean-baseline path.

Add an Action CI scenario after the clean-baseline smoke: move the baseline away, run the composite action with `continue-on-error: true` and `post-comment: "false"`, then assert step outcome `failure`, output exit code `2`, and parse `/tmp/vlm-diff-check.json` with Node to verify `exitCode === 2` and a `pages` array.

Document the missing-baseline behavior in README. Update README's unit-test count from the final `npm test` output rather than assuming a count.

- [ ] **Step 3: Validate documentation and workflow shape locally**

Run: `npm run docs:assert`
Expected: pass. The new GitHub Action scenario is not claimed as executed locally.

---

### Task 6: Full offline regression verification

**Files:**
- Modify only files required to fix failures caused by Tasks 1–5.

- [ ] **Step 1: Run the complete unit suite**

Run: `npm test`
Expected: build succeeds and every test passes with zero failures.

- [ ] **Step 2: Regenerate data and run offline gates**

Run, in order:

```bash
npm run dataset:gen
npm run docs:assert
VLM_DIFF_BUDGET_USD=0 npm run replay:assert
VLM_DIFF_BUDGET_USD=0 npm run mcp:smoke
```

Expected: 193 pairs generated; docs assertion passes; deterministic replay remains at or below the 5% escalation gate; MCP handshake, structured content, and image smoke checks pass without paid calls.

- [ ] **Step 3: Inspect the final diff and repository state**

Run: `git status --short && git diff --check && git diff --stat`
Expected: no whitespace errors; only the approved implementation, tests, docs, CI, spec, and plan files are present. Report that the new Action scenario still requires GitHub Actions for end-to-end confirmation.
