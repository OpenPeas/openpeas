// Inputs for the BE-68 differential test (used by be-68-live-activity.test.ts; not a test file itself): fixed samples plus strings built by a fixed-seed random generator.
// The random numbers come from a 32-bit linear congruential generator (Math.imul, which does not lose low bits the way float multiplication does).

// Secret samples the redactor must recognise (shared by several tests): all fake values, written in pieces so a pre-commit secret scan does not take them for real
// Samples from the mobile app apps/mobile/src/liveactivity/state.test.ts
export const MOBILE_SECRET_SAMPLES = [
  `curl -H "Authorization: Bearer ${'abcdefgh'}${'12345678'}" https://api.example.com`,
  `export OPENAI_API_KEY=${'sk-'}${'abcdefghijklmnop'}`,
  'mysql -uroot -pS3cret db',
  'git clone https://bob:hunter2@github.com/x/y.git',
  'psql --password=abc',
  `echo ${'ghp_'}${'abcdefghijklmnopqrstuvwxyz0123'}`,
  'DB_PASSWORD=x npm start',
  `aws configure set aws_secret_access_key ${'AKIA'}${'ABCDEFGHIJKLMNOP'}`,
]
// Recognised by the server in addition
export const SERVER_SECRET_SAMPLES = [
  `docker login -u bob -p ${'Hunter2'}${'pass'} registry.example.com`,
  `aws configure set aws_secret_access_key ${'wJalrXUtnFEMI/'}${'K7MDENG/bPxRfiCY'}`,
  `curl -X POST https://${'hooks.slack.com'}/services/${'T0000/B0000/XXXX'}`,
  `redis-cli -a ${'S3cretPassw0rd'}`,
  `echo ${'Hunter2'}${'pass'} | sudo -S apt update`,
  `htpasswd -b .htpasswd admin ${'Hunter2'}${'pass'}`,
  // Long base64 string containing / (recognised even when cut in the middle)
  `deploy --sig ${'wJalrXUtnFEMI/K7MDENG/'}${'bPxRfiCYEXAMPLEKEY'}`,
  // Added later
  'mysqldump -u root -pS3cretPw db',
  'mysqladmin -u root -pS3cret status',
  'mariadb -u root -pS3cret',
  `redis-cli -u redis://:${'hunter2'}@host`,
  `psql postgres://:${'pw'}@h/db`,
  `curl -uMe:${'hunter2'} https://example.com`,
  `mongosh -u admin -p ${'hunter2'}`,
  `gpg --passphrase ${'hunter2'} -d f.gpg`,
  `curl -H "Cookie: session=${'abc123'}" https://example.com`,
  `curl -b "sid=${'abc123'}" https://example.com`,
  `zip -P ${'hunter2'} a.zip f`,
  `unzip -P ${'hunter2'} a.zip`,
  `7z a -p${'hunter2'} a.7z f`,
  `openssl enc -aes-256-cbc -k ${'hunter2'} -in f`,
  `kubectl create secret generic s --from-literal=pw=${'hunter2'}`,
  `vault login ${'hvs.'}${'CAESIabcdefghijk'}`,
  `doctl auth init -t ${'dop_v1_'}${'abcdef0123456789'}`,
  `smbclient //h/s -U alice%${'pw'}`,
  // General rules: short flags -p -P -k -a -t -b followed by a value, --xxx-token / --xxx-key / --*secret* / --*pass* followed by a value, user:pass@
  `sometool -p ${'hunter2'}`,
  `sometool -k${'hunter2'}`,
  `sometool --deploy-token ${'abc123'}`,
  `sometool --signing-key=${'abc123'}`,
  `sometool --client-secret ${'abc'}`,
  `sometool --db-pass ${'abc'}`,
  `rsync ./x bob:${'hunter2'}@host:/y`,
  // With invisible characters inserted (U+200D, U+034F); full-width letters are recognised too
  `echo sk-\u200d${'abcdefghijklmnop'}`,
  `echo gh\u200dp_${'abcdefghijklmnopqrstuvwxyz0123'}`,
  `to\u034fken=${'abcdefgh'}`,
  `echo \uff53\uff4b-${'abcdefghijklmnop'}`,
  // Variables whose name contains a password word, settings followed by a space and a value
  `set -gx DB_PASSWORD ${'Hunter2'}`,
  `setenv DB_PASSWORD ${'Hunter2'}`,
  `launchctl setenv OPENAI_KEY ${'abc123'}`,
  `npm config set _authToken ${'abc123'}`,
  `yarn config set npmAuthToken ${'abc123'}`,
  `git config --global github.token ${'abc123'}`,
  `docker run -e POSTGRES_PASSWORD ${'Hunter2'} postgres`,
  // echo and printf piped into commands that read the password from stdin
  `echo ${'hunter2'} | docker login -u me --password-stdin`,
  `echo '${'Hunter2'}!' | passwd --stdin root`,
  `echo root:${'Hunter2'} | chpasswd`,
  `echo "${'tok'}" | gh auth login --with-token`,
  `printf "%s" ${'Hunter2'} | wrangler secret put API`,
  // JWT with a leading -, a long NFKC-expanding character followed by a secret
  `x-${'eyJabcdefgh'}.${'abcdefghij'}`,
  `${'\ufdfa'.repeat(29)} ${'sk-proj-'}${'AbCdEf123456'}`,
]
export const NOT_SECRET_SAMPLES = [
  'docker login registry.example.com',
  'cat pw.txt | docker login --password-stdin -u bob registry.example.com',
  'sudo apt update',
  'redis-cli ping',
  'ls -la',
  'pnpm test --filter mobile',
  'git log --author=someone -5',
  'node scripts/dev-fake-pc.ts',
]

