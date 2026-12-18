// Generates the list for "Me › About › Open-source licenses": takes the phone app's runtime dependencies from pnpm-lock.yaml at the repo root
// (apps/mobile's dependencies, plus their dependencies and optionalDependencies level by level; devDependencies excluded),
// then reads each package's package.json (license name) and LICENSE file (copyright line and full text) from node_modules.
// The full text of the same license is stored only once (deduplicated by content), each package records which one it uses, and the full text is shown only when a row is opened in the app.
// Run once before a release (the Development section of the README) and commit the result:
//   node apps/mobile/scripts/gen-licenses.ts            writes src/screens/me/licenses.json
//   node apps/mobile/scripts/gen-licenses.ts --check    only checks whether the current file is up to date, and exits with 1 if not (for CI)
// Native libraries compiled into the app but absent from the lock file (SQLCipher, OpenSSL, the third-party code React Native brings in Podfile.lock, and those written directly in the Android build.gradle)
// are recorded by hand in native-licenses.json: name, version, license, full text, and which pod / gradle entry each corresponds to; when Podfile.lock or build.gradle changes, update it too
// (aboutModel.test.ts checks them item by item).
// The dependency's yaml parser is the `yaml` already in the repo's node_modules (hoisted); it is not installed separately.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseAllDocuments } from 'yaml';

const here = path.dirname(new URL(import.meta.url).pathname);
const root = path.resolve(here, '../../..');
const out = path.resolve(here, '../src/screens/me/licenses.json');

export type LicenseEntry = { name: string; version: string; license: string; text: number | null };
/** One row of native-licenses.json */
export type NativeLib = { name: string; version: string; license: string; text: string | null; pod?: string; gradle?: string[] };
export type LicenseFile = { packages: LicenseEntry[]; texts: string[] };

/** "react-native@0.82.1(@babel/core@7…)" → strip the peer-dependency part from the version. */
export function bareVersion(v: string): string {
  const i = v.indexOf('(');
  return i < 0 ? v : v.slice(0, i);
}

/** Collects all runtime dependencies from the lock file: returns "name@version" (the version without peer dependencies). */
export function runtimeDeps(lock: any, importer = 'apps/mobile'): Map<string, { name: string; version: string }> {
  const imp = lock.importers?.[importer];
  if (!imp) throw new Error(`${importer} is not in the lock file`);
  const seen = new Map<string, { name: string; version: string }>();
  const queue: [string, string][] = Object.entries(imp.dependencies ?? {}).map(([n, d]: [string, any]) => [n, d.version]);
  while (queue.length) {
    const [name, full] = queue.shift()!;
    if (full.startsWith('link:') || full.startsWith('file:')) continue;
    const key = `${name}@${bareVersion(full)}`;
    if (seen.has(key)) continue;
    seen.set(key, { name, version: bareVersion(full) });
    const snap = lock.snapshots?.[`${name}@${full}`] ?? lock.snapshots?.[key];
    for (const group of [snap?.dependencies, snap?.optionalDependencies]) for (const [n, v] of Object.entries(group ?? {})) queue.push([n, String(v)]);
  }
  return seen;
}

/** The license field of package.json: a string, the old {type} form, or a licenses array. */
export function licenseName(pkg: any): string {
  if (typeof pkg.license === 'string') return pkg.license;
  if (pkg.license?.type) return String(pkg.license.type);
  if (Array.isArray(pkg.licenses)) return pkg.licenses.map((l: any) => l.type ?? l).join(' OR ');
  return 'UNKNOWN';
}

function indexNodeModules(): Map<string, string> {
  // name@version → directory. With the hoisted layout most are in the root node_modules, and version conflicts are in each package's own node_modules
  const idx = new Map<string, string>();
  const visit = (nm: string, depth: number) => {
    if (!existsSync(nm) || depth > 6) return;
    for (const e of readdirSync(nm)) {
      if (e.startsWith('.')) continue;
      const dirs = e.startsWith('@') ? readdirSync(path.join(nm, e)).map((x) => path.join(nm, e, x)) : [path.join(nm, e)];
      for (const d of dirs) {
        const pj = path.join(d, 'package.json');
        if (existsSync(pj)) {
          try {
            const p = JSON.parse(readFileSync(pj, 'utf8'));
            if (p.name && p.version && !idx.has(`${p.name}@${p.version}`)) idx.set(`${p.name}@${p.version}`, d);
          } catch {
            // skip a broken package.json
          }
        }
        visit(path.join(d, 'node_modules'), depth + 1);
      }
    }
  };
  visit(path.join(root, 'apps/mobile/node_modules'), 0);
  visit(path.join(root, 'node_modules'), 0);
  return idx;
}

function licenseText(dir: string): string | null {
  const f = readdirSync(dir).find((x) => /^(licen[cs]e|copying)(\.(md|txt|markdown))?$/i.test(x));
  return f ? readFileSync(path.join(dir, f), 'utf8').replace(/\r\n/g, '\n').trim() : null;
}

export function build(lock: any, idx: Map<string, string>, native: NativeLib[] = []): { file: LicenseFile; missing: string[] } {
  const texts: string[] = [];
  const byHash = new Map<string, number>();
  const missing: string[] = [];
  const packages: LicenseEntry[] = [];
  /** The same full text is stored only once; returns its index */
  const keep = (text: string | null): number | null => {
    if (!text) return null;
    const h = createHash('sha256').update(text).digest('hex');
    const at = byHash.get(h) ?? texts.length;
    if (at === texts.length) {
      texts.push(text);
      byHash.set(h, at);
    }
    return at;
  };
  for (const [key, { name, version }] of runtimeDeps(lock)) {
    const dir = idx.get(key);
    if (!dir) {
      missing.push(key);
      packages.push({ name, version, license: 'UNKNOWN', text: null });
      continue;
    }
    const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
    packages.push({ name, version, license: licenseName(pkg), text: keep(licenseText(dir)) });
  }
  for (const n of native) packages.push({ name: n.name, version: n.version, license: n.license, text: keep(n.text) });
  packages.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
  return { file: { packages, texts }, missing };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const docs = parseAllDocuments(readFileSync(path.join(root, 'pnpm-lock.yaml'), 'utf8')).map((d) => d.toJS());
  const lock = docs.find((d: any) => d?.importers?.['apps/mobile']);
  const { file, missing } = build(lock, indexNodeModules(), JSON.parse(readFileSync(path.join(here, 'native-licenses.json'), 'utf8')) as NativeLib[]);
  const json = `${JSON.stringify(file)}\n`;
  if (missing.length) console.error(`${missing.length} not found in node_modules (install dependencies first): ${missing.slice(0, 10).join(', ')}`);
  if (process.argv.includes('--check')) {
    const cur = existsSync(out) ? readFileSync(out, 'utf8') : '';
    if (cur !== json) {
      console.error('licenses.json is not up to date; run node apps/mobile/scripts/gen-licenses.ts to regenerate it');
      process.exit(1);
    }
    console.log(`licenses.json is up to date (${file.packages.length} packages)`);
  } else {
    writeFileSync(out, json);
    const kinds = new Map<string, number>();
    for (const p of file.packages) kinds.set(p.license, (kinds.get(p.license) ?? 0) + 1);
    console.log(`wrote ${path.relative(root, out)}: ${file.packages.length} packages, ${file.texts.length} license texts, ${(json.length / 1024).toFixed(0)} KB`);
    console.log([...kinds].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join('，'));
  }
  if (missing.length) process.exit(1);
}
