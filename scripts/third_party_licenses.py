#!/usr/bin/env python3
"""List the third-party code CouchShip ships, with licenses, and check the clients have no GPL-family code.

Usage:
  python3 -I scripts/third_party_licenses.py [--modules DIR] [--out FILE] [--cargo-metadata FILE]

  --modules         a checkout of this repository that has `pnpm install` done (node_modules at its root);
                    default: this repository
  --out             where to write the Markdown list (default: docs/github/THIRD_PARTY_LICENSES.md)
  --cargo-metadata  output of `cargo metadata --format-version 1 --locked` (default: runs it)

What it reads:
  - phone app, plugin, shared TypeScript types: the `dependencies` (not devDependencies) of apps/mobile, plugin and
    packages/protocol, followed through node_modules (pnpm, hoisted layout);
  - Rust core: Cargo.lock through `cargo metadata`, normal and build dependencies of crates/* (not dev);
  - server: services/account, services/push-relay and apps/admin package-lock.json, entries without "dev": true;
  - native code the phone and Mac apps link that isn't in those lockfiles: NATIVE below, kept by hand.

It fails (exit 1) when a client component (phone app, plugin, Mac app and core) has a GPL, LGPL or AGPL dependency,
or a dependency with no license we can read. The server is AGPL-3.0 itself, so GPL-family licenses there are only
listed. Used when exporting the public repository (scripts/export_public_repo.py) and before each release.
Standard library only (plus `cargo` when --cargo-metadata isn't given).
"""
import argparse, json, pathlib, re, subprocess, sys

REPO = pathlib.Path(__file__).resolve().parents[1]
CLIENT_NPM = ['apps/mobile', 'plugin', 'packages/protocol']
SERVER_LOCKS = ['services/account', 'services/push-relay', 'apps/admin']
RUST_MEMBERS = re.compile(r'/crates/')          # crates/core, crypto, ledger, protocol (not the old Tauri shell)
GPL = re.compile(r'\b(A?GPL|LGPL)\b', re.I)
OURS = re.compile(r'^(@couchship/|@pocketpane/|couchship|pocketpane)', re.I)

# Linked into the phone or Mac app but not in a JavaScript or Rust lockfile. Checked by hand against each project's
# own license file; update when apps/mobile/ios/Podfile.lock, android/app/build.gradle or the Mac project changes.
NATIVE = [
    ('Mac app', 'Sparkle', 'MIT', 'https://github.com/sparkle-project/Sparkle'),
    ('Mac app', 'SwiftTerm', 'MIT', 'https://github.com/migueldeicaza/SwiftTerm'),
    ('Phone app', 'Hermes JavaScript engine', 'MIT', 'https://github.com/facebook/hermes'),
    ('Phone app', 'AndroidX libraries', 'Apache-2.0', 'https://developer.android.com/jetpack/androidx'),
    ('Phone app', 'Firebase Cloud Messaging (Android)', 'Apache-2.0', 'https://github.com/firebase/firebase-android-sdk'),
    ('Phone app', 'Google Identity for Android (googleid)', 'Android Software Development Kit License', 'https://developer.android.com/studio/terms'),
    ('Phone app', 'SQLCipher Community Edition (bundled by op-sqlite)', 'BSD-3-Clause', 'https://github.com/sqlcipher/sqlcipher'),
    ('Phone app', 'OpenSSL (OpenSSL-Universal pod, used by SQLCipher)', 'Apache-2.0', 'https://github.com/openssl/openssl'),
]


def license_of(meta):
    lic = meta.get('license')
    if isinstance(lic, dict):
        lic = lic.get('type')
    if not lic and isinstance(meta.get('licenses'), list):
        lic = ' OR '.join(x.get('type', '') if isinstance(x, dict) else str(x) for x in meta['licenses'])
    return (lic or '').strip()


def npm_closure(modules_root, start_dirs):
    """Production dependencies reachable from the given workspace packages, resolved the way Node does."""
    seen, out = set(), {}

    def resolve(from_dir, name):
        d = from_dir
        while True:
            cand = d / 'node_modules' / name / 'package.json'
            if cand.is_file():
                return cand.parent
            if d == modules_root or d.parent == d:
                return None
            d = d.parent

    def walk(pkg_dir, deps, optional=()):
        for name in sorted(deps):
            hit = resolve(pkg_dir, name)
            if hit is None:
                # An optional dependency for another platform (fsevents is macOS-only) is not installed here
                # and is not part of what this machine builds; a required one missing is a problem.
                if name not in optional:
                    out.setdefault(name, ('?', 'NOT INSTALLED', ''))
                continue
            key = str(hit.resolve())
            if key in seen:
                continue
            seen.add(key)
            meta = json.loads((hit / 'package.json').read_text(encoding='utf-8'))
            if not OURS.match(meta.get('name', name)):
                lic = license_of(meta) or ('SEE LICENSE FILE' if any(hit.glob('LICEN[CS]E*')) else '')
                repo = meta.get('repository')
                repo = repo.get('url', '') if isinstance(repo, dict) else (repo or '')
                out[f"{meta.get('name', name)}@{meta.get('version', '?')}"] = (meta.get('version', '?'), lic, repo)
            walk(hit, {**meta.get('dependencies', {}), **meta.get('optionalDependencies', {})}, meta.get('optionalDependencies', {}))

    for rel in start_dirs:
        pj = modules_root / rel / 'package.json'
        if not pj.is_file():
            continue
        meta = json.loads(pj.read_text(encoding='utf-8'))
        walk(modules_root / rel, meta.get('dependencies', {}))
    return out