/** Fixed samples listed on their own (all fake values, written in pieces so the secret scan does not take them for real) */
export const REVIEW_SAMPLES: readonly string[] = [
  `x-${'eyJabcdefgh'}.${'abcdefghij'}`,
  `-eyJ-eyJ${'abcdefgh'}.${'abcdefghij'}`,
  `-----BEGIN ${'A '.repeat(30)}PRIVATE KEY-----`,
  `curl -u ::${'pw'} https://x`,
  `curl -u a:b:${'c'} https://x`,
  '--password x',
  '-token x',
  'mysql -px',
  'curl -u a:b',
  `x\u200bsk-${'abcdefgh'}`,
  `a\u0000sk-${'abcdefgh'}`,
  `1https://u:${'p'}@h`,
  `\u2460sk-${'abcdefgh'}`,
  'Authorization: x',
  `bearer ${'abcdefgh'}`,
  'sshpass -p x',
  `${'npm_'}${'a'.repeat(20)}`,
  `${'sk_live_'}${'abcdefgh'}`,
  `${'ghp_'}${'a'.repeat(16)}`,
  `${'github_pat_'}${'a'.repeat(16)}`,
  `${'glpat-'}${'a'.repeat(12)}`,
  `${'xoxb-'}${'abcdefgh'}`,
  `${'AKIA'}${'A'.repeat(12)}`,
  `${'AIza'}${'a'.repeat(20)}`,
  'X-Api-Key: x',
  'MY_KEY=x',
  `${'a1'.repeat(16)}`,
]

export const FRAGMENTS: readonly string[] = [
  'curl',
  '-u',
  ' ',
  'a:b',
  '::',
  'mysql',
  '-pX',
  'sk-',
  'pk-',
  'rk-',
  'sk_live_',
  'sk_test_',
  'sk_',
  'abcdefgh',
  'ABCDEFGHIJKLMNOP',
  '1234567890',
  'a1b2c3d4e5f6g7h8',
  'eyJ',
  'x-',
  '-',
  '.',
  '_',
  '/',
  ':',
  '@',
  '=',
  '"',
  "'",
  '--password',
  '-password',
  '--token',
  '-token',
  '--secret',
  '-auth',
  'token',
  'PASSWORD',
  'pwd',
  'api_key',
  'apikey',
  'access_key',
  'private-key',
  'credentials',
  'auth_token',
  'DB_',
  '_KEY',
  'A_KEY',
  'http',
  '://',
  'u:p@h',
  'Bearer',
  'bearer',
  'authorization',
  'Authorization',
  'x-api-key',
  '-----BEGIN ',
  'RSA ',
  'PRIVATE KEY-----',
  'ghp_',
  'gho_',
  'github_pat_',
  'glpat-',
  'xoxb-',
  'xoxp-',
  'AKIA',
  'AIza',
  'npm_',
  'sshpass',
  '-p',
  'mysqldump',
  'psql',
  '\u200b',
  '\u200d',
  '\u0000',
  '\u2460',
  '\t',
  '\n',
  '\uff53\uff4b-',
  '\ufdfa',
]
/** Separators between fragments; each one must actually occur */
export const SEPARATORS: readonly string[] = ['', ' ', '=', ':', '-']
export const PARTS_MAX = 10

export function randomInputs(
  count: number,
  seed = 20261111,
): { inputs: string[]; sepSeen: Set<number>; partsSeen: Set<number> } {
  let x = seed >>> 0
  const next = (k: number) => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0
    return (x >>> 8) % k // use the high bits; the low bits of a linear congruential generator have a short period
  }
  const inputs: string[] = []
  const sepSeen = new Set<number>()
  const partsSeen = new Set<number>()
  for (let i = 0; i < count; i++) {
    const parts = 1 + next(PARTS_MAX)
    partsSeen.add(parts)
    let s = ''
    for (let j = 0; j < parts; j++) {
      const sep = next(SEPARATORS.length)
      sepSeen.add(sep)
      s += FRAGMENTS[next(FRAGMENTS.length)] + SEPARATORS[sep]
    }
    inputs.push(s)
  }
  return { inputs, sepSeen, partsSeen }
}
