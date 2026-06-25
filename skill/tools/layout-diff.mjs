#!/usr/bin/env node
// solana-upgrade-guard :: layout-diff
// Detects account-layout-breaking changes between two versions of an Anchor program
// by comparing their IDL files. Zero dependencies — runs on plain Node >= 18.
//
// Why this exists:
//   A Solana program upgrade reuses the SAME on-chain account data. If a new
//   program version changes the byte layout of an account struct (reorders a
//   field, changes a field's type/size, inserts or removes a field), every
//   already-existing account is silently MISREAD by the new code. No error is
//   thrown — funds, authorities and flags just decode to garbage. This tool
//   catches that BEFORE you run `solana program deploy`.
//
// Usage:
//   node layout-diff.mjs <old.idl.json> <new.idl.json> [--json] [--account NAME]
//
// Exit codes:
//   0  no breaking changes
//   1  at least one BREAKING change found  (use this to gate CI / a pre-deploy hook)
//   2  usage / parse error

// The Borsh/IDL layout engine lives in idl-layout.mjs so this tool and
// account-size.mjs share ONE source of truth for how a struct maps to bytes.
import { loadIdl } from "./idl-layout.mjs";

// ---------------------------------------------------------------------------
// Diff a single account's field layout: old -> new.
// ---------------------------------------------------------------------------
function diffAccount(oldAcc, newAcc) {
  const findings = [];
  const oldF = oldAcc.fields, newF = newAcc.fields;
  if (!oldF || !newF) {
    return { findings: [], note: "no comparable struct layout (discriminator-only or non-struct)" };
  }

  const oldNames = oldF.map((f) => f.name);
  const newNames = newF.map((f) => f.name);
  const oldByName = new Map(oldF.map((f) => [f.name, f]));
  const newByName = new Map(newF.map((f) => [f.name, f]));

  // zero-copy layouts follow C repr (alignment/padding) — our Borsh offsets don't apply.
  if (oldAcc.zeroCopy || newAcc.zeroCopy) {
    findings.push({
      severity: "WARN",
      field: "(zero-copy account)",
      message:
        "Account is zero-copy (#[account(zero_copy)] / repr(C)). Layout follows C alignment+padding rules, " +
        "not Borsh. Field reordering, type changes, and padding shifts are still breaking but offsets below are indicative only. " +
        "Verify with a memory-layout check.",
    });
  }

  // Likely renames — a removed field and an added field that sit at the SAME
  // byte offset with the SAME size and type. Borsh stores no field names, so the
  // bytes decode identically: this is a rename, NOT a layout-breaking shift.
  // We pair them up first so they don't show as a (false) REMOVED + INSERTED.
  const renamedOld = new Set();
  const renamedNew = new Set();
  {
    const removed = oldF.filter((f) => !newByName.has(f.name) && f.offset != null && !f.dynamic);
    const added = newF.filter((f) => !oldByName.has(f.name) && f.offset != null && !f.dynamic);
    for (const o of removed) {
      const match = added.find(
        (n) => !renamedNew.has(n.name) && n.offset === o.offset && n.size === o.size && n.type === o.type
      );
      if (match) {
        renamedOld.add(o.name);
        renamedNew.add(match.name);
        findings.push({
          severity: "WARN",
          field: `${o.name} -> ${match.name}`,
          atOffset: o.offset,
          message: `Field appears RENAMED '${o.name}' -> '${match.name}' (same type ${o.type}, same offset ${o.offset}). Byte layout is unchanged, so this does NOT break decoding — but Borsh ignores names: confirm the field's MEANING didn't change (a semantic repurpose silently reads old data as a new concept).`,
        });
      }
    }
  }

  // Removed fields
  for (const f of oldF) {
    if (!newByName.has(f.name) && !renamedOld.has(f.name)) {
      findings.push({
        severity: "BREAKING",
        field: f.name,
        atOffset: f.offset,
        message: `Field '${f.name}: ${f.type}' was REMOVED. Every field after it shifts; existing accounts misdecode from offset ${f.offset ?? "?"} onward.`,
      });
    }
  }

  // Added fields — distinguish append (safe-ish) vs middle-insert (breaking)
  for (let i = 0; i < newF.length; i++) {
    const f = newF[i];
    if (!oldByName.has(f.name) && !renamedNew.has(f.name)) {
      const isAppendAtEnd = i >= oldF.length && newNames.slice(0, oldF.length).every((n, k) => n === oldNames[k]);
      if (isAppendAtEnd) {
        findings.push({
          severity: "CAUTION",
          field: f.name,
          message: `Field '${f.name}: ${f.type}' was APPENDED at the end. Safe ONLY if (a) the account is reallocated to the larger size and (b) old accounts tolerate this field decoding as zero-bytes. Anchor accounts allocated at the old fixed size will fail to deserialize until realloc'd.`,
        });
      } else {
        findings.push({
          severity: "BREAKING",
          field: f.name,
          atOffset: oldByName.size ? null : null,
          message: `Field '${f.name}: ${f.type}' was INSERTED in the middle (new position ${i}). All following fields shift; existing accounts misdecode from this offset onward.`,
        });
      }
    }
  }

  // Type / size changes on fields present in both.
  // Note: a field can keep the same type LABEL but change SIZE when it is a
  // nested `defined` struct whose own layout grew/shrank (e.g. Fees 4B -> 6B).
  // We must compare sizes independently of labels to catch that.
  for (const f of newF) {
    const o = oldByName.get(f.name);
    if (!o) continue;
    const sizeChanged = o.size != null && f.size != null && o.size !== f.size;
    const labelChanged = o.type !== f.type;
    if (sizeChanged) {
      const via = labelChanged ? `${o.type} (${o.size}B) -> ${f.type} (${f.size}B)` : `nested type '${o.type}' changed size ${o.size}B -> ${f.size}B`;
      findings.push({
        severity: "BREAKING",
        field: f.name,
        atOffset: o.offset,
        message: `Field '${f.name}' ${via}. Size change shifts every following field AND misreads this one. Existing accounts corrupt from offset ${o.offset ?? "?"}.`,
      });
    } else if (labelChanged) {
      findings.push({
        severity: "WARN",
        field: f.name,
        atOffset: o.offset,
        message: `Field '${f.name}' type changed ${o.type} -> ${f.type} (same size). No offset shift, but bytes are REINTERPRETED (e.g. u64->i64, or pubkey->[u8;32]). Confirm this is intentional.`,
      });
    }
  }

  // Reordering of common fields (same set, different order)
  const commonOld = oldNames.filter((n) => newByName.has(n));
  const commonNew = newNames.filter((n) => oldByName.has(n));
  const reordered = commonOld.length === commonNew.length && commonOld.some((n, i) => n !== commonNew[i]);
  if (reordered) {
    // find first divergent common field
    let firstBad = null, badOffset = null;
    for (let i = 0; i < commonOld.length; i++) {
      if (commonOld[i] !== commonNew[i]) { firstBad = commonOld[i]; badOffset = oldByName.get(commonOld[i])?.offset; break; }
    }
    findings.push({
      severity: "BREAKING",
      field: firstBad ?? "(order)",
      atOffset: badOffset,
      message: `Fields were REORDERED (old: [${commonOld.join(", ")}] -> new: [${commonNew.join(", ")}]). Byte offsets diverge from '${firstBad}' (offset ${badOffset ?? "?"}); existing accounts decode every reordered field into the wrong slot.`,
    });
  }

  return { findings };
}

