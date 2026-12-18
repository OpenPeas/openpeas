// deploy/aws/clone-policy.sh (clone master switch), web-chat-keys.sh (web chat keys), web-rollback.sh (clear web logins before rolling back to an old version): run against stand-ins, never touching AWS (clone/contacts S6a, architecture-people 14.4).
// For the master switch, the generated SQL is really run against the test database, checking server_flags and admin_audit and that the account service can read it.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { webConfigFromEnv } from '../src/web/config.ts'
import { dbQuery } from './helpers.ts'

const DIR = path.resolve(import.meta.dirname, '../../../deploy/aws')
after(async () => {
  await dbQuery('DELETE FROM server_flags')
})

const AWS = `#!/bin/bash
printf '%s\\n' "$*" >> "$T/calls"
case "$*" in
  *get-secret-value*) cat "$T/secret" ;;
  *put-secret-value*) cat > "$T/secret" ;;
  *describe-instances*) echo "\${INSTANCES-i-0123456789abcdef0}" ;;
  *send-command*) echo cmd-1 ;;
  *Status*) echo "\${ST-Success}" ;;
  *StandardOutputContent*) echo "clone_build|off" ;;
  *StandardErrorContent*) echo "boom" ;;
esac
`
function run(script: string, args: string[], env: Record<string, string> = {}, secret?: object) {
  const t = mkdtempSync(path.join(tmpdir(), 'clone-policy-'))
  for (const [n, body] of [['aws', AWS], ['sleep', '#!/bin/sh\n']] as const) {
    writeFileSync(path.join(t, n), body)
    chmodSync(path.join(t, n), 0o755)
  }
  if (secret) writeFileSync(path.join(t, 'secret'), JSON.stringify(secret))
  const r = spawnSync('/bin/bash', [path.join(DIR, script), ...args], {
    encoding: 'utf8',
    env: { PATH: `${t}:/usr/bin:/bin:/opt/homebrew/bin`, HOME: t, T: t, CLONE_POLICY_INNER: '1', WEB_CHAT_KEYS_INNER: '1', WEB_ROLLBACK_INNER: '1', ...env },
  })
  const read = (n: string) => (existsSync(path.join(t, n)) ? readFileSync(path.join(t, n), 'utf8') : '')
  return { code: r.status, out: r.stdout + r.stderr, calls: read('calls'), secret: read('secret'), home: t }
}
const sqlOf = (calls: string) => Buffer.from(/echo (\S+) \| base64 -d/.exec(calls)![1], 'base64').toString('utf8')

test('14.4 clone-policy.sh: accepts only those forms; the SQL it turns is really run, server_flags is right, one audit row is left; default deletes that row', async () => {
  await dbQuery('DELETE FROM server_flags')
  for (const bad of [[], ['prod'], ['dev', 'status'], ['prod', 'auto_reply=maybe'], ['prod', "build=on'; DROP TABLE accounts; --"], ['prod', 'build=on', 'build=off'], ['prod', 'status', 'x']])
    assert.equal(run('clone-policy.sh', bad).code, 2, bad.join(' '))
  const a = run('clone-policy.sh', ['prod', 'auto_reply=false', 'build=screenshot_only'], { CLONE_POLICY_WHO: "ops'); DROP TABLE x; --" })
  assert.equal(a.code, 0, a.out)
  const sql = sqlOf(a.calls)
  assert.ok(!sql.includes("ops'"), 'the odd character in the name was removed')
  await dbQuery(sql.slice(0, sql.indexOf('SELECT name')))
  assert.deepEqual(await dbQuery('SELECT name, value FROM server_flags ORDER BY name'), [
    { name: 'clone_auto_reply', value: 'false' },
    { name: 'clone_build', value: 'screenshot_only' },
  ])
  const log = await dbQuery("SELECT admin_name, detail FROM admin_audit WHERE action = 'clone.policy' ORDER BY id DESC LIMIT 1")
  assert.deepEqual(log, [{ admin_name: 'clone-policy.sh opsDROPTABLEx--', detail: { auto_reply: 'false', build: 'screenshot_only' } }])
  const b = sqlOf(run('clone-policy.sh', ['staging', 'auto_reply=default']).calls)
  await dbQuery(b.slice(0, b.indexOf('SELECT name')))
  assert.deepEqual(await dbQuery('SELECT name FROM server_flags'), [{ name: 'clone_build' }])
  assert.ok(!sqlOf(run('clone-policy.sh', ['prod', 'status']).calls).includes('INSERT'), 'status only reads, never changes')
  assert.equal(run('clone-policy.sh', ['prod', 'build=off'], { ST: 'Failed' }).code, 1)
  assert.match(run('clone-policy.sh', ['prod', 'build=off'], { INSTANCES: '' }).out, /什么都没改/) // zh-ok matches the script's own Chinese output ("nothing changed")
})

