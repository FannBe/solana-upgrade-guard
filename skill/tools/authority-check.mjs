#!/usr/bin/env node
// solana-upgrade-guard :: authority-check
// Inspects who can UPGRADE a deployed program — live from an RPC node, or offline
// from a captured account snapshot. Zero dependencies — plain Node >= 18 (global fetch).
//
// Why this exists:
//   layout-diff protects the DATA across an upgrade. This protects the KEYS: a
//   program whose upgrade authority is a single hot wallet is one leaked key away
//   from a total takeover (attacker ships malicious bytecode to every account).
//   This decodes the BPF Upgradeable Loader state and tells you whether the
//   authority is a wallet/EOA, a program-owned account (likely a multisig), or
//   None (immutable) — and can GATE a deploy on "must be a multisig".
//
// Usage:
//   node authority-check.mjs <PROGRAM_ID> [--rpc <url>] [--expect <PUBKEY>]
//                            [--require-multisig] [--json]
//   node authority-check.mjs --snapshot <file.json> [--expect ..] [--require-multisig] [--json]
//
// Exit codes:
//   0  authority resolved and acceptable (or only a WARN/CAUTION)
//   1  GATE failed: --expect mismatch, or --require-multisig and authority is a wallet/EOA
//   2  usage / RPC / parse error, or the account is not an upgradeable-loader account

import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const LOADER = "BPFLoaderUpgradeab1e11111111111111111111111";
const SYSTEM = "11111111111111111111111111111111";
const SQUADS_V4 = "SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf"; // Squads Protocol v4 (mainnet)
const DEFAULT_RPC = "https://api.mainnet-beta.solana.com";

// Canonical base58 (Bitcoin/Solana alphabet). Matches bs58/base-x exactly,
// including the all-zero edge case (32 zero bytes -> 32 '1's = System Program).
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58(source) {
  if (source.length === 0) return "";
  const digits = [0];
  for (let i = 0; i < source.length; i++) {
    let carry = source[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) { digits.push(carry % 58); carry = (carry / 58) | 0; }
  }
  let out = "";
  for (let k = 0; source[k] === 0 && k < source.length - 1; k++) out += "1";
  for (let q = digits.length - 1; q >= 0; q--) out += B58[digits[q]];
  return out;
}

function base58decode(str) {
  const map = {}; for (let i = 0; i < B58.length; i++) map[B58[i]] = i;
  const bytes = [0];
  for (const ch of str) {
    let c = map[ch];
    if (c === undefined) fail(2, `invalid base58 character '${ch}' in ${str}`);
    for (let j = 0; j < bytes.length; j++) { c += bytes[j] * 58; bytes[j] = c & 0xff; c >>= 8; }
    while (c > 0) { bytes.push(c & 0xff); c >>= 8; }
  }
  let zeros = 0; for (const ch of str) { if (ch === "1") zeros++; else break; }
  const out = []; for (let i = 0; i < zeros; i++) out.push(0);
  for (let k = bytes.length - 1; k >= 0; k--) out.push(bytes[k]);
  return Buffer.from(out);
}

