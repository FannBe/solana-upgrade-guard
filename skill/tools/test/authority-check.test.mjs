// Tests for authority-check. Run: node --test  (from skill/tools/)
// Hermetic: every case runs against a committed snapshot fixture (no network).
// The `wallet` snapshot holds REAL Token-2022 loader bytes captured from mainnet,
// so these tests also pin the base58 decoder against on-chain ground truth.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, "..", "authority-check.mjs");
const FIX = join(here, "..", "fixtures");
const snap = (f) => join(FIX, f);

function run(args) {
  try {
    return { code: 0, out: execFileSync("node", [CLI, ...args], { encoding: "utf8" }) };
  } catch (e) {
    return { code: e.status, out: (e.stdout || "") + (e.stderr || "") };
  }
}

test("ground truth: decodes the REAL Token-2022 upgrade authority from captured bytes", () => {
  const { code, out } = run(["--snapshot", snap("loader-token2022.snapshot.json"), "--json"]);
  assert.equal(code, 0);
  const o = JSON.parse(out);
  // This exact base58 was the live mainnet authority on capture day — pins base58().
  assert.equal(o.authority, "AeLmXCbPaQHGWRLr2saFsEVfmMNuKnxRAbWCT9P5twgz");
  assert.equal(o.programdata, "DoU57AYuPFu2QU514RktNPG22QhApEjnKxnBcu4BHDTY");
});

test("on-curve check: Token-2022's system-owned authority is an OFF-CURVE PDA, not a hot wallet", () => {
  // Regression for the owner-only-classification bug: AeLmX... is system-owned + 0
  // data, yet off-curve — so it cannot be a single keypair. Must NOT read as a wallet.
  const { code, out } = run(["--snapshot", snap("loader-token2022.snapshot.json"), "--json"]);
  assert.equal(code, 0);
  const o = JSON.parse(out);
  assert.equal(o.custody, "pda");
  assert.equal(o.authorityOnCurve, false);
  assert.doesNotMatch(JSON.stringify(o.findings), /single keypair/);
});

test("off-curve PDA passes --require-multisig (it has no private key — not a hot wallet)", () => {
  const { code } = run(["--snapshot", snap("loader-token2022.snapshot.json"), "--require-multisig"]);
  assert.equal(code, 0);
});

test("genuine ON-CURVE keypair authority is a WARN, and --require-multisig blocks it", () => {
  const def = run(["--snapshot", snap("loader-eoa.snapshot.json"), "--json"]);
  assert.equal(def.code, 0);
  const o = JSON.parse(def.out);
  assert.equal(o.custody, "wallet");
  assert.equal(o.authorityOnCurve, true);
  assert.match(JSON.stringify(o.findings), /single keypair/);

  const gated = run(["--snapshot", snap("loader-eoa.snapshot.json"), "--require-multisig"]);
  assert.equal(gated.code, 1);
  assert.match(gated.out, /GATE FAILED/);
});

test("immutable program: authority None -> CAUTION, exit 0", () => {
  const { code, out } = run(["--snapshot", snap("loader-immutable.snapshot.json"), "--json"]);
  assert.equal(code, 0);
  const o = JSON.parse(out);
  assert.equal(o.authority, null);
  assert.equal(o.custody, "immutable");
});

test("immutable program PASSES --require-multisig (revoked authority can't be compromised)", () => {
  const { code } = run(["--snapshot", snap("loader-immutable.snapshot.json"), "--require-multisig"]);
  assert.equal(code, 0);
});

test("program-owned authority is classified as a multisig/PDA (OK)", () => {
  const { code, out } = run(["--snapshot", snap("loader-multisig.snapshot.json"), "--json"]);
  assert.equal(code, 0);
  const o = JSON.parse(out);
  assert.equal(o.custody, "program-owned");
  // program-owned passes --require-multisig too
  const gated = run(["--snapshot", snap("loader-multisig.snapshot.json"), "--require-multisig"]);
  assert.equal(gated.code, 0);
});