def npm_lock(path):
    data = json.loads(path.read_text(encoding='utf-8'))
    out = {}
    for key, meta in data.get('packages', {}).items():
        if not key or meta.get('dev') or meta.get('link'):
            continue
        name = meta.get('name') or key.split('node_modules/')[-1]
        if OURS.match(name):
            continue
        out[f"{name}@{meta.get('version', '?')}"] = (meta.get('version', '?'), license_of(meta), meta.get('resolved', ''))
    return out


def cargo(meta):
    pk = {p['id']: p for p in meta['packages']}
    nodes = {n['id']: n for n in meta['resolve']['nodes']}
    todo = [m for m in meta['workspace_members'] if RUST_MEMBERS.search(pk[m]['manifest_path'])]
    members = set(meta['workspace_members'])
    seen, out = set(todo), {}
    while todo:
        cur = todo.pop()
        for dep in nodes[cur]['deps']:
            if all(k.get('kind') == 'dev' for k in dep['dep_kinds']):
                continue
            if dep['pkg'] not in seen:
                seen.add(dep['pkg'])
                todo.append(dep['pkg'])
    for pid in seen:
        if pid in members:
            continue
        p = pk[pid]
        out[f"{p['name']}@{p['version']}"] = (p['version'], p.get('license') or ('SEE LICENSE FILE' if p.get('license_file') else ''), p.get('repository') or '')
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--modules', default=str(REPO))
    ap.add_argument('--out', default=str(REPO / 'docs' / 'github' / 'THIRD_PARTY_LICENSES.md'))
    ap.add_argument('--cargo-metadata')
    a = ap.parse_args()
    modules = pathlib.Path(a.modules).resolve()

    if a.cargo_metadata:
        meta = json.loads(pathlib.Path(a.cargo_metadata).read_text(encoding='utf-8'))
    else:
        meta = json.loads(subprocess.run(['cargo', 'metadata', '--format-version', '1', '--locked'], cwd=REPO,
                                         check=True, capture_output=True, text=True).stdout)

    groups = [
        ('Phone app, Claude Code plugin and shared types (JavaScript)', True, npm_closure(modules, CLIENT_NPM)),
        ('Mac app core (Rust)', True, cargo(meta)),
    ]
    server = {}
    for rel in SERVER_LOCKS:
        lock = REPO / rel / 'package-lock.json'
        if lock.is_file():
            server.update(npm_lock(lock))
    groups.append(('Server: account service, push relay and admin console (JavaScript)', False, server))

    problems, lines = [], [
        '# Third-party licenses', '',
        'CouchShip is built on the open-source projects below. Each keeps its own license and copyright; the full',
        'license texts ship inside each package. This list is generated by `scripts/third_party_licenses.py` from the',
        'lockfiles and is updated for every release.', '',
        'The phone app, the Mac app and the Claude Code plugin are Apache-2.0 and contain no GPL, LGPL or AGPL code.',
        'The server (services/) and the admin console (apps/admin) are AGPL-3.0.', '']
    for title, client, deps in groups:
        lines += [f'## {title}', '', '| Package | Version | License |', '|---|---|---|']
        for key in sorted(deps, key=str.lower):
            ver, lic, _ = deps[key]
            name = key.rsplit('@', 1)[0]
            lines.append(f'| {name} | {ver} | {lic or "UNKNOWN"} |')
            if client and (not lic or lic in ('UNKNOWN', 'NOT INSTALLED')):
                problems.append(f'{title}: {key} has no readable license ({lic or "empty"})')
            elif client and GPL.search(lic) and not re.search(r'\bOR\b', lic):
                problems.append(f'{title}: {key} is {lic}')
        lines.append('')
    lines += ['## Native code in the apps', '', '| Used in | Project | License |', '|---|---|---|']
    for where, name, lic, url in NATIVE:
        lines.append(f'| {where} | [{name}]({url}) | {lic} |')
    lines.append('')
    pathlib.Path(a.out).write_text('\n'.join(lines), encoding='utf-8')
    counts = ', '.join(f'{t.split(" (")[0]}: {len(d)}' for t, _, d in groups)
    print(f'wrote {a.out} ({counts}, native: {len(NATIVE)})')
    for p in problems:
        print('PROBLEM', p)
    return 1 if problems else 0


if __name__ == '__main__':
    sys.exit(main())