// ed25519 "off-curve" test + findProgramAddress — needed to derive/verify PDAs
// (a program's ProgramData address, and a Squads multisig's vault). Pure BigInt
// field math over p = 2^255-19; validated against on-chain ground truth in tests.
const ED_P = (1n << 255n) - 19n;
const ED_D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;
const edMod = (a) => { a %= ED_P; return a < 0n ? a + ED_P : a; };
function edPow(b, e) { let r = 1n; b = edMod(b); while (e > 0n) { if (e & 1n) r = edMod(r * b); b = edMod(b * b); e >>= 1n; } return r; }
const ED_I = edPow(2n, (ED_P - 1n) / 4n);
function isOnCurve(bytes) {
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(bytes[i] & (i === 31 ? 0x7f : 0xff));
  if (y >= ED_P) return false;
  const y2 = edMod(y * y), u = edMod(y2 - 1n), v = edMod(ED_D * y2 + 1n), x2 = edMod(u * edPow(v, ED_P - 2n));
  let x = edPow(x2, (ED_P + 3n) / 8n);
  if (edMod(x * x - x2) !== 0n) x = edMod(x * ED_I);
  return edMod(x * x - x2) === 0n;
}
function findProgramAddress(seeds, programIdB58) {
  const pid = base58decode(programIdB58);
  const suffix = Buffer.from("ProgramDerivedAddress", "ascii");
  for (let bump = 255; bump >= 0; bump--) {
    const h = createHash("sha256");
    for (const s of seeds) h.update(s);
    h.update(Buffer.from([bump])); h.update(pid); h.update(suffix);
    const out = h.digest();
    if (!isOnCurve(out)) return { address: base58(out), bump };
  }
  return null;
}
// Squads v4 vault PDA: seeds ["multisig", multisig, "vault", index_u8]. Verified
// end-to-end against mainnet: deriving vault #0 of Kamino's Squads multisig
// reproduces KLend's actual on-chain upgrade authority (see the squads fixture).
function squadsVaultPda(multisigB58, index) {
  return findProgramAddress(
    [Buffer.from("multisig"), base58decode(multisigB58), Buffer.from("vault"), Buffer.from([index & 0xff])],
    SQUADS_V4
  );
}
// Squads v4 Multisig account layout (offsets verified against a live account):
// 8 disc, 32 create_key, 32 config_authority, u16 threshold @72, u32 time_lock,
// u64 transaction_index, u64 stale_transaction_index, Option<Pubkey> rent_collector
// @94, u8 bump, then Vec<Member> (u32 len). Member = Pubkey(32) + permissions(u8).
function decodeSquadsMultisig(buf) {
  if (buf.length < 100) return null;
  const threshold = buf.readUInt16LE(72);
  let off = 94;
  const rentCollectorSome = buf[off] === 1;
  off += 1 + (rentCollectorSome ? 32 : 0);
  off += 1; // bump
  if (off + 4 > buf.length) return { threshold, members: null };
  return { threshold, members: buf.readUInt32LE(off) };
}

function fail(code, msg) { process.stderr.write(`error: ${msg}\n`); process.exit(code); }

// Account source: an RPC node, or a captured snapshot file (for offline / CI use).
//   snapshot: { query?, accounts: { "<addr>": { owner, data_base64 } } }
function makeFetcher({ rpc, snapshot }) {
  if (snapshot) {
    return async (address) => {
      const a = snapshot.accounts?.[address];
      if (!a) return null;
      return { owner: a.owner, data: Buffer.from(a.data_base64 ?? "", "base64") };
    };
  }
  return async (address) => {
    let json;
    try {
      const res = await fetch(rpc, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: [address, { encoding: "base64" }] }),
      });
      json = await res.json();
    } catch (e) {
      fail(2, `RPC request failed (${rpc}): ${e.message}`);
    }
    if (json.error) fail(2, `RPC error for ${address}: ${json.error.message}`);
    const v = json.result?.value;
    if (!v) return null;
    return { owner: v.owner, data: Buffer.from(v.data[0], "base64") };
  };
}

// Decode an UpgradeableLoaderState account by its bincode variant tag (u32 LE).
function decodeLoaderState(buf) {
  if (buf.length < 4) return { kind: "unknown" };
  const tag = buf.readUInt32LE(0);
  if (tag === 1) { // Buffer { authority: Option<Pubkey> }
    const some = buf[4] === 1;
    return { kind: "buffer", authority: some ? base58(buf.subarray(5, 37)) : null };
  }
  if (tag === 2) { // Program { programdata_address: Pubkey }
    return { kind: "program", programdata: base58(buf.subarray(4, 36)) };
  }
  if (tag === 3) { // ProgramData { slot: u64, upgrade_authority: Option<Pubkey> }
    const slot = Number(buf.readBigUInt64LE(4));
    const some = buf[12] === 1;
    return { kind: "programdata", slot, authority: some ? base58(buf.subarray(13, 45)) : null };
  }
  return { kind: "unknown", tag };
}

