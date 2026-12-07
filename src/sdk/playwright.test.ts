import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright";
import { checkAgainstBaseline } from "./playwright.js";

async function makeProject(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "vlm-diff-sdk-"));
  await mkdir(join(root, ".vlm-diff", "baseline"), { recursive: true });
  return root;
}

test("checkAgainstBaseline: ENOENT returns baselineMissing", async () => {
  const root = await makeProject();
  try {
    const verdict = await checkAgainstBaseline({} as Page, "home", { root });
    assert.equal(verdict.changed, false);
    assert.equal(verdict.baselineMissing, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("checkAgainstBaseline: non-ENOENT baseline read errors reject", async () => {
  const root = await makeProject();
  try {
    // readFile(directory) fails with EISDIR on supported Node platforms; the
    // SDK must not misreport this broken baseline as a missing one.
    await mkdir(join(root, ".vlm-diff", "baseline", "home.png"));
    await assert.rejects(
      checkAgainstBaseline({} as Page, "home", { root }),
      { code: "EISDIR" },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
