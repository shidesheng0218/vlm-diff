#!/usr/bin/env tsx
/**
 * Offline, isolated benchmark for the v0.10 computed-style and ARIA additions.
 *
 * This intentionally does not touch data/dataset.json or the historical 193-pair
 * replay. Each case resets a Chromium fixture and runs the production
 * snapshotDom -> diffPair path. The comparison arm removes only the new optional
 * snapshot fields and reuses the same PNGs and diff engine; it is not an old binary.
 * No provider/API key is used.
 *
 * Usage:
 *   npm run replay:specialized
 */

import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium, type Page } from "playwright";
import { diffPair, type DiffVerdict } from "../src/core/diff.js";
import { snapshotDom } from "../src/snapshot/capture.js";
import { parseSnapshot, type DomNode } from "../src/detect/dom-diff.js";
import { detect } from "../src/detect/regions.js";

const VIEWPORT = { width: 640, height: 360 };
const OUT = "results/specialized-replay.json";

const HTML = `<!doctype html>
<html><head><style>
  * { box-sizing: border-box; }
  body { margin: 0; padding: 24px; font: 16px/1.4 Arial, sans-serif; color: #172033; background: #fff; }
  main { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; width: 560px; }
  .card { border: 1px solid #ccd3df; border-radius: 8px; padding: 16px; min-height: 100px; }
  #visual { width: 180px; height: 48px; background: #2563eb; color: white; padding: 12px; }
  #panel { margin-top: 12px; padding: 8px; background: #eef2ff; }
</style></head><body>
  <main>
    <section class="card">
      <button id="toggle" aria-expanded="true" aria-controls="panel">Toggle panel</button>
      <input id="email" aria-label="Email" placeholder="Email">
      <div id="panel">Panel content</div>
    </section>
    <section class="card">
      <div id="visual">Visual target</div>
    </section>
  </main>
</body></html>`;

type Case = {
  id: string;
  expectedField: string;
  target: string;
  description: string;
  pixelChange: boolean;
  attributeValues?: [before: string | undefined, after: string | undefined];
  apply: (page: Page) => Promise<void>;
  descriptionPattern: RegExp;
  a11yPattern?: RegExp;
};

const CASES: Case[] = [
  {
    id: "computed-transform",
    expectedField: "transform", target: "visual", pixelChange: true,
    description: "computed transform changes",
    apply: (page) => page.evaluate(() => { (document.querySelector("#visual") as HTMLElement).style.transform = "translateX(12px)"; }),
    descriptionPattern: /transform changed from none to matrix\(1, 0, 0, 1, 12, 0\)/,
  },
  {
    id: "computed-filter",
    expectedField: "filter", target: "visual", pixelChange: true,
    description: "computed filter changes",
    apply: (page) => page.evaluate(() => { (document.querySelector("#visual") as HTMLElement).style.filter = "blur(2px)"; }),
    descriptionPattern: /filter changed from none to blur\(2px\)/,
  },
  {
    id: "computed-outline",
    expectedField: "outline", target: "visual", pixelChange: true,
    description: "computed outline changes without geometry changes",
    apply: (page) => page.evaluate(() => { (document.querySelector("#visual") as HTMLElement).style.outline = "2px solid rgb(220, 38, 38)"; }),
    descriptionPattern: /outline changed from .* to rgb\(220, 38, 38\) (?:solid 2px|2px solid)/,
  },
  {
    id: "computed-clip-path",
    expectedField: "clipPath", target: "visual", pixelChange: true,
    description: "computed clip path changes",
    apply: (page) => page.evaluate(() => { (document.querySelector("#visual") as HTMLElement).style.clipPath = "inset(10%)"; }),
    descriptionPattern: /clip path changed from none to inset\(10%\)/,
  },
  {
    id: "aria-expanded-collapse",
    expectedField: "a11y:aria-expanded", target: "toggle", pixelChange: false,
    attributeValues: ["true", "false"],
    description: "expanded state flips to false without changing pixels",
    apply: (page) => page.evaluate(() => { document.querySelector("#toggle")!.setAttribute("aria-expanded", "false"); }),
    descriptionPattern: /aria-expanded changed from "true" to "false"/,
    a11yPattern: /aria-expanded changed from expanded to collapsed/i,
  },
  {
    id: "aria-invalid-added",
    expectedField: "a11y:aria-invalid", target: "email", pixelChange: false,
    attributeValues: [undefined, "true"],
    description: "invalid state is added",
    apply: (page) => page.evaluate(() => { document.querySelector("#email")!.setAttribute("aria-invalid", "true"); }),
    descriptionPattern: /aria-invalid set to "true"/,
    a11yPattern: /aria-invalid set to true/i,
  },
  {
    id: "aria-controls-removed",
    expectedField: "a11y:aria-controls", target: "toggle", pixelChange: false,
    attributeValues: ["panel", undefined],
    description: "controlled relationship is removed",
    apply: (page) => page.evaluate(() => { document.querySelector("#toggle")!.removeAttribute("aria-controls"); }),
    descriptionPattern: /accessibility state.*aria-controls removed/i,
  },
  {
    id: "element-class-identity",
    expectedField: "className", target: "visual", pixelChange: false,
    description: "CSS class identity changes",
    apply: (page) => page.evaluate(() => { document.querySelector("#visual")!.classList.add("state-active"); }),
    descriptionPattern: /CSS class changed from "\(none\)" to "state-active"/,
  },
];