async function resolve(get, query) {
  const acc = await get(query);
  if (!acc) fail(2, `account not found: ${query}`);
  if (acc.owner !== LOADER) fail(2, `${query} is not owned by the BPF Upgradeable Loader (owner=${acc.owner}). Is it a non-upgradeable / closed program?`);
  const state = decodeLoaderState(acc.data);

  if (state.kind === "program") {
    const pd = await get(state.programdata);
    if (!pd) fail(2, `programdata account ${state.programdata} not found`);
    const pdState = decodeLoaderState(pd.data);
    if (pdState.kind !== "programdata") fail(2, `expected ProgramData at ${state.programdata}, got ${pdState.kind}`);
    return { type: "program", program: query, programdata: state.programdata, slot: pdState.slot, authority: pdState.authority };
  }
  if (state.kind === "programdata") {
    return { type: "programdata", programdata: query, slot: state.slot, authority: state.authority };
  }
  if (state.kind === "buffer") {
    return { type: "buffer", buffer: query, authority: state.authority };
  }
  fail(2, `${query} is an upgradeable-loader account of an unrecognized kind (tag=${state.tag})`);
}

async function classifyAuthority(get, authority) {
  if (authority == null) return { authority: null, custody: "immutable" };
  // On-curve vs off-curve is the real discriminator. A single keypair / hot
  // wallet is an ed25519 point (ON curve). A program-derived address — including
  // a Squads vault, which is system-owned with no data — is OFF curve and has NO
  // private key, so it can't be a "single leaked key" risk. (Verified on-chain:
  // Kamino's KLend authority is a 5-of-10 Squads vault that is system-owned + 0
  // data — classifying it by owner alone would falsely call it a hot wallet.)
  const onCurve = isOnCurve(base58decode(authority));
  const acc = await get(authority);
  const owner = acc ? acc.owner : null;
  if (!onCurve) {
    if (owner && owner !== SYSTEM) return { authority, custody: "program-owned", ownerProgram: owner, onCurve };
    return { authority, custody: "pda", ownerProgram: owner, onCurve }; // off-curve PDA (e.g. a vault)
  }
  if (owner == null || owner === SYSTEM) return { authority, custody: "wallet", ownerProgram: owner, onCurve };
  return { authority, custody: "program-owned", ownerProgram: owner, onCurve }; // on-curve but program-owned (unusual)
}

