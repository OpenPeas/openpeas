// Release package check (Android): whether the AAB has 64-bit (arm64-v8a), whether all .so files are 16 KB page aligned (required by Play from 2025-11),
// and which permissions are requested (no media-reading or foreground-service kinds allowed). Usage: node apps/mobile/release/check-aab.ts <app.aab>
// 16 KB alignment is checked as p_align >= 0x4000 on every PT_LOAD segment in the ELF (zip alignment inside the AAB is done by Play when it makes the APK, not checked here).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const aab = process.argv[2];
if (!aab) {
  console.error('Usage: node check-aab.ts <app.aab>');
  process.exit(2);
}
const dir = mkdtempSync(join(tmpdir(), 'aab-'));
let bad = 0;
try {
  execFileSync('unzip', ['-q', aab, 'base/lib/*', 'base/manifest/AndroidManifest.xml', '-d', dir]);
  const libRoot = join(dir, 'base/lib');
  const abis = readdirSync(libRoot);
  console.log(`ABI：${abis.join('、')}`);
  if (!abis.includes('arm64-v8a')) {
    console.error('✗ no arm64-v8a');
    bad++;
  }
  for (const abi of abis) {
    for (const f of readdirSync(join(libRoot, abi))) {
      const p = join(libRoot, abi, f);
      if (!statSync(p).isFile() || !f.endsWith('.so')) continue;
      const min = minLoadAlign(readFileSync(p));
      if (min === null) continue;
      const is64 = abi === 'arm64-v8a' || abi === 'x86_64';
      if (is64 && min < 0x4000) {
        console.error(`✗ LOAD segment alignment of ${abi}/${f} is ${min}, less than 16 KB`);
        bad++;
      }
    }
  }
  if (!bad) console.log('✓ all 64-bit .so files are 16 KB page aligned');
  // Permissions: the manifest in the AAB is protobuf and permission names are plain strings, so just search for them
  const man = readFileSync(join(dir, 'base/manifest/AndroidManifest.xml')).toString('latin1');
  const perms = [...new Set(man.match(/[a-z][a-z0-9_.]*\.permission\.[A-Z0-9_]+/g) ?? [])].sort();
  console.log(`Permissions:\n  ${perms.join('\n  ')}`);
  const banned = perms.filter((p) => /READ_MEDIA_|READ_EXTERNAL_STORAGE|WRITE_EXTERNAL_STORAGE|FOREGROUND_SERVICE|ACCESS_(FINE|COARSE)_LOCATION|SYSTEM_ALERT_WINDOW|USE_EXACT_ALARM|SCHEDULE_EXACT_ALARM/.test(p));
  if (banned.length) {
    console.error(`✗ Permissions that should not be there: ${banned.join(', ')}`);
    bad++;
  } else console.log('✓ no media, storage, foreground-service, location or exact-alarm permissions');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.exit(bad ? 1 : 0);

/** Smallest p_align over all PT_LOAD segments in the ELF; returns null if it is not an ELF */
function minLoadAlign(b: Buffer): number | null {
  if (b.length < 64 || b.readUInt32BE(0) !== 0x7f454c46) return null;
  const is64 = b[4] === 2;
  const le = b[5] === 1;
  const u16 = (o: number) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o));
  const u32 = (o: number) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o));
  const u64 = (o: number) => Number(le ? b.readBigUInt64LE(o) : b.readBigUInt64BE(o));
  const phoff = is64 ? u64(0x20) : u32(0x1c);
  const phentsize = u16(is64 ? 0x36 : 0x2a);
  const phnum = u16(is64 ? 0x38 : 0x2c);
  let min: number | null = null;
  for (let i = 0; i < phnum; i++) {
    const o = phoff + i * phentsize;
    if (u32(o) !== 1) continue; // PT_LOAD
    const align = is64 ? u64(o + 0x30) : u32(o + 0x1c);
    min = min === null ? align : Math.min(min, align);
  }
  return min;
}
