"""Offline Linux operator tool. Only verified, private BotMeld upgrade snapshots qualify."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import stat
import subprocess
import tarfile
from contextlib import closing, contextmanager
from datetime import datetime, timezone

RUNS = Path.home() / 'Codex_Results/BotMeld/runs'
RECEIPTS = '.upgrade-receipts'
NAME = re.compile(r'upgrade-[\w.-]+-(\d{8})-[\w-]+', re.ASCII)
VERSION = re.compile(r'\d+\.\d+\.\d+')
MARKERS = {'.keep', '.milestone', '.in-use', '.current', '.failed', '.investigate'}
ALLOWED = {'server', 'source.tar', 'shared', 'state', 'workspace', 'verification.md',
           'ssh.json', 'service.private', 'desktop.env', 'services', 'job-nodes.json',
           'release-checks.md', 'before-stop.sqlite', 'before-stop.sqlite.zst',
           'state-workspace.tar.zst', 'SHA256SUMS'}


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def private(path):
    st = path.lstat()
    return st.st_uid == os.getuid() and not st.st_mode & 0o077 and stat.S_ISDIR(st.st_mode)


@contextmanager
def locked(root):
    require(root.resolve(strict=True) == root and private(root), 'unsafe runs directory')
    fd = os.open(root, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield fd
    finally:
        os.close(fd)


def references(root, sudo_lsof=False, target=None):
    """Look only for paths referring to these snapshots. Never log process data."""
    busy = set()
    prefix = os.fsencode(root) + b'/'
    pattern = re.compile(re.escape(prefix) + rb'(upgrade-[\w.-]+)')

    def mark(data):
        busy.update(os.fsdecode(name) for name in pattern.findall(data))

    for path in Path('/proc').glob('[0-9]*'):
        try:
            if path.stat().st_uid != os.getuid():
                continue
            mark((path / 'cmdline').read_bytes())
            if sudo_lsof:
                continue
            for name in ('cwd', 'exe', 'root'):
                link = path / name
                if link.is_symlink():
                    mark(os.fsencode(os.readlink(link)))
            for link in (path / 'fd').iterdir():
                try:
                    mark(os.fsencode(os.readlink(link)))
                except FileNotFoundError:
                    continue
            mark((path / 'maps').read_bytes())
        except (FileNotFoundError, ProcessLookupError):
            continue
    if sudo_lsof:
        # Protected processes can deny /proc/<pid>/fd even to their own account.
        # Elevate only this read-only lookup. No symlink or mount traversal.
        listing = subprocess.run(['sudo', '-n', '/usr/bin/lsof', '-nP', '-F', 'n', '+D',
                                  root / target if target else root], capture_output=True)
        require(listing.returncode in (0, 1) and not listing.stderr, 'open file check failed')
        mark(listing.stdout)
    mark(Path('/proc/self/mountinfo').read_bytes())
    return busy


def inventory(folder):
    """Bind the receipt to this exact tree, including change times, without following links."""
    require(private(folder), 'private directory required')
    entries = {p.name for p in folder.iterdir()}
    flags = sorted(entries & MARKERS)
    require(not flags, ','.join(flags))
    require(all(n in ALLOWED or re.fullmatch(r'before-stop-\d+\.sqlite\.zst', n)
                for n in entries), 'unrecognized contents')
    root = folder.lstat()
    digest = hashlib.sha256(f'{root.st_dev}:{root.st_ino}'.encode())
    size = root.st_blocks * 512

    def visit(path):
        nonlocal size
        for p in sorted(path.iterdir()):
            st = p.lstat()
            require(st.st_uid == os.getuid() and st.st_dev == root.st_dev, 'foreign entry')
            size += st.st_blocks * 512
            key = p.relative_to(folder).as_posix()
            digest.update(repr((key, st.st_ino, st.st_size, st.st_mode, st.st_ctime_ns)).encode())
            if stat.S_ISDIR(st.st_mode):
                visit(p)
            elif stat.S_ISLNK(st.st_mode):
                require(key == 'server/node_modules' and 'upgrade-' not in os.readlink(p),
                        'unrecognized link')
            else:
                require(stat.S_ISREG(st.st_mode) and st.st_nlink == 1, 'shared or special file')
    visit(folder)
    return digest.hexdigest(), size


def check_db(db):
    with closing(db):
        db.execute('PRAGMA query_only=ON')
        db.execute('PRAGMA trusted_schema=OFF')
        require(db.execute('PRAGMA integrity_check').fetchall() == [('ok',)], 'SQLite integrity')
        tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        require({'meta', 'devices', 'members', 'sessions', 'messages'} <= tables, 'missing tables')
        identity = db.execute("SELECT value FROM meta WHERE key='instance'").fetchone()
        require(identity and identity[0], 'missing instance')
        return identity[0]


@contextmanager
def decompressed(path):
    with subprocess.Popen(['zstd', '-qdc', '--', path], stdout=subprocess.PIPE) as proc:
        try:
            yield proc.stdout
            while proc.stdout.read(1024 * 1024):
                pass
            require(proc.wait() == 0, 'zstd error')
        finally:
            proc.stdout.close()


def memory_db(data):
    db = sqlite3.connect(':memory:')
    db.deserialize(data)
    return check_db(db)


def verify_compressed(folder):
    archive = 'state-workspace.tar.zst'
    hashes = {}
    for line in (folder / 'SHA256SUMS').read_text().splitlines():
        value, name = line.split('  ')
        require(name not in hashes, 'duplicate checksum')
        hashes[name] = value
    before, = set(hashes) - {archive, 'source.tar'}
    require(re.fullmatch(r'before-stop(?:-\d+)?\.sqlite\.zst', before)
            and len(hashes) == 3, 'incomplete checksums')
    for name, expected in hashes.items():
        with (folder / name).open('rb') as f:
            require(hashlib.file_digest(f, 'sha256').hexdigest() == expected, 'checksum mismatch')
    with decompressed(folder / before) as stream:
        instance = memory_db(stream.read())
    with decompressed(folder / archive) as stream, tarfile.open(fileobj=stream, mode='r|') as tar:
        # No extraction to disk. Virtual environment symlinks stay inert.
        seen = set()
        for item in tar:
            parts = Path(item.name).parts
            require(parts and parts[0] in ('state', 'workspace') and '..' not in parts
                    and item.name not in seen, 'invalid archive path')
            seen.add(item.name)
            if item.name == 'state/server.sqlite':
                require(item.isfile(), 'missing database')
                require(memory_db(tar.extractfile(item).read()) == instance, 'instance mismatch')
            elif item.name in ('state', 'workspace'):
                require(item.isdir(), 'invalid archive root')
        require({'state/server.sqlite', 'workspace', 'state'} <= seen, 'incomplete archive')
    return instance


def verify(folder, previous):
    """Offline restore checks only. Never import backed-up code or run database migrations."""
    pkg = json.loads((folder / 'server/package.json').read_bytes())
    lock = json.loads((folder / 'server/package-lock.json').read_bytes())
    require(pkg['name'] == lock['name'] == '@botmeld/server' and pkg['version'] == lock['version']
            and (pkg['version'] == previous or (pkg['version'] == '0.1.0' and previous.startswith('0.3.'))),
            'rollback version mismatch')
    require((folder / 'verification.md').stat().st_size > 0, 'missing upgrade verification')
    with tarfile.open(folder / 'source.tar', 'r:') as tar:
        seen = set()
        for item in tar:
            parts = Path(item.name).parts
            require(parts and parts[0] in ('server', 'shared') and '..' not in parts
                    and 'node_modules' not in parts and (item.isfile() or item.isdir()), 'source path')
            if item.isfile():
                require((folder / item.name).read_bytes() == tar.extractfile(item).read(), 'source mismatch')
                seen.add(item.name)
        require({'server/src/main.ts', 'server/package.json', 'server/package-lock.json'} <= seen,
                'incomplete source')
    if pkg['version'] != '0.1.0':
        require(any(name.startswith('shared/') for name in seen), 'missing shared assets')
        for name in ('service.private', 'desktop.env', 'ssh.json', 'job-nodes.json'):
            require((folder / name).is_file() and (folder / name).stat().st_size, 'missing configuration')
        require((folder / 'services').is_dir(), 'missing services')
    if (folder / 'state-workspace.tar.zst').exists():
        return verify_compressed(folder)
    require((folder / 'workspace').is_dir() and (folder / 'state').is_dir()
            and not list((folder / 'state').glob('server.sqlite-*')), 'incomplete cold backup')
    db = folder / 'state/server.sqlite'
    instance = check_db(sqlite3.connect(db.as_uri() + '?mode=ro&immutable=1', uri=True))
    before = folder / 'before-stop.sqlite'
    if before.exists():
        require(check_db(sqlite3.connect(before.as_uri() + '?mode=ro&immutable=1', uri=True))
                == instance, 'instance mismatch')
    return instance


def record(folder, previous, version, verified_at):
    """Called after operator confirmation of post-upgrade checks, never on backup creation."""
    require(NAME.fullmatch(folder.name) and VERSION.fullmatch(previous) and VERSION.fullmatch(version),
            'invalid name or version')
    fingerprint, _ = inventory(folder)
    verify(folder, previous)
    require(inventory(folder)[0] == fingerprint, 'snapshot changed during verification')
    receipts = folder.parent / RECEIPTS
    receipts.mkdir(mode=0o700, exist_ok=True)
    require(private(receipts), 'unsafe receipt directory')
    row = dict(status='verified', name=folder.name, previous=previous, version=version,
               verifiedAt=verified_at.isoformat(), fingerprint=fingerprint)
    with (receipts / (folder.name + '.json')).open('x') as out:
        json.dump(row, out, sort_keys=True)
        out.write('\n')


def inspect(folder, busy):
    match = NAME.fullmatch(folder.name)
    require(match and private(folder), 'unknown directory')
    require(folder.name not in busy, 'in use or mounted')
    receipts = folder.parent / RECEIPTS
    path = receipts / (folder.name + '.json')
    require(receipts.exists() and private(receipts) and path.exists()
            and stat.S_ISREG(path.lstat().st_mode) and path.lstat().st_uid == os.getuid(), 'no receipt')
    row = json.loads(path.read_text())
    require(row['name'] == folder.name and row['status'] == 'verified'
            and VERSION.fullmatch(row['version']) and VERSION.fullmatch(row['previous']), 'unknown status')
    verified = datetime.fromisoformat(row['verifiedAt'])
    day = datetime.strptime(match[1], '%Y%m%d').date()
    require(verified.tzinfo and verified <= datetime.now(timezone.utc), 'invalid verification date')
    fingerprint, size = inventory(folder)
    require(row['fingerprint'] == fingerprint, 'changed since verification')
    instance = verify(folder, row['previous'])
    return dict(name=folder.name, version=row['version'], previous=row['previous'],
                verifiedAt=verified.astimezone(timezone.utc).isoformat(), month=day.strftime('%Y-%m'),
                fingerprint=fingerprint, bytes=size, instance=instance)


def policy(rows, current):
    months = set()
    for index, row in enumerate(sorted(rows, key=lambda r: r['verifiedAt'], reverse=True)):
        reasons = []
        if row['name'] == current:
            reasons.append('current')
        if index < 3:
            reasons.append('recent')
        if row['month'] not in months:
            reasons.append('month')
            months.add(row['month'])
        if row['version'].endswith('.0') or row['previous'].endswith('.0'):
            reasons.append('milestone')
        row['keep'] = reasons


def plan(root, current, sudo_lsof=False):
    busy = references(root, sudo_lsof)
    rows, skipped = [], []
    folders = sorted(root.glob('upgrade-*'))
    for folder in folders:
        try:
            rows.append(inspect(folder, busy))
        except (OSError, sqlite3.Error, tarfile.TarError, KeyError, ValueError, TypeError) as error:
            reason = str(error) if type(error) == ValueError else type(error).__name__
            skipped.append(dict(name=folder.name, keep=[reason]))
    # Never persist an instance identifier or mix rollback points from two installations.
    selected = next((r for r in rows if r['name'] == current), None)
    identity = selected['instance'] if selected else None
    valid = []
    for row in rows:
        if row.pop('instance') == identity or not selected:
            valid.append(row)
        else:
            skipped.append(dict(name=row['name'], keep=['different instance']))
    rows = valid
    policy(rows, current)
    ready = (len(rows) >= 3 and selected is not None
             and selected['verifiedAt'] == max(r['verifiedAt'] for r in rows))
    if ready:
        # A new, possibly interrupted, upgrade invalidates the previous success gate.
        stamp = datetime.fromisoformat(selected['verifiedAt']).timestamp()
        day = NAME.fullmatch(current)[1]
        ready = all(not (match := NAME.fullmatch(p.name)) or match[1] < day or p.name == current
                    or (match[1] == day and p.lstat().st_mtime <= stamp) for p in folders)
    if not ready:
        for row in rows:
            row['keep'].append('upgrade not confirmed')
    return dict(current=current, ready=ready, snapshots=rows + skipped)


def digest(data):
    return hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()


def apply(root, fd, data, expected, sudo_lsof=False):
    require(data['ready'] and digest(data) == expected, 'unverified upgrade or stale preview')
    require(shutil.rmtree.avoids_symlink_attacks, 'descriptor-safe removal required')
    candidates = [row for row in data['snapshots'] if not row['keep']]
    names = {row['name'] for row in data['snapshots']}
    require(os.path.samestat(os.fstat(fd), root.lstat()), 'runs directory changed')
    for row in data['snapshots']:
        if 'fingerprint' in row:
            require(inventory(root / row['name'])[0] == row['fingerprint'], 'preview changed')
    for row in candidates:
        name = row['name']
        require(NAME.fullmatch(name) and name != data['current'], 'invalid target')
        require({p.name for p in root.glob('upgrade-*')} == names, 'inventory changed')
        require(name not in references(root, sudo_lsof, name), 'now in use')
        require(inventory(root / name)[0] == row['fingerprint'], 'snapshot changed')
        shutil.rmtree(name, dir_fd=fd)
        names.remove(name)
        print('removed', name, row['bytes'], flush=True)


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument('--current', required=True, help='basename of this upgrade snapshot')
    args.add_argument('--sudo-lsof', action='store_true', help='check open files with sudo -n lsof')
    mode = args.add_mutually_exclusive_group()
    mode.add_argument('--record-success', nargs=2, metavar=('PREVIOUS', 'VERSION'))
    mode.add_argument('--apply', metavar='PREVIEW_SHA256')
    opts = args.parse_args()
    require(NAME.fullmatch(opts.current), 'invalid snapshot name')
    os.umask(0o077)
    with locked(RUNS) as fd:
        if opts.record_success:
            record(RUNS / opts.current, *opts.record_success, datetime.now(timezone.utc))
            return
        data = plan(RUNS, opts.current, opts.sudo_lsof)
        if opts.apply is None:
            print(json.dumps(dict(data, preview=digest(data)), indent=2))
        else:
            apply(RUNS, fd, data, opts.apply, opts.sudo_lsof)


if __name__ == '__main__':
    main()
