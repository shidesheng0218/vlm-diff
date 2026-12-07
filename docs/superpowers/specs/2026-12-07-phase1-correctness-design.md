# Phase 1 correctness hardening design

Date: 2026-12-07
Status: approved (approach A)

## Intent

Fix the confirmed correctness and trust-boundary issues in the existing production paths. This phase adds no user-facing features and makes no paid model calls.

## Goals

- Deliver attached-media context to the actual VLM system prompt and include it in cache identity.
- Correct shrink severity and avoid unsupported `cosmetic` defaults for VLM text/geometry changes.
- Detect empty-valued boolean attribute transitions such as `disabled=""`.
- Reject invalid `maxRegions` values with a clear error instead of dereferencing an empty result.
- Document the MCP host image data flow accurately.
- Make missing Action baselines and non-ENOENT SDK baseline failures fail closed.
- Add regression coverage through production `diffPair`, plus SDK tests and an Action CI scenario.

## Non-goals / anti-goals

- No new VLM response schema or model-driven severity extraction.
- No change to the MCP default of returning image blocks.
- No new dependencies, live API evaluation, fine-tuning, dashboard, or cross-browser work.
- No git commit or push unless separately requested.

## Approaches

### A — minimal extension of existing data flow (selected)

Add optional context to the existing classification hint, optional presence metadata to attribute changes, and conservative severity fallbacks. Preserve existing public defaults and the historical eval orchestration.

Trade-off: VLM text/geometry changes without structured evidence become `moderate`; the tool does not infer `breaking` from free-form descriptions.

### B — expand the VLM JSON protocol (rejected for this phase)

Ask the model for before/after values and geometry deltas. This could support more precise severity but changes prompts, cache behavior, and eval contracts, making it new protocol work rather than a minimal correctness fix.

## Design

### Media context

Add optional context text to the existing candidate/classification hint path. `diffPair` places `mediaHintText(host)` on attached regions. `classifyDetectedRegions` forwards it even when there are no DOM changed fields. `buildSystemPrompt` appends it, and the existing serialized hint cache key naturally isolates entries by context. Final descriptions retain their current format.

### Severity

Use before dimensions `after - signed delta` for resize calculations. Preserve evidence when scoring VLM regions. With no text values or rect delta, text/spatial/size changes fall back to `moderate`; existing add/remove and evidence-backed rules remain unchanged.

### Boolean attributes

Compare attribute key presence as well as string values. Add optional before/after presence metadata to `FieldChange`, preserving compatibility with old snapshots. Description and a11y logic use presence metadata when available and legacy value-based behavior otherwise.

### maxRegions

Validate the production `diffPair` option as a positive integer before detection. Invalid values throw a clear error. The separate historical eval orchestration is unchanged.

### MCP privacy

Update README and MCP tool descriptions to distinguish direct VLM escalation (cropped regions) from MCP image blocks (full frames returned to the host, which may forward them to its model service). Keep `include_images` default behavior unchanged.

### Action and SDK

For a missing Action baseline, emit a valid empty-page JSON result with exit code 2, set the failed output, and let the existing final policy step fail the Action. Add a CI scenario asserting this fail-closed behavior.

For the Playwright SDK, return `baselineMissing` only for `ENOENT`; rethrow other filesystem errors. Update the README example to handle `baselineMissing` explicitly.

## Verification

Use test-first red/green steps. Production `diffPair` tests cover media prompt content, VLM severity, empty-disabled regression, and invalid region caps. A severity unit test covers shrink math. SDK tests cover ENOENT versus non-ENOENT errors. Run the full unit suite, docs assertion, offline router replay, and MCP smoke test. The new Action scenario requires GitHub Actions for end-to-end execution and must be reported separately if not run locally.
