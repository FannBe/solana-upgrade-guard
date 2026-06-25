#!/usr/bin/env node
// solana-upgrade-guard :: account-size
// Computes the on-chain byte size, field offsets, and rent-exempt cost of an
// Anchor account from its IDL — and, with --vs, the realloc delta + extra rent
// between two versions. Zero dependencies — runs on plain Node >= 18.
//
// Why this exists:
//   layout-diff flags an appended field as "safe ONLY if you realloc the account
//   to the larger size". This tool tells you the other half: how many bytes that
//   is and how much extra rent each existing account must be funded for the
//   realloc to succeed. Same layout engine, so the numbers match the diff.
//
// Usage:
//   node account-size.mjs <idl.json> [--vs <old.idl.json>] [--account NAME] [--json]
//
// Exit codes:
//   0  size computed (delta mode: also 0 — this tool reports, it does not gate)
//   2  usage / parse error

import { loadIdl } from "./idl-layout.mjs";

// Solana rent model (sdk constants):
//   rent-exempt lamports = (data_len + ACCOUNT_STORAGE_OVERHEAD)
//                          * LAMPORTS_PER_BYTE_YEAR * EXEMPTION_THRESHOLD
const LAMPORTS_PER_BYTE_YEAR = 3480;
const EXEMPTION_THRESHOLD = 2; // years
const ACCOUNT_STORAGE_OVERHEAD = 128; // bytes of per-account metadata
const LAMPORTS_PER_SOL = 1_000_000_000;

function rentExemptLamports(dataLen) {
  return (dataLen + ACCOUNT_STORAGE_OVERHEAD) * LAMPORTS_PER_BYTE_YEAR * EXEMPTION_THRESHOLD;
}
const sol = (lamports) => (lamports / LAMPORTS_PER_SOL).toFixed(9).replace(/0+$/, "").replace(/\.$/, ".0");
const commas = (n) => n.toLocaleString("en-US");

// Fold an account's fields into { dataLen, dynamic, rows[] }. dataLen is the
// total Borsh size (8-byte discriminator + fixed fields). If a dynamic field
// (String/Vec/Option/enum) is present, dataLen is the FIXED PREFIX only and
// `dynamic` is true (the real account is at least this big, plus the var tail).
function measure(acc) {
  if (!acc || !acc.fields) return { measurable: false };
  const rows = [{ offset: 0, size: 8, label: "<discriminator>" }];
  let dataLen = 8;
  let dynamic = false;
  for (const f of acc.fields) {
    if (dynamic || f.dynamic || f.size == null) {
      dynamic = true;
      rows.push({ offset: f.offset, size: f.size, label: `${f.name}: ${f.type}`, dyn: true });
      continue;
    }
    rows.push({ offset: f.offset, size: f.size, label: `${f.name}: ${f.type}` });
    dataLen += f.size;
  }
  return { measurable: true, dataLen, dynamic, rows };
}

function run() {
  const args = process.argv.slice(2);
  const flags = new Set(args.filter((a) => a.startsWith("--")));
  const vsIdx = args.indexOf("--vs");
  const vsPath = vsIdx >= 0 ? args[vsIdx + 1] : null;
  const acctIdx = args.indexOf("--account");
  const onlyAccount = acctIdx >= 0 ? args[acctIdx + 1] : null;
  const positional = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--vs" && args[i - 1] !== "--account");

  if (positional.length < 1 || flags.has("--help")) {
    process.stderr.write(
      "solana-upgrade-guard :: account-size\n\n" +
        "Usage:\n  node account-size.mjs <idl.json> [--vs <old.idl.json>] [--account NAME] [--json]\n\n" +
        "Reports each account's byte size, field offsets, and rent-exempt cost.\n" +
        "With --vs, also reports the realloc delta + extra rent per account vs the old version.\n"
    );
    process.exit(flags.has("--help") ? 0 : 2);
  }

  const idl = loadIdl(positional[0]);
  const old = vsPath ? loadIdl(vsPath) : null;

  const results = [];
  for (const [name, acc] of idl.accounts) {
    if (onlyAccount && name !== onlyAccount) continue;
    const m = measure(acc);
    if (!m.measurable) { results.push({ account: name, measurable: false }); continue; }
    const rent = rentExemptLamports(m.dataLen);
    const entry = { account: name, measurable: true, dataLen: m.dataLen, dynamic: m.dynamic, rentLamports: rent, rentSol: rent / LAMPORTS_PER_SOL, rows: m.rows };
    if (old) {
      const om = measure(old.accounts.get(name));
      if (om.measurable) {
        const delta = m.dataLen - om.dataLen;
        entry.delta = { oldLen: om.dataLen, newLen: m.dataLen, bytes: delta, extraRentLamports: delta * LAMPORTS_PER_BYTE_YEAR * EXEMPTION_THRESHOLD };
      } else {
        entry.delta = { note: "new account type (no prior version to compare)" };
      }
    }
    results.push(entry);
  }

  if (flags.has("--json")) {
    process.stdout.write(JSON.stringify({ program: idl.name, version: idl.version, vs: old?.version ?? null, results }, null, 2) + "\n");
    process.exit(0);
  }
  printReport(idl, old, results);
  process.exit(0);
}

