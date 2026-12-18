# Contributing to OpenPeas

Thanks for helping. Bug reports, ideas and questions are all welcome. We don't take code pull requests (see below).

Please follow our [Code of Conduct](CODE_OF_CONDUCT.md) everywhere in this project.

## Report a bug

[Open a bug report](https://github.com/OpenPeas/openpeas/issues/new?template=bug_report.yml). The form asks for your phone and its system version, your macOS version, the OpenPeas and Claude Code versions, and the steps to reproduce.

- **Don't paste secrets.** Remove API keys, tokens, passwords and private code from logs and screenshots before you post them.
- **Security problems go somewhere else.** If you found a way to read someone's content, approve something without the user, or get around a limit, don't open a public issue. Follow [SECURITY.md](SECURITY.md).

## Suggest a feature

[Open a feature request](https://github.com/OpenPeas/openpeas/issues/new?template=feature_request.yml), or start a thread in [Discussions › Ideas](https://github.com/OpenPeas/openpeas/discussions/categories/ideas). Tell us what you're trying to get done and how you work around it today. That helps more than a finished design.

## Ask a question

Use [Discussions](https://github.com/OpenPeas/openpeas/discussions). Issues are for bugs and concrete work.

## Code contributions

**We don't take code pull requests.** Accepting code needs a contributor agreement with public terms, and OpenPeas doesn't have one. Pull requests are closed without review, whatever their size.

What helps:

- a bug report with steps to reproduce;
- a feature request that says what you're trying to get done;
- for a fix you already have in mind, an issue that describes it in words.

### Run the checks

To check a build of your own, run the checks for the parts you touched. The full tool list is in the README under [Build from source](README.md#build-from-source).

```sh
pnpm check                                        # format, lint, type check
cargo test                                        # Rust crates
cd apps/mobile && node --test 'src/**/*.test.ts'  # phone app unit tests (run cargo build first: some talk to the core)
cd services/account && sh scripts/selfcheck.sh    # server tests (needs PostgreSQL and Mosquitto)
```


### Rules that keep OpenPeas safe

These are part of the design. Changes that break them won't go in, even if they add something useful:

- **The server never decrypts.** Nothing under `services/` may depend on the decryption code or hold device keys.
- **No keys in the plugin.** The plugin passes messages to the local core and never answers a prompt on its own. If the core doesn't answer, Claude Code asks as usual.
- **The Mac app only draws.** State and decisions live in `crates/core` and `crates/ledger`.
- **OpenPeas refuses nothing by itself.** Claude Code has its own safety rules. Only a rule the user added refuses a command. What OpenPeas must not do is allow something on the built-in "always ask" list in the user's place: user allow rules can't override that list.
- **Only documented Claude Code interfaces.** OpenPeas uses plugins, hooks and other interfaces Anthropic documents. It never reads Claude login credentials or Claude Code's internal files.
- **Nothing untested is described as supported** in the README, the website or release notes.

## License

The server, push relay and admin console are AGPL-3.0; the phone app, Mac app and plugin are Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