test('web-rollback.sh: accepts only those forms; the SQL is really run: all web logins revoked, all web devices deleted, app logins and devices untouched, one audit row; status only reads', async () => {
  for (const bad of [[], ['prod'], ['dev', 'run'], ['prod', 'go'], ['prod', 'run', 'x']]) assert.equal(run('web-rollback.sh', bad).code, 2, bad.join(' '))
  const id = `a_${'7'.repeat(24)}`
  await dbQuery('DELETE FROM accounts WHERE id = $1', [id])
  await dbQuery('INSERT INTO accounts (id, created_at_ms) VALUES ($1, 1)', [id])
  for (const client of ['web', 'app'])
    await dbQuery(
      `INSERT INTO sessions (id, account_id, family_id, access_hash, refresh_hash, access_expires_ms, refresh_expires_ms, auth_at_ms, provider, created_at_ms, client)
       VALUES ($1, $2, $1, $1, $1, 9, 9, 1, 'email', 1, $3)`,
      [`rollback-${client}`, id, client],
    )
  await dbQuery("INSERT INTO devices (id, account_id, kind, label, platform, status, created_at_ms, session_family) VALUES ($1, $2, 'web', 'Web', 'web', 'active', 1, 'rollback-web')", [`d_${'7'.repeat(24)}`, id])
  const r = run('web-rollback.sh', ['prod', 'run'], { WEB_ROLLBACK_WHO: "ops'; DROP TABLE x" })
  assert.equal(r.code, 0, r.out)
  const sql = sqlOf(r.calls)
  for (let i = 0; i < 2; i++) await dbQuery(sql.slice(0, sql.indexOf('SELECT (SELECT')))
  assert.deepEqual(
    (await dbQuery<any>('SELECT client, revoked_at_ms IS NOT NULL AS dead FROM sessions WHERE account_id = $1 ORDER BY client', [id])).map((x) => [x.client, x.dead]),
    [['app', false], ['web', true]],
  )
  const left = await dbQuery<any>(sql.slice(sql.indexOf('SELECT (SELECT')))
  assert.deepEqual([Number(left[0].web_sessions), Number(left[0].web_devices)], [0, 0])
  assert.deepEqual(await dbQuery("SELECT admin_name FROM admin_audit WHERE action = 'web.rollback' ORDER BY id DESC LIMIT 1"), [{ admin_name: 'web-rollback.sh opsDROPTABLEx' }])
  assert.ok(!/UPDATE|DELETE|INSERT/.test(sqlOf(run('web-rollback.sh', ['staging', 'status']).calls)))
  assert.match(run('web-rollback.sh', ['prod', 'run'], { ST: 'Failed' }).out, /先别换回老版本/) // zh-ok matches the script's own Chinese output ("do not switch back to the old version yet")
  await dbQuery('DELETE FROM accounts WHERE id = $1', [id])
})

test('web-chat-keys.sh: generates the four items if absent, the account service recognises them, nothing else is touched, a copy only the owner can read is saved; existing ones are untouched; keys are not printed and not passed on the command line', () => {
  const base = { env: { SMTP_HOST: 'x' }, files: { data_key: 'keep-me' } }
  const r = run('web-chat-keys.sh', ['staging'], {}, base)
  assert.equal(r.code, 0, r.out)
  const s = JSON.parse(r.secret)
  assert.deepEqual([s.env, s.files.data_key], [base.env, 'keep-me'])
  const f = s.files
  const cfg = webConfigFromEnv({ WEB_CHAT_VAULT_KEY: f.web_chat_vault_key, WEB_BOX_KEY: f.web_box_key, WEB_SIGN_KEY: f.web_sign_key, WEB_EDGE_KEY: f.web_edge_key })
  assert.ok(cfg.keys && cfg.edgeKey)
  for (const k of [f.web_chat_vault_key, f.web_box_key, f.web_sign_key, f.web_edge_key])
    assert.ok(!r.out.includes(k) && !r.calls.includes(k))
  const off = path.join(r.home, '.config/couchship/offline-web-staging.json')
  assert.equal(JSON.parse(readFileSync(off, 'utf8')).web_box_key, f.web_box_key)
  assert.equal(statSync(off).mode & 0o077, 0)
  const again = run('web-chat-keys.sh', ['staging'], {}, s)
  assert.deepEqual([again.code, JSON.parse(again.secret)], [0, s])
  assert.equal(run('web-chat-keys.sh', ['staging', 'show-edge'], {}, s).out.trim(), f.web_edge_key)
  const part = run('web-chat-keys.sh', ['staging'], {}, { files: { web_box_key: 'x' } })
  assert.deepEqual([part.code, JSON.parse(part.secret)], [1, { files: { web_box_key: 'x' } }], 'only a part exists: it does not dare to fill in the rest')
})