function changedFields(verdict: DiffVerdict): string[] {
  return verdict.regions.flatMap((region) => region.evidence?.domChangedFields ?? []);
}

async function runCase(page: Page, testCase: Case) {
  await page.setContent(HTML);
  const beforePng = await page.screenshot();
  const domBefore = await snapshotDom(page);
  await testCase.apply(page);
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  const afterPng = await page.screenshot();
  const domAfter = await snapshotDom(page);
  const verdict = await diffPair(beforePng, afterPng, domBefore, domAfter);
  const legacyVerdict = await diffPair(beforePng, afterPng, stripV010Fields(domBefore), stripV010Fields(domAfter));
  const fields = changedFields(verdict);
  const description = verdict.regions.map((r) => r.description ?? "").join(" | ");
  const a11yImpact = verdict.regions.map((r) => r.a11yImpact ?? "").filter(Boolean).join(" | ");

  assert.equal(verdict.changed, true, `${testCase.id}: change was not detected`);
  assert.ok(verdict.regions.length > 0, `${testCase.id}: no candidate region`);
  assert.ok(verdict.regions.every((r) => r.route === "deterministic"), `${testCase.id}: unexpectedly escalated: ${JSON.stringify(verdict.regions)}`);
  assert.equal(verdict.pendingEscalations, 0, `${testCase.id}: pending escalation`);
  assert.ok(fields.includes(testCase.expectedField), `${testCase.id}: missing ${testCase.expectedField}; got ${fields.join(", ")}`);
  assert.match(description, testCase.descriptionPattern, `${testCase.id}: unexpected description: ${description}`);
  if (testCase.a11yPattern) assert.match(a11yImpact, testCase.a11yPattern, `${testCase.id}: missing a11y impact: ${a11yImpact}`);
  const beforeNode = parseSnapshot(domBefore).find((node) => node.id === testCase.target)!;
  const afterNode = parseSnapshot(domAfter).find((node) => node.id === testCase.target)!;
  assert.ok(beforeNode && afterNode, `${testCase.id}: target #${testCase.target} missing from snapshot`);
  const snapshotValue = (node: DomNode): string | undefined => {
    if (testCase.expectedField.startsWith("a11y:")) return node.a11yAttrs?.[testCase.expectedField.slice(5)];
    if (testCase.expectedField === "className") return node.className;
    return node.style[testCase.expectedField as keyof DomNode["style"]];
  };
  const beforeValue = snapshotValue(beforeNode);
  const afterValue = snapshotValue(afterNode);
  assert.notEqual(beforeValue, afterValue, `${testCase.id}: capture did not change ${testCase.expectedField}`);
  if (testCase.attributeValues) {
    assert.equal(beforeValue, testCase.attributeValues[0], `${testCase.id}: unexpected before attribute value`);
    assert.equal(afterValue, testCase.attributeValues[1], `${testCase.id}: unexpected after attribute value`);
  }
  const legacyEscalated = legacyVerdict.regions.some((r) => r.route === "vlm");
  const legacyDeterministic = legacyVerdict.regions.length > 0 && legacyVerdict.regions.every((r) => r.route === "deterministic");
  if (testCase.expectedField.startsWith("a11y:")) {
    assert.equal(legacyVerdict.changed, false, `${testCase.id}: stripped legacy snapshot should not observe the new ARIA change`);
  } else if (testCase.expectedField !== "className") {
    assert.ok(legacyEscalated, `${testCase.id}: stripped legacy snapshot should route the visual change to VLM`);
  }

  return {
    id: testCase.id,
    description: testCase.description,
    detected: true,
    deterministic: true,
    escalated: false,
    changedFields: fields,
    output: description,
    a11yImpact: a11yImpact || undefined,
    pixelChangedFraction: verdict.pixelChangedFraction,
    legacyDetected: legacyVerdict.changed,
    legacyDeterministic,
    legacyEscalated,
  };
}