const C = process.stdout.isTTY
  ? { yel: (s) => `\x1b[33m${s}\x1b[0m`, grn: (s) => `\x1b[32m${s}\x1b[0m`, dim: (s) => `\x1b[2m${s}\x1b[0m`, bold: (s) => `\x1b[1m${s}\x1b[0m` }
  : { yel: (s) => s, grn: (s) => s, dim: (s) => s, bold: (s) => s };

function printReport(idl, old, results) {
  const line = "-".repeat(64);
  process.stdout.write(C.bold(`\nACCOUNT SIZE & RENT — ${idl.name} ${idl.version}${old ? `  (vs ${old.version})` : ""}\n`));
  process.stdout.write(line + "\n");
  for (const r of results) {
    if (!r.measurable) { process.stdout.write(`${C.bold(r.account)}  ${C.dim("(no measurable struct — discriminator-only or dynamic-only)")}\n`); continue; }
    process.stdout.write(`${C.bold(r.account)}\n`);
    process.stdout.write(C.dim("  offset  size   field\n"));
    for (const row of r.rows) {
      const off = row.offset == null ? "  ?  " : String(row.offset).padStart(5);
      const sz = row.size == null ? " var " : String(row.size).padStart(4);
      const lbl = row.dyn ? C.yel(row.label + "  (dynamic)") : row.label;
      process.stdout.write(`  ${off}   ${sz}   ${lbl}\n`);
    }
    const sizeNote = r.dynamic ? `${commas(r.dataLen)} bytes fixed prefix + variable tail` : `${commas(r.dataLen)} bytes (fixed)`;
    process.stdout.write(`  ${C.dim("----")}\n`);
    process.stdout.write(`  total: ${C.bold(sizeNote)}\n`);
    process.stdout.write(`  rent-exempt minimum: ${commas(r.rentLamports)} lamports (${sol(r.rentLamports)} SOL)${r.dynamic ? C.dim("  — for the fixed prefix; add rent for the dynamic tail") : ""}\n`);
    if (r.delta) {
      if (r.delta.note) { process.stdout.write(`  ${C.yel("delta:")} ${r.delta.note}\n`); }
      else if (r.delta.bytes === 0) { process.stdout.write(`  ${C.grn("delta: 0 bytes")} — size unchanged, no realloc needed.\n`); }
      else {
        const sign = r.delta.bytes > 0 ? "+" : "";
        const verb = r.delta.bytes > 0 ? "realloc (grow) + fund" : "shrink";
        process.stdout.write(
          `  ${C.yel("delta vs " + old.version + ":")} ${sign}${r.delta.bytes} bytes (${r.delta.oldLen} -> ${r.delta.newLen}) — ${verb}\n` +
          `  extra rent per existing account: ${sign}${commas(r.delta.extraRentLamports)} lamports (${sol(r.delta.extraRentLamports)} SOL)\n`
        );
      }
    }
    process.stdout.write("\n");
  }
}

run();
