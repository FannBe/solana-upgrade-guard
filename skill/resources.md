# Resources

Primary sources for the upgrade lifecycle. Prefer these over blog posts — the loader semantics and CLI flags change.

## Program deployment & upgrades
- Solana Docs — Programs / deployment & upgrades: https://solana.com/docs/programs/deploying
- `solana program` CLI reference (deploy, write-buffer, upgrade, set-upgrade-authority, set-buffer-authority, extend, show, dump, close): https://docs.solanalabs.com/cli/examples/deploy-a-program
- BPF Upgradeable Loader (ProgramData, upgrade authority, instruction set): https://docs.rs/solana-program/latest/solana_program/bpf_loader_upgradeable/
- Verifiable builds (`solana-verify`) — prove on-chain bytecode matches source: https://github.com/Ellipsis-Labs/solana-verifiable-build

## Anchor
- Account (de)serialization & discriminators: https://www.anchor-lang.com/docs/account-types
- `anchor idl fetch` / `anchor idl upgrade`: https://www.anchor-lang.com/docs/cli
- `realloc` for account resizing: https://www.anchor-lang.com/docs/account-constraints (see `realloc`)
- IDL format (0.30+ `types[]` vs legacy inline): https://www.anchor-lang.com/docs/idl

## Authority / multisig
- Squads (program upgrade authority via multisig): https://docs.squads.so/
- `solana program set-upgrade-authority --final` (immutability): https://docs.solanalabs.com/cli/examples/deploy-a-program#final

## Account layout / serialization background
- Borsh spec (byte layout of Anchor accounts): https://borsh.io/
- `bytemuck` / zero-copy `Pod` requirements: https://docs.rs/bytemuck/latest/bytemuck/
- `core::mem::offset_of!` / `memoffset` (pin zero-copy offsets in tests): https://doc.rust-lang.org/core/mem/macro.offset_of.html

## Testing an upgrade safely
- Local mainnet fork / account cloning for rehearsal (surfpool, `solana-test-validator --clone`): https://docs.solanalabs.com/cli/examples/test-validator
- LiteSVM (fast in-process program tests): https://github.com/LiteSVM/litesvm