async function run() {
  const args = process.argv.slice(2);
  const flags = new Set(args.filter((a) => a.startsWith("--")));
  const val = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
  const snapshotPath = val("--snapshot");
  const rpc = val("--rpc") || DEFAULT_RPC;
  const expect = val("--expect");
  const multisig = val("--multisig");
  const minThreshold = val("--min-threshold") != null ? Number(val("--min-threshold")) : null;
  const requireMultisig = flags.has("--require-multisig");
  const json = flags.has("--json");
  const optionFlags = new Set(["--snapshot", "--rpc", "--expect", "--multisig", "--min-threshold"]);
  const positional = args.filter((a, i) => !a.startsWith("--") && !optionFlags.has(args[i - 1]));
  const query = positional[0] || (snapshotPath ? null : null);

  if (flags.has("--help") || (!snapshotPath && !query)) {
    process.stderr.write(
      "solana-upgrade-guard :: authority-check\n\n" +
        "Usage:\n" +
        "  node authority-check.mjs <PROGRAM_ID> [--rpc <url>] [--expect <PUBKEY>]\n" +
        "                           [--require-multisig] [--multisig <PUBKEY> [--min-threshold N]] [--json]\n" +
        "  node authority-check.mjs --snapshot <file.json> [ ...same flags... ]\n\n" +
        "Resolves who can upgrade a deployed program (wallet/EOA, program-owned/multisig, or immutable).\n" +
        "--multisig asserts the authority is a vault of that Squads v4 multisig and reports its M-of-N threshold;\n" +
        "--min-threshold N fails the gate if the multisig threshold is below N.\n" +
        "Exit: 0 = ok/warn, 1 = gate failed, 2 = error\n"
    );
    process.exit(flags.has("--help") ? 0 : 2);
  }

  let snapshot = null;
  if (snapshotPath) {
    try { snapshot = JSON.parse(readFileSync(snapshotPath, "utf8")); }
    catch (e) { fail(2, `cannot read/parse snapshot: ${snapshotPath}\n  ${e.message}`); }
  }
  const target = query || snapshot.query;
  if (!target) fail(2, "no program id given and snapshot has no `query` field");

  const get = makeFetcher({ rpc, snapshot });
  const resolved = await resolve(get, target);
  const cls = await classifyAuthority(get, resolved.authority);

  // Resolve --multisig (Squads) FIRST so a confirmed vault link can inform the
  // custody finding (a confirmed vault shouldn't also read as an unexplained PDA).
  let multisigInfo = null, multisigError = null;
  if (multisig) {
    const ms = await get(multisig);
    if (!ms) multisigError = `--multisig ${multisig} not found on this source.`;
    else if (ms.owner !== SQUADS_V4) multisigError = `--multisig ${multisig} is not a Squads v4 account (owner=${ms.owner}).`;
    else {
      const dec = decodeSquadsMultisig(ms.data);
      let matched = -1;
      for (let i = 0; i <= 20; i++) { if (squadsVaultPda(multisig, i)?.address === resolved.authority) { matched = i; break; } }
      multisigInfo = { multisig, threshold: dec?.threshold ?? null, members: dec?.members ?? null, linkedVaultIndex: matched >= 0 ? matched : null };
    }
  }
  const multisigLinked = !!(multisigInfo && multisigInfo.linkedVaultIndex != null);

  // Findings + gate.
  const findings = [];
  let gateFail = false;
  if (resolved.type === "buffer") {
    findings.push(cls.custody === "immutable"
      ? { sev: "WARN", msg: "Buffer has NO authority — it cannot be written or closed by anyone; funds in it are stranded." }
      : { sev: "INFO", msg: `Buffer authority is ${cls.authority} (${cls.custody}). Confirm it is YOU before 'solana program deploy --buffer', and that it matches the program's upgrade authority.` });
  } else if (cls.custody === "immutable") {
    findings.push({ sev: "CAUTION", msg: "Program is IMMUTABLE (upgrade authority = None). It can never be upgraded or patched — safe from key compromise, but you also cannot fix a bug. Confirm this is intentional." });
  } else if (cls.custody === "wallet") {
    findings.push({ sev: "WARN", msg: `Upgrade authority is a WALLET / single keypair (on-curve, system-owned: ${cls.authority}). One leaked key = attacker ships malicious bytecode to every account. Move it to a Squads multisig before this program holds value.` });
    if (requireMultisig) { gateFail = true; findings.push({ sev: "BLOCK", msg: "--require-multisig: authority must be a multisig/PDA or immutable. A single keypair fails the gate." }); }
  } else if (cls.custody === "pda") {
    if (!multisigLinked) findings.push({ sev: "CAUTION", msg: `Upgrade authority ${cls.authority} is an OFF-CURVE PDA — it has no private key, so it is NOT a single hot wallet. It is program-derived, very likely a multisig vault (e.g. Squads). Confirm which program controls it; pass --multisig <PUBKEY> to prove a Squads vault link and check the threshold.` });
  } else if (cls.custody === "program-owned") {
    findings.push({ sev: "OK", msg: `Upgrade authority is a PROGRAM-OWNED account (owner: ${cls.ownerProgram}) — consistent with a multisig/PDA (e.g. Squads). Verify the threshold + signer set are what you expect.` });
  } else {
    findings.push({ sev: "WARN", msg: cls.note || "Authority custody could not be determined." });
  }

  if (expect) {
    if (resolved.authority === expect) findings.push({ sev: "OK", msg: `Authority matches --expect ${expect}.` });
    else { gateFail = true; findings.push({ sev: "BLOCK", msg: `--expect mismatch: expected ${expect}, on-chain authority is ${resolved.authority ?? "(none/immutable)"}. Possible misconfig or compromise — DO NOT proceed.` }); }
  }

  // --multisig findings: prove the authority is a vault of THIS Squads v4 multisig
  // and gate on its M-of-N threshold (a 1-of-1 multisig is no safer than a hot wallet).
  if (multisig) {
    if (multisigError) { gateFail = true; findings.push({ sev: "BLOCK", msg: multisigError }); }
    else if (multisigLinked) {
      findings.push({ sev: "OK", msg: `Authority is vault #${multisigInfo.linkedVaultIndex} of Squads v4 multisig ${multisig} — a ${multisigInfo.threshold}-of-${multisigInfo.members} multisig.` });
      if (minThreshold != null && multisigInfo.threshold != null && multisigInfo.threshold < minThreshold) {
        gateFail = true;
        findings.push({ sev: "BLOCK", msg: `--min-threshold ${minThreshold}: this multisig is only ${multisigInfo.threshold}-of-${multisigInfo.members}. A threshold this low is weak custody.` });
      }
    } else {
      gateFail = true;
      findings.push({ sev: "BLOCK", msg: `--multisig ${multisig}: the on-chain authority ${resolved.authority ?? "(none)"} is NOT a vault (index 0–20) of this multisig. Wrong multisig, or the program isn't controlled by it.` });
    }
  }

  const out = { source: snapshotPath ? "snapshot" : rpc, ...resolved, custody: cls.custody, authorityOwner: cls.ownerProgram ?? null, authorityOnCurve: cls.onCurve ?? null, multisig: multisigInfo, findings, gate: gateFail ? "FAIL" : "PASS" };
  if (json) { process.stdout.write(JSON.stringify(out, null, 2) + "\n"); process.exit(gateFail ? 1 : 0); }
  printReport(out);
  process.exit(gateFail ? 1 : 0);
}

