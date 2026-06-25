// Tests for account-size. Run: node --test  (from skill/tools/)
// Zero dependencies — uses the built-in node:test runner.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, "..", "account-size.mjs");
const FIX = join(here, "..", "fixtures");

function size(args) {
  try {
    return { code: 0, out: execFileSync("node", [CLI, ...args.map((a) => (a.endsWith(".json") ? join(FIX, a) : a))], { encoding: "utf8" }) };
  } catch (e) {
    return { code: e.status, out: (e.stdout || "") + (e.stderr || "") };
  }
}

test("fixed account size + rent are exact (VaultState = 50 bytes)", () => {
  const { code, out } = size(["vault-v1.idl.json", "--json"]);
  assert.equal(code, 0);
  const v = JSON.parse(out).results.find((r) => r.account === "VaultState");
  // 8 disc + 32 pubkey + 8 u64 + 1 u8 + 1 bool = 50
  assert.equal(v.dataLen, 50);
  assert.equal(v.dynamic, false);
  // rent-exempt = (50 + 128) * 3480 * 2 = 1,238,880
  assert.equal(v.rentLamports, 1238880);
});

test("delta mode reports realloc bytes + extra rent for an appended field", () => {
  const { out } = size(["vault-v2-safe.idl.json", "--vs", "vault-v1.idl.json", "--json"]);
  const v = JSON.parse(out).results.find((r) => r.account === "VaultState");
  assert.equal(v.dataLen, 58, "appending i64 grows 50 -> 58");
  assert.equal(v.delta.bytes, 8);
  // extra rent = 8 * 3480 * 2 = 55,680
  assert.equal(v.delta.extraRentLamports, 55680);
});

test("delta of an identical IDL is zero bytes (no realloc)", () => {
  const { out } = size(["vault-v1.idl.json", "--vs", "vault-v1.idl.json", "--json"]);
  const v = JSON.parse(out).results.find((r) => r.account === "VaultState");
  assert.equal(v.delta.bytes, 0);
  assert.equal(v.delta.extraRentLamports, 0);
});

test("dynamic account (trailing string) reports a fixed prefix, flagged dynamic", () => {
  const { code, out } = size(["complex-v1.idl.json", "--account", "Market", "--json"]);
  assert.equal(code, 0);
  const m = JSON.parse(out).results.find((r) => r.account === "Market");
  // 8 disc + 32 + 4 (Fees) + 32 ([u8;32]) + 8 = 84 fixed prefix, then `label: string`
  assert.equal(m.dataLen, 84);
  assert.equal(m.dynamic, true);
});

test("human report prints rent and the realloc delta line", () => {
  const { out } = size(["vault-v2-safe.idl.json", "--vs", "vault-v1.idl.json"]);
  assert.match(out, /rent-exempt minimum/);
  assert.match(out, /\+8 bytes \(50 -> 58\)/);
  assert.match(out, /extra rent per existing account/);
});

test("missing args: usage error exit 2", () => {
  try {
    execFileSync("node", [CLI], { encoding: "utf8" });
    assert.fail("should have exited non-zero");
  } catch (e) {
    assert.equal(e.status, 2);
  }
});
