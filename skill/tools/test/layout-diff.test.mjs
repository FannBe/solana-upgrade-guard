// Tests for layout-diff. Run: node --test  (from skill/tools/)
// Zero dependencies — uses the built-in node:test runner.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, "..", "layout-diff.mjs");
const FIX = join(here, "..", "fixtures");

// Run the CLI, capturing stdout + exit code (execFileSync throws on non-zero).
function diff(oldF, newF, extra = []) {
  const args = [CLI, join(FIX, oldF), join(FIX, newF), ...extra];
  try {
    const out = execFileSync("node", args, { encoding: "utf8" });
    return { code: 0, out };
  } catch (e) {
    return { code: e.status, out: (e.stdout || "") + (e.stderr || "") };
  }
}

test("safe append: exit 0, flagged as CAUTION not BREAKING", () => {
  const { code, out } = diff("vault-v1.idl.json", "vault-v2-safe.idl.json");
  assert.equal(code, 0, "appending a field must not be a breaking exit");
  assert.match(out, /createdAt/);
  assert.match(out, /APPENDED/);
  assert.doesNotMatch(out, /\[BLOCK\]/);
});

test("breaking insert + type change: exit 1 with BLOCK findings", () => {
  const { code, out } = diff("vault-v1.idl.json", "vault-v2-breaking.idl.json");
  assert.equal(code, 1, "a middle-insert / size change must fail the gate");
  assert.match(out, /\[BLOCK\]/);
  assert.match(out, /delegate/, "should flag the inserted delegate field");
  assert.match(out, /INSERTED in the middle/);
  assert.match(out, /amount/, "should flag the u64->u128 size change");
  assert.match(out, /UNSAFE/);
});

test("identical IDLs: exit 0, all OK", () => {
  const { code, out } = diff("vault-v1.idl.json", "vault-v1.idl.json");
  assert.equal(code, 0);
  assert.match(out, /\[OK\]/);
  assert.match(out, /SAFE/);
});

test("reverse (safe -> v1) detects a REMOVED field as breaking", () => {
  const { code, out } = diff("vault-v2-safe.idl.json", "vault-v1.idl.json");
  assert.equal(code, 1);
  assert.match(out, /REMOVED/);
  assert.match(out, /createdAt/);
});

test("--json emits machine-readable output with counts", () => {
  const { out } = diff("vault-v1.idl.json", "vault-v2-breaking.idl.json", ["--json"]);
  const parsed = JSON.parse(out);
  assert.equal(parsed.program, "vault");
  assert.ok(parsed.breaking >= 2, "expect >=2 breaking (insert + size change)");
  assert.ok(Array.isArray(parsed.results));
});

test("--account filter narrows to one account", () => {
  const { out } = diff("vault-v1.idl.json", "vault-v2-breaking.idl.json", ["--json", "--account", "VaultState"]);
  const parsed = JSON.parse(out);
  assert.equal(parsed.results.length, 1);
  assert.equal(parsed.results[0].account, "VaultState");
});

test("format-agnostic: old Anchor IDL (inline type, 'publicKey') == new format", () => {
  // Diffing the legacy-format v1 against the modern-format v1 must show NO changes:
  // the tool normalizes both 'publicKey' (<0.30) and 'pubkey' (>=0.30) and both
  // inline-account-type and types[]-reference shapes to the same layout.
  const { code, out } = diff("vault-v1-oldfmt.idl.json", "vault-v1.idl.json");
  assert.equal(code, 0, "same struct in two IDL formats must be SAFE");
  assert.match(out, /SAFE/);
  assert.doesNotMatch(out, /\[BLOCK\]/);
});

test("old-format detects the same breaking change as new-format", () => {
  const { code, out } = diff("vault-v1-oldfmt.idl.json", "vault-v2-breaking.idl.json");
  assert.equal(code, 1);
  assert.match(out, /delegate/);
  assert.match(out, /amount/);
});

test("nested struct that grows is BREAKING even though its type label is unchanged", () => {
  // Fees { makerBps, takerBps } (4B) -> adds protocolBps (6B). The field 'fees'
  // keeps label 'Fees' but its layout grew — must still be flagged.
  const { code, out } = diff("complex-v1.idl.json", "complex-v2.idl.json");
  assert.equal(code, 1);
  assert.match(out, /fees/);
  assert.match(out, /nested type 'Fees' changed size 4B -> 6B/);
});

test("array resize [u8;32]->[u8;64] is BREAKING", () => {
  const { out } = diff("complex-v1.idl.json", "complex-v2.idl.json", ["--json"]);
  const parsed = JSON.parse(out);
  const market = parsed.results.find((r) => r.account === "Market");
  const oracle = market.findings.find((f) => f.field === "oracle");
  assert.ok(oracle && oracle.severity === "BREAKING", "oracle array resize must be BREAKING");
});

test("dynamic field (string) present does not crash and identical struct is SAFE", () => {
  // complex-v1 ends in a `label: string`; diffing it against itself must be clean.
  const { code, out } = diff("complex-v1.idl.json", "complex-v1.idl.json");
  assert.equal(code, 0);
  assert.match(out, /SAFE/);
});

test("rename (same type + offset) is WARN, not BREAKING: exit 0", () => {
  // authority -> owner, same pubkey at the same offset. Borsh stores no names,
  // so the bytes decode identically. Must be flagged for review but NOT block.
  const { code, out } = diff("vault-v1.idl.json", "vault-v2-rename.idl.json");
  assert.equal(code, 0, "a pure rename must not fail the gate");
  assert.match(out, /RENAMED 'authority' -> 'owner'/);
  assert.doesNotMatch(out, /\[BLOCK\]/);
  assert.match(out, /SAFE/);
});

test("rename alongside a real break: rename is WARN, break still BLOCKs (exit 1)", () => {
  // vault-v2-breaking renames nothing but inserts+resizes; pair a rename with a
  // genuine size change to prove rename detection doesn't mask a real break.
  const { code, out } = diff("vault-v2-rename.idl.json", "vault-v2-breaking.idl.json");
  assert.equal(code, 1);
  assert.match(out, /\[BLOCK\]/);
});

test("pure reorder of same-size fields is BREAKING: exit 1", () => {
  const { code, out } = diff("vault-v1.idl.json", "vault-v2-reorder.idl.json");
  assert.equal(code, 1, "reordering fields must fail the gate");
  assert.match(out, /REORDERED/);
  assert.match(out, /\[BLOCK\]/);
});

test("zero-copy account: warns about repr(C) AND flags the size change", () => {
  const { code, out } = diff("zerocopy-v1.idl.json", "zerocopy-v2.idl.json");
  assert.equal(code, 1, "a size change in a zero-copy account must still BLOCK");
  assert.match(out, /zero-copy/i);
  assert.match(out, /\[BLOCK\]/);
  assert.match(out, /seq/);
});

test("missing args: usage error exit 2", () => {
  const { code } = diff("vault-v1.idl.json", "vault-v1.idl.json", []) ;
  assert.equal(code, 0); // sanity: 2-arg form is valid
  try {
    execFileSync("node", [CLI, join(FIX, "vault-v1.idl.json")], { encoding: "utf8" });
    assert.fail("should have exited non-zero");
  } catch (e) {
    assert.equal(e.status, 2);
  }
});