const C = process.stdout.isTTY
  ? { red: (s) => `\x1b[31m${s}\x1b[0m`, yel: (s) => `\x1b[33m${s}\x1b[0m`, grn: (s) => `\x1b[32m${s}\x1b[0m`, dim: (s) => `\x1b[2m${s}\x1b[0m`, bold: (s) => `\x1b[1m${s}\x1b[0m` }
  : { red: (s) => s, yel: (s) => s, grn: (s) => s, dim: (s) => s, bold: (s) => s };
const BADGE = { BLOCK: (s) => C.red("[BLOCK] " + s), WARN: (s) => C.yel("[WARN] " + s), CAUTION: (s) => C.yel("[CAUTION] " + s), OK: (s) => C.grn("[OK] " + s), INFO: (s) => C.dim("[INFO] " + s) };

function printReport(o) {
  const line = "-".repeat(64);
  process.stdout.write(C.bold("\nUPGRADE AUTHORITY CHECK\n"));
  process.stdout.write(`source: ${o.source}\n${line}\n`);
  if (o.type === "buffer") process.stdout.write(`buffer:       ${o.buffer}\n`);
  else {
    if (o.program) process.stdout.write(`program:      ${o.program}\n`);
    process.stdout.write(`programdata:  ${o.programdata}\n`);
    process.stdout.write(`last slot:    ${o.slot}\n`);
  }
  const custodyTag = o.authority == null ? "" : o.custody === "wallet" ? C.dim("  [keypair / on-curve]") : o.custody === "pda" ? C.dim("  [off-curve PDA]") : o.custody === "program-owned" ? C.dim("  [program-owned]") : "";
  process.stdout.write(`authority:    ${o.authority ?? C.bold("(none — IMMUTABLE)")}${o.authorityOwner ? C.dim(`   [owner: ${o.authorityOwner}]`) : ""}${custodyTag}\n`);
  if (o.multisig && o.multisig.threshold != null) {
    const link = o.multisig.linkedVaultIndex != null ? `vault #${o.multisig.linkedVaultIndex}` : C.red("NOT LINKED");
    process.stdout.write(`multisig:     ${o.multisig.multisig}  ${C.bold(`${o.multisig.threshold}-of-${o.multisig.members}`)}  (${link})\n`);
  }
  process.stdout.write(`${line}\n`);
  for (const f of o.findings) process.stdout.write(`  ${BADGE[f.sev](f.msg)}\n`);
  process.stdout.write(`${line}\nverdict: ${o.gate === "FAIL" ? C.red("GATE FAILED") : C.grn("ok")}\n\n`);
}

run();
