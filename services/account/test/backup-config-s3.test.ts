// pp_write_pgbackrest_conf in deploy/postgres/pp-common.sh writes the pgBackRest config from environment variables. The fixed paths inside the container are replaced with a temporary directory,
// and the function is really run with bash locally, to see the config written for three cases: s3 (MinIO with path style, shared key), the posix default, and a wrong type.
// Really backing up to MinIO and restoring once needs the whole compose stack, which is not tested here.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const PG = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'deploy', 'postgres')
// Local and CI use bash (the postgres container has bash too); the test image of run.sh is alpine with only busybox sh (the script has no bash-only syntax)
const SHELL = (() => {
  try {
    execFileSync('bash', ['-c', 'true'])
    return 'bash'
  } catch {
    return 'sh'
  }
})()
const dir = mkdtempSync(join(tmpdir(), 'lt1-pgbr-'))
after(() => rmSync(dir, { recursive: true, force: true }))

function writeConf(env: Record<string, string>): { ok: boolean; conf: string; err: string } {
  mkdirSync(join(dir, 'etc'), { recursive: true })
  mkdirSync(join(dir, 'secrets'), { recursive: true })
  writeFileSync(join(dir, 'secrets', 'pgbackrest_cipher_pass'), 'cipher-test-pass')
  writeFileSync(join(dir, 'secrets', 's3_key'), 'minio-key')
  writeFileSync(join(dir, 'secrets', 's3_key_secret'), 'minio-secret')
  const src = readFileSync(join(PG, 'pp-common.sh'), 'utf8')
    .replaceAll('/etc/pgbackrest/', `${dir}/etc/`)
    .replaceAll('/usr/local/bin/pp-retention-check.sh', join(PG, 'pp-retention-check.sh'))
    .replace(/^\s*chown .*$/m, '  :')
  writeFileSync(join(dir, 'common.sh'), src)
  rmSync(join(dir, 'etc', 'pgbackrest.conf'), { force: true })
  try {
    execFileSync(SHELL, ['-c', `. "${dir}/common.sh"; pp_write_pgbackrest_conf`], {
      env: {
        PATH: process.env.PATH!,
        PP_SECRETS_DIR: join(dir, 'secrets'),
        PP_STANZA: 'pp',
        PGDATA: '/var/lib/postgresql/data',
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { ok: true, conf: readFileSync(join(dir, 'etc', 'pgbackrest.conf'), 'utf8'), err: '' }
  } catch (e: any) {
    return { ok: false, conf: '', err: String(e.stderr ?? e.message) }
  }
}

test('LT1-S3a backup to S3-compatible storage (MinIO): repo1-type=s3, bucket, region, own endpoint, path style, key read from the key file, still encrypted', () => {
  const r = writeConf({
    PP_BACKUP_REPO_TYPE: 's3',
    PP_BACKUP_S3_BUCKET: 'couchship-backups',
    PP_BACKUP_S3_REGION: 'us-east-1',
    PP_BACKUP_S3_ENDPOINT: 'minio.internal:9000',
    PP_BACKUP_S3_URI_STYLE: 'path',
  })
  assert.ok(r.ok, r.err)
  for (const line of [
    'repo1-type=s3',
    'repo1-s3-bucket=couchship-backups',
    'repo1-s3-region=us-east-1',
    'repo1-s3-endpoint=minio.internal:9000',
    'repo1-s3-uri-style=path',
    'repo1-s3-key=minio-key',
    'repo1-s3-key-secret=minio-secret',
    'repo1-cipher-type=aes-256-cbc',
    'repo1-retention-full=13',
  ])
    assert.ok(r.conf.split('\n').includes(line), `missing ${line}\n${r.conf}`)
})

test('LT1-S3b without config it uses the local volume (posix); s3 without a bucket or a wrong type is refused (it does not start with a wrong config)', () => {
  const p = writeConf({})
  assert.ok(p.ok, p.err)
  assert.ok(p.conf.includes('repo1-type=posix'))
  assert.equal(writeConf({ PP_BACKUP_REPO_TYPE: 's3', PP_BACKUP_S3_REGION: 'us-east-1' }).ok, false, 'no bucket configured')
  assert.equal(writeConf({ PP_BACKUP_REPO_TYPE: 'gcs' }).ok, false, 'wrong type')
})