test("--expect matches the real authority (exit 0) and mismatch fails the gate (exit 1)", () => {
  const ok = run(["--snapshot", snap("loader-token2022.snapshot.json"), "--expect", "AeLmXCbPaQHGWRLr2saFsEVfmMNuKnxRAbWCT9P5twgz"]);
  assert.equal(ok.code, 0);
  const bad = run(["--snapshot", snap("loader-token2022.snapshot.json"), "--expect", "So11111111111111111111111111111111111111112"]);
  assert.equal(bad.code, 1);
  assert.match(bad.out, /mismatch/);
});

test("querying a non-loader account errors out (exit 2)", () => {
  // The authority address is system-owned, not a loader account.
  const { code, out } = run(["AeLmXCbPaQHGWRLr2saFsEVfmMNuKnxRAbWCT9P5twgz", "--snapshot", snap("loader-token2022.snapshot.json")]);
  assert.equal(code, 2);
  assert.match(out, /not owned by the BPF Upgradeable Loader/);
});

test("ground truth (independent): derives vault #0 of Kamino's real Squads multisig == KLend's real on-chain authority", () => {
  // GzFgd... comes from Kamino's REAL programdata (not derived here). The tool must
  // independently derive vault #0 of multisig 6hhB... and reproduce it — proving the
  // Squads vault-PDA scheme against data this tool did not generate.
  const { code, out } = run(["--snapshot", snap("loader-kamino-squads.snapshot.json"), "--multisig", "6hhBGCtmg7tPWUSgp3LG6X2rsmYWAc4tNsA6G4CnfQbM", "--json"]);
  assert.equal(code, 0);
  const o = JSON.parse(out);
  assert.equal(o.authority, "GzFgdRJXmawPhGeBsyRCDLx4jAKPsvbUqoqitzppkzkW");
  assert.equal(o.multisig.linkedVaultIndex, 0);
  assert.equal(o.multisig.threshold, 5);
  assert.equal(o.multisig.members, 10);
  assert.equal(o.custody, "pda");
});

test("--multisig confirms the vault link and decodes the real 2-of-3 threshold", () => {
  // Authority is vault #0 of a REAL Squads v4 multisig (captured from mainnet).
  const { code, out } = run(["--snapshot", snap("loader-squads.snapshot.json"), "--multisig", "7gpN3HRz9bnbQPfa9raUeTg4RWbwvRb1rGFP2tQgsU4Q", "--json"]);
  assert.equal(code, 0);
  const o = JSON.parse(out);
  assert.equal(o.multisig.threshold, 2);
  assert.equal(o.multisig.members, 3);
  assert.equal(o.multisig.linkedVaultIndex, 0, "authority must derive as vault #0 of the multisig");
});

test("--min-threshold fails the gate when the multisig is below it (2-of-3 < 3)", () => {
  const bad = run(["--snapshot", snap("loader-squads.snapshot.json"), "--multisig", "7gpN3HRz9bnbQPfa9raUeTg4RWbwvRb1rGFP2tQgsU4Q", "--min-threshold", "3"]);
  assert.equal(bad.code, 1);
  assert.match(bad.out, /only 2-of-3/);
  const ok = run(["--snapshot", snap("loader-squads.snapshot.json"), "--multisig", "7gpN3HRz9bnbQPfa9raUeTg4RWbwvRb1rGFP2tQgsU4Q", "--min-threshold", "2"]);
  assert.equal(ok.code, 0);
});

test("--multisig fails when the authority is NOT a vault of that multisig (hijack/misconfig)", () => {
  // loader-multisig's authority is a non-vault program-owned address; the multisig is present.
  const { code, out } = run(["--snapshot", snap("loader-multisig.snapshot.json"), "--multisig", "7gpN3HRz9bnbQPfa9raUeTg4RWbwvRb1rGFP2tQgsU4Q"]);
  assert.equal(code, 1);
  assert.match(out, /NOT a vault/);
});

test("missing args: usage error exit 2", () => {
  try {
    execFileSync("node", [CLI], { encoding: "utf8" });
    assert.fail("should have exited non-zero");
  } catch (e) {
    assert.equal(e.status, 2);
  }
});
