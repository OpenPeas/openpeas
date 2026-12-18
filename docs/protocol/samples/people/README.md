# Sample messages between people (clone and contacts, added 2026-12)

The format is defined only by the people protocol document (protocol-people); how it is built is described in the people architecture document. Written 2026-12-10 and regenerated as a whole set the same day after the scheduling window sent it back. **None of it has been tested for real.**

- Root directory: the envelope (`envelope.json`, and `envelope.web.json` for the web path), the device list, `contact.*`, `chat.*`, `ask.*`, `self.*`, and the web visitor path (`web.*`, the plaintext the owner's device sees after opening it).
- `http/`: HTTP request bodies for the account service and what it sends back (protocol-people sections 8 and 9).
- `fold/`: the history of one matter and the state it should fold into (`events` + `expect`; a spun-off matter also carries the parent's `parent_events`). The phone (TypeScript) and the computer (Rust) folds are both tested against it.
- `window/`: who is in a window and which message sits in which window (added 2026-12-11 C4, protocol-people 6.1): every add and remove of a person, the messages, and the expected result. The phone and computer algorithms are both tested against it. `at-lines.json` is how a leading "@name" is recognized, tested by both the plugin and the computer.
- `page-check/`: three fixed batches of pages for the pre-publish check of pages the clone builds (added 2026-12-12 S6b, protocol-people 8.5). Everything in `pass.json` must be let through, everything in `reject.json` must be blocked with the kinds listed in `reasons`, and `slow.json` holds deliberately hard-to-check large pages that each need a verdict within 200 ms. The server (TypeScript) and the computer (Rust, C5c) checks are both tested against it. The URLs and names are made up, and the bad code is only inspected, never run.
- `sync/`: what is added between the phone and its own computer (protocol-sync).
- `bridge/`: the tools and commands added between the plugin and the computer core (protocol-bridge).
- `ui/`: the actions and states added between the Mac UI and the computer core (protocol-desktop-ui).

Conventions: ids always follow the existing format "prefix + 24 lowercase hex digits" (`a_` account, `d_` device, `b_` file, `ask_` matter, `m_` message, and so on; `svc:web` is the sender of envelopes the server seals on behalf of web visitors). A `*_at` in plaintext is ISO 8601 (all on 2026-12-10). A `*_ms` given by the server is an integer in milliseconds. Field order follows the tables in protocol-people. Keys, signatures and ciphertext are placeholders like `base64(…)` and are **not test vectors**; fixed test data for encryption and decryption goes in `docs/protocol/vectors/people-*.json` when the code is written. Names, projects and emails are all made up.

Whoever starts the work first registers these samples in their own tests (end of architecture section 16, "how to write the sample-check tests": read this directory recursively, check required fields and id formats, and register HTTP bodies with `http-input.ts`).

Note: SP-0 in the phone test `apps/mobile/src/sync/launch_samples.test.ts` scans only `samples/sync/` and the root of `samples/` and does not read below. The `people/sync/` here is deliberately not placed in `samples/sync/`; move it over and register it once C2 and C5 actually implement these messages, so SP-0 does not turn red now.
