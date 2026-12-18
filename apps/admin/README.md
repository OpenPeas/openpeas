# apps/admin: CouchShip admin web pages

- There is no build step, no framework and no external scripts. The files in `public/` are served unchanged under `/admin` by the account service (`services/account/src/admin/web.ts`); no separate server is started.
- The API lives in `services/account/src/admin`. Set `ADMIN_ENABLED=1` on the service to mount the admin; set `ADMIN_WEB_DIR` when the web files are not in the default location.
- `public/assets/base.css` is the design mockup's original stylesheet; `app.css` holds the styles moved out of the mockup's inline element styles.
- The text lives in `public/assets/i18n.js`, in Chinese and English. The default follows the browser language; the top bar and the top right of the login card can switch it, and the choice is remembered in that browser.

## Page tests

They need the local PostgreSQL and Mosquitto used by the account service tests (the same environment variables as `services/account/scripts/selfcheck.sh`) and a locally installed Google Chrome.

```sh
cd apps/admin && npm ci                     # installs only playwright-core and does not download a browser
cd ../../services/account
# After starting the database and broker and setting the environment variables as in scripts/selfcheck.sh:
node --test --test-concurrency=1 ../../apps/admin/test/pages.test.ts
```

Screenshots are written to the temporary directory `$TMPDIR/couchship-admin-shots` by default; to update the screenshots in the repository, set `ADMIN_SHOTS_DIR=<repo>/docs/screenshots/admin`. When Chrome and the dependencies here are available, `services/account/scripts/selfcheck.sh` also runs these page tests (`ADMIN_PAGES=0` skips them, `=1` always runs them); `npm test` runs selfcheck with `ADMIN_PAGES=1`.

For the two Safari (WebKit) and Firefox tests: first install the browsers into a directory with enough space and pass the same `PLAYWRIGHT_BROWSERS_PATH` when running the tests; if they are not installed the tests are skipped (a skip does not count as tested).

```sh
cd apps/admin && PLAYWRIGHT_BROWSERS_PATH=/path/to/pw-browsers node node_modules/playwright-core/cli.js install webkit firefox
```

The "real HTTPS" test starts a local HTTPS server (self-signed certificate, standing in for Caddy) in front of the account service and checks the cookie `Secure` flag and the `Origin` of state-changing requests.