// ---------------------------------------------------------------------------
// Orchestrate the full-program diff.
// ---------------------------------------------------------------------------
function run() {
  const args = process.argv.slice(2);
  const flags = new Set(args.filter((a) => a.startsWith("--")));
  const onlyAccountIdx = args.indexOf("--account");
  const onlyAccount = onlyAccountIdx >= 0 ? args[onlyAccountIdx + 1] : null;
  const positional = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--account");

  if (positional.length < 2 || flags.has("--help")) {
    process.stderr.write(
      "solana-upgrade-guard :: layout-diff\n\n" +
        "Usage:\n  node layout-diff.mjs <old.idl.json> <new.idl.json> [--json] [--account NAME]\n\n" +
        "Exit: 0 = safe, 1 = BREAKING change(s) found, 2 = usage/parse error\n"
    );
    process.exit(flags.has("--help") ? 0 : 2);
  }

  const oldIdl = loadIdl(positional[0]);
  const newIdl = loadIdl(positional[1]);

  const results = [];
  const names = new Set([...oldIdl.accounts.keys(), ...newIdl.accounts.keys()]);
  for (const name of names) {
    if (onlyAccount && name !== onlyAccount) continue;
    const o = oldIdl.accounts.get(name);
    const n = newIdl.accounts.get(name);
    if (!o) { results.push({ account: name, status: "ADDED", findings: [{ severity: "CAUTION", field: "(account)", message: "New account type — no existing data to break. Verify init path." }] }); continue; }
    if (!n) { results.push({ account: name, status: "REMOVED", findings: [{ severity: "WARN", field: "(account)", message: "Account type removed from program. Existing on-chain accounts become unowned/undeserializable by new code." }] }); continue; }
    const { findings, note } = diffAccount(o, n);
    results.push({ account: name, status: findings.length ? "CHANGED" : "OK", findings, note });
  }

  const breaking = results.reduce((a, r) => a + r.findings.filter((f) => f.severity === "BREAKING").length, 0);
  const caution = results.reduce((a, r) => a + r.findings.filter((f) => f.severity === "CAUTION").length, 0);
  const warn = results.reduce((a, r) => a + r.findings.filter((f) => f.severity === "WARN").length, 0);

  if (flags.has("--json")) {
    process.stdout.write(JSON.stringify({ program: oldIdl.name, old: oldIdl.version, new: newIdl.version, breaking, caution, warn, results }, null, 2) + "\n");
    process.exit(breaking > 0 ? 1 : 0);
  }

  printReport(oldIdl, newIdl, results, { breaking, caution, warn });
  process.exit(breaking > 0 ? 1 : 0);
}