function stripV010Fields(snapshotJson: string): string {
  const nodes = JSON.parse(snapshotJson) as Array<Record<string, unknown>>;
  return JSON.stringify(nodes.map((node) => {
    const copy = { ...node };
    const style = { ...((copy.style ?? {}) as Record<string, unknown>) };
    for (const key of ["transform", "filter", "backdropFilter", "mixBlendMode", "textDecorationLine", "letterSpacing", "lineHeight", "whiteSpace", "objectFit", "objectPosition", "zIndex", "outline", "clipPath"]) delete style[key];
    copy.style = style;
    delete copy.a11yAttrs;
    return copy;
  }));
}

async function runCompatibilityProbe(page: Page) {
  await page.setContent(HTML);
  const png = await page.screenshot();
  const modern = await snapshotDom(page);
  const legacy = stripV010Fields(modern);
  const semanticOnlyBefore = JSON.parse(modern) as Array<Record<string, unknown>>;
  const semanticOnlyAfter = JSON.parse(modern) as Array<Record<string, unknown>>;
  const targetBefore = semanticOnlyBefore.find((n) => n.id === "toggle")!;
  const targetAfter = semanticOnlyAfter.find((n) => n.id === "toggle")!;
  targetBefore.a11yAttrs = {};
  targetAfter.a11yAttrs = { "aria-expanded": "false" };

  const mixed = await diffPair(png, png, JSON.stringify(semanticOnlyBefore), JSON.stringify(semanticOnlyAfter));
  const oldToModern = await diffPair(png, png, legacy, modern);
  const rawDetection = detect(legacy, modern, png, png);
  assert.equal(mixed.changed, true, "semantic presence change should be detected when both snapshots opt in");
  assert.ok(changedFields(mixed).includes("a11y:aria-expanded"), "semantic presence evidence missing");
  assert.equal(oldToModern.changed, false, "old snapshot fields caused a phantom diff");
  assert.equal(rawDetection.domChangeCount, 0, "old-to-modern compatibility probe produced DOM changes");

  return {
    id: "compatibility",
    detected: true,
    deterministic: true,
    oldToModernPhantomDiff: false,
    optedInPresenceChangeDetected: true,
  };
}

async function main() {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  const cases = [];
  try {
    for (const testCase of CASES) cases.push(await runCase(page, testCase));
    const unchangedBefore = await page.screenshot();
    const unchangedDom = await snapshotDom(page);
    const unchanged = await diffPair(unchangedBefore, unchangedBefore, unchangedDom, unchangedDom);
    assert.equal(unchanged.changed, false, "unchanged pair became a false positive");
    assert.equal(unchanged.regions.length, 0, "unchanged pair returned regions");
    const compatibility = await runCompatibilityProbe(page);

    const report = {
      benchmark: "computed-style-and-a11y-v0.10",
      generatedAt: new Date().toISOString(),
      apiCalls: 0,
      positiveCases: CASES.length,
      detected: cases.filter((c) => c.detected).length,
      deterministic: cases.filter((c) => c.deterministic).length,
      escalated: cases.filter((c) => c.escalated).length,
      falsePositives: 0,
      cases,
      unchanged: { detected: false, regions: 0 },
      compatibility,
    };
    assert.equal(report.falsePositives, 0);
    const resultById = new Map(cases.map((result) => [result.id, result]));
    assert.ok(CASES.filter((c) => c.expectedField !== "className" && !c.expectedField.startsWith("a11y:"))
      .every((c) => resultById.get(c.id)?.legacyEscalated), "legacy style ablation did not exercise expected routing gap");
    assert.ok(CASES.filter((c) => c.expectedField.startsWith("a11y:"))
      .every((c) => !resultById.get(c.id)?.legacyDetected), "legacy ablation unexpectedly detected ARIA-only changes");
    await mkdir("results", { recursive: true });
    await writeFile(OUT, `${JSON.stringify(report, null, 2)}\n`);

    console.log(`Specialized replay over ${CASES.length} positive cases (0 API calls)`);
    console.log(`detected:      ${report.detected}/${report.positiveCases} (100.0%)`);
    console.log(`deterministic: ${report.deterministic}/${report.positiveCases} (100.0%)`);
    console.log(`escalated:     ${report.escalated}/${report.positiveCases} (0.0%)`);
    console.log(`false positives: 0/1 unchanged pairs`);
    console.log("legacy compatibility: no phantom diff; opted-in ARIA presence change detected");
    console.log(`Report: ${OUT}`);
  } finally {
    await page.close();
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
