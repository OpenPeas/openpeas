# Phone UI flows (Maestro)

> **The text in these flows is still from the old UI** (the home screen was called Pane then, and the tasks page was split "by stage"); it was not updated after the UI was rearranged, so running them now will fail. Update the text to match the current UI before using them. To check whether each page errors, use `render/run.sh` (renders every page once).

One flow file per page; the comment before each step gives the page test-case id it covers. The file header lists "ids this flow does not cover yet".

## Variables
| Variable | Meaning | Example |
|---|---|---|
| `APP_ID` | Package name (not hard-coded) | `com.contrarian.couchship` |
| `LANG_ARG` | iOS UI language | `(en)` (default), `(es)` |
| `EMAIL`, `PASSWORD` | Test account on the dev-stack | |
| `CODE` | Pairing code of the simulated computer (`scripts/dev-pc-offer.ts`) | |

## How to run
```
# Put Maestro 2.12.1, JDK 17, and the Android SDK on PATH (README "Development" section)
# Boot a simulator and install the dev build
node apps/mobile/scripts/dev-fake-pc.ts --seconds 900 # simulated computer (ledger: see scripts/dev-fake-pc.ts from line 85)
maestro test -e APP_ID=com.contrarian.couchship -e LANG_ARG="(en)" -e EMAIL=… -e PASSWORD=… -e CODE=… apps/mobile/e2e/pages/pane.yaml
```
The text in the flows is written for the English UI. To run in another language, override `LANG_ARG` and the button names that matter with `-e`.
`common/start.yaml` is the shared start: launch, sign in if not signed in, paste the code to connect if not connected, and stop at Pane.

`gaps.yaml` holds things that **the docs say should exist but are not built yet**; they fail when run, which does not mean the flow is wrong.