// ---------------------------------------------------------------------------
// Human-readable report.
// ---------------------------------------------------------------------------
const C = process.stdout.isTTY
  ? { red: (s) => `\x1b[31m${s}\x1b[0m`, yel: (s) => `\x1b[33m${s}\x1b[0m`, grn: (s) => `\x1b[32m${s}\x1b[0m`, dim: (s) => `\x1b[2m${s}\x1b[0m`, bold: (s) => `\x1b[1m${s}\x1b[0m` }
  : { red: (s) => s, yel: (s) => s, grn: (s) => s, dim: (s) => s, bold: (s) => s };

const BADGE = {
  BREAKING: (s) => C.red(`[BLOCK] ${s}`),
  CAUTION: (s) => C.yel(`[CAUTION] ${s}`),
  WARN: (s) => C.yel(`[WARN] ${s}`),
};

function printReport(oldIdl, newIdl, results, totals) {
  const line = "-".repeat(64);
  process.stdout.write(C.bold(`\nUPGRADE SAFETY CHECK — account layout\n`));
  process.stdout.write(`program: ${oldIdl.name}   ${oldIdl.version} -> ${newIdl.version}\n${line}\n`);

  for (const r of results) {
    if (r.status === "OK") { process.stdout.write(`${C.grn("[OK]")}    ${r.account}\n`); continue; }
    process.stdout.write(`${C.bold(r.account)}  ${C.dim("(" + r.status + ")")}\n`);
    if (r.note) process.stdout.write(`        ${C.dim(r.note)}\n`);
    for (const f of r.findings) {
      const at = f.atOffset != null ? C.dim(` @offset ${f.atOffset}`) : "";
      process.stdout.write(`  ${BADGE[f.severity](f.field)}${at}\n        ${f.message}\n`);
    }
  }

  process.stdout.write(`${line}\n`);
  const verdict =
    totals.breaking > 0
      ? C.red(`UNSAFE — ${totals.breaking} breaking change(s). DO NOT upgrade in place.`)
      : totals.caution > 0
      ? C.yel(`REVIEW — ${totals.caution} caution(s). Safe only with realloc/migration.`)
      : C.grn("SAFE — no layout-breaking changes detected.");
  process.stdout.write(`verdict: ${verdict}\n`);
  if (totals.breaking > 0) {
    process.stdout.write(C.dim("next: see migration-strategies.md (version your account, or migrate to a new account) and rollback.md before deploying.\n"));
  }
  process.stdout.write("\n");
}

run();
