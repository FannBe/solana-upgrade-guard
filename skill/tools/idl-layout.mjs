// solana-upgrade-guard :: idl-layout
// Shared, zero-dependency Anchor-IDL layout engine. Both layout-diff.mjs (does an
// upgrade SAFE/UNSAFE the bytes already on-chain survive?) and account-size.mjs
// (how big is the account + what rent / --max-len do I need?) sit on this one core
// so there is a SINGLE source of truth for how a struct maps to bytes.
//
// Borsh model (Anchor, non-zero-copy): 8-byte discriminator, then each field in
// declaration order with no padding. Zero-copy / repr(C) accounts follow C
// alignment+padding rules instead — callers must treat those offsets as indicative.

import { readFileSync } from "node:fs";

// Borsh fixed sizes (bytes).
export const PRIMITIVE_SIZE = {
  bool: 1,
  u8: 1, i8: 1,
  u16: 2, i16: 2,
  u32: 4, i32: 4, f32: 4,
  u64: 8, i64: 8, f64: 8,
  u128: 16, i128: 16,
  u256: 32, i256: 32,
  pubkey: 32, publicKey: 32, // Anchor <0.30 used "publicKey", >=0.30 uses "pubkey"
};

export const DYNAMIC_KINDS = new Set(["string", "bytes", "vec", "option"]);

export function fail(code, msg) {
  process.stderr.write(`error: ${msg}\n`);
  process.exit(code);
}

// Resolve a type to { size, dynamic, label }. `defined` (nested) types are
// looked up in the IDL's type table and resolved recursively.
export function resolveType(type, typeTable, seen = new Set()) {
  if (typeof type === "string") {
    if (type in PRIMITIVE_SIZE) return { size: PRIMITIVE_SIZE[type], dynamic: false, label: type };
    if (DYNAMIC_KINDS.has(type)) return { size: null, dynamic: true, label: type };
    return { size: null, dynamic: true, label: type }; // unknown bare string -> treat as dynamic/unknown
  }
  if (type == null || typeof type !== "object") {
    return { size: null, dynamic: true, label: String(type) };
  }

  if ("array" in type) {
    const [inner, len] = type.array;
    const innerR = resolveType(inner, typeTable, seen);
    const count = typeof len === "number" ? len : null;
    if (innerR.dynamic || count == null) {
      return { size: null, dynamic: true, label: `[${innerR.label}; ${count ?? "?"}]` };
    }
    return { size: innerR.size * count, dynamic: false, label: `[${innerR.label}; ${count}]` };
  }
  if ("vec" in type) {
    const innerR = resolveType(type.vec, typeTable, seen);
    return { size: null, dynamic: true, label: `Vec<${innerR.label}>` };
  }
  if ("option" in type) {
    const innerR = resolveType(type.option, typeTable, seen);
    return { size: null, dynamic: true, label: `Option<${innerR.label}>` };
  }
  if ("coption" in type) {
    const innerR = resolveType(type.coption, typeTable, seen);
    if (!innerR.dynamic && innerR.size != null) {
      return { size: 4 + innerR.size, dynamic: false, label: `COption<${innerR.label}>` };
    }
    return { size: null, dynamic: true, label: `COption<${innerR.label}>` };
  }
  if ("defined" in type) {
    const name = typeof type.defined === "string" ? type.defined : type.defined?.name;
    if (seen.has(name)) return { size: null, dynamic: true, label: `${name} (recursive)` };
    const def = typeTable.get(name);
    if (!def) return { size: null, dynamic: true, label: `${name} (unknown)` };
    const r = sizeOfTypeDef(def, typeTable, new Set([...seen, name]));
    return { size: r.size, dynamic: r.dynamic, label: name };
  }
  return { size: null, dynamic: true, label: JSON.stringify(type) };
}

// Compute the byte size of a `types[]` entry (struct or enum).
export function sizeOfTypeDef(def, typeTable, seen) {
  const t = def.type ?? def;
  if (t?.kind === "struct") {
    let total = 0;
    for (const f of t.fields ?? []) {
      const r = resolveType(f.type, typeTable, seen);
      if (r.dynamic || r.size == null) return { size: null, dynamic: true };
      total += r.size;
    }
    return { size: total, dynamic: false };
  }
  // enums are dynamic-ish for layout purposes (1-byte tag + largest variant); treat as dynamic
  return { size: null, dynamic: true };
}

// Normalize an IDL into { accounts: Map<name, {name, fields[], zeroCopy}>, name, version }.
// Supports Anchor <0.30 (accounts carry inline `type`) and >=0.30 / 1.x
// (accounts reference a name; the struct lives in `types[]`).
export function loadIdl(path) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    fail(2, `Cannot read/parse IDL: ${path}\n  ${e.message}`);
  }
  const typeTable = new Map();
  for (const t of raw.types ?? []) typeTable.set(t.name, t);

  const accounts = new Map();
  for (const acc of raw.accounts ?? []) {
    let def = acc.type ? acc : typeTable.get(acc.name);
    if (!def) {
      accounts.set(acc.name, { name: acc.name, fields: null });
      continue;
    }
    const struct = def.type ?? def;
    const zeroCopy = !!(acc.zeroCopy || def.zeroCopy || struct?.repr === "c" || struct?.serialization === "bytemuckunsafe");
    if (struct?.kind !== "struct") {
      accounts.set(acc.name, { name: acc.name, fields: null });
      continue;
    }
    const fields = [];
    let offset = 8; // discriminator
    let offsetKnown = true;
    for (const f of struct.fields) {
      const r = resolveType(f.type, typeTable);
      fields.push({
        name: f.name,
        type: r.label,
        size: r.size,
        dynamic: r.dynamic,
        offset: offsetKnown && !r.dynamic ? offset : null,
      });
      if (!offsetKnown || r.dynamic || r.size == null) offsetKnown = false;
      else offset += r.size;
    }
    accounts.set(acc.name, { name: acc.name, fields, zeroCopy });
  }
  const meta = raw.metadata ?? {};
  return { accounts, name: meta.name ?? raw.name ?? "program", version: meta.version ?? raw.version ?? "?" };
}
