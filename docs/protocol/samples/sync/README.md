# Sync protocol samples

One or more samples of each sync message described in [docs/protocol.md](../../../protocol.md). The Rust side (`crates/protocol` tests) and the phone (`apps/mobile/src/sync/samples.test.ts`) both test against these files: what the computer sends must serialize exactly like the sample and parse on the phone; what the phone sends must parse on the computer.

`connects` in `ledger.sync.request.json` is a field the phone sends that the computer ignores.

They live in a subfolder because `../../validate_samples.py` checks every `*.json` one level up against the daily suggestions schema.
