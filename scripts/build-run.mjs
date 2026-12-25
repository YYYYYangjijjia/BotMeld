// Local release workspace. Hosted CI already provides a fresh checkout per job.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const source = resolve(import.meta.dirname, '..');
const results = resolve(process.env.BOTMELD_RESULTS || join(homedir(), 'Codex_Results', 'BotMeld'));
const temporary = join(results, 'tmp', 'builds');
const types = ['windows', 'ios', 'server', 'android'];
const git = (...args) => execFileSync('git', args, { cwd: source, encoding: 'utf8' });
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const record = (path, data) => writeFileSync(path, JSON.stringify(data) + '\n', { flag: 'wx', mode: 0o600 });
const mkdir = path => mkdirSync(path, { recursive: true, mode: 0o700 });

function localDirectory(path) {
  const stat = lstatSync(path);
  assert(stat.isDirectory() && realpathSync(path) === path && stat.uid === process.getuid(), 'Unexpected build directory');
  return stat.ino;
}

function run(dir, command, extra = {}) {
  assert(command.length, 'Missing command');
  const temp = join(dir, 'tmp');
  execFileSync(command[0], command.slice(1), {
    cwd: join(dir, 'work'), stdio: ['inherit', 2, 2],
    env: { ...process.env, BM_SOURCE: source, BM_CHECKS: join(dir, 'checks'),
      TMPDIR: temp, RUNNER_TEMP: temp, ...extra },
  });
}

function build(platform, command) {
  assert(types.includes(platform), 'Expected windows, ios, server or android');
  mkdir(temporary);
  localDirectory(temporary);
  const dir = mkdtempSync(join(temporary, platform + '-'));
  console.error('Build directory:', dir);
  const work = join(dir, 'work');
  for (const sub of ['tmp', 'checks', 'work']) mkdir(join(dir, sub));
  // Copy current tracked inputs, including local edits. Leave design drafts,
  // credentials, runtime data, backups and pre-existing outputs behind.
  const inputs = ['clients', 'server', 'scripts', 'shared', 'docs/images', '.github/workflows', 'LICENSE'];
  const head = git('rev-parse', 'HEAD').trim();
  const modified = !!git('status', '--porcelain', '--', ...inputs);
  for (const name of git('ls-files', '-z', '--', ...inputs).split('\0').filter(Boolean)) {
    const file = join(source, name);
    if (!existsSync(file)) continue;
    assert(lstatSync(file).isFile() && realpathSync(file) === file);
    mkdir(dirname(join(work, name)));
    copyFileSync(file, join(work, name));
  }
  for (const project of ['clients', 'server']) {
    const modules = join(source, project, 'node_modules');
    if (existsSync(modules)) symlinkSync(realpathSync(modules), join(work, project, 'node_modules'), 'dir');
  }
  const version = read(join(work, 'clients/package.json')).version;
  run(dir, command);
  record(join(dir, 'built.json'), { name: basename(dir), ino: localDirectory(dir), platform, head, version, modified });
  console.log(dir);
}

function published(tag) {
  const gh = (...args) => execFileSync('gh', args, { cwd: source, encoding: 'utf8' });
  const release = JSON.parse(gh('release', 'view', tag, '--json', 'tagName,isDraft,publishedAt'));
  assert(!release.isDraft && release.tagName === tag && release.publishedAt, 'Release is not public');
  return gh('api', 'repos/{owner}/{repo}/commits/' + tag, '--jq', '.sha').trim();
}

export function verify(dir, tag, command, lookup = published, root = results) {
  const parent = join(root, 'tmp', 'builds');
  assert.equal(dirname(dir), parent);
  const ino = localDirectory(dir);
  const meta = read(join(dir, 'built.json'));
  const { platform, version, head, name } = meta;
  assert(types.includes(platform) && name === basename(dir) && ino === meta.ino);
  assert.match(name, new RegExp('^' + platform + '-[A-Za-z0-9]{6}$'));
  assert(!meta.modified, 'Build a clean committed snapshot before release');
  const tags = platform === 'server' ? ['server-v', 'v'] : [platform === 'windows' ? 'v' : platform + '-v'];
  assert(tags.some(prefix => tag === prefix + version), 'Wrong platform or version');
  assert.equal(lookup(tag), head, 'Published revision differs from build');
  const checks = join(dir, 'checks');
  localDirectory(checks);
  localDirectory(join(dir, 'work'));
  localDirectory(join(dir, 'tmp'));
  run(dir, command, { BM_PUBLIC_TAG: tag });
  // Only a successful public verification gets a receipt or rotates evidence.
  const archive = join(root, 'runs', 'build-checks', platform);
  mkdir(archive);
  localDirectory(archive);
  localDirectory(checks);
  assert.deepEqual(readdirSync(dir).sort(), ['built.json', 'checks', 'tmp', 'work']);
  const files = readdirSync(checks, { withFileTypes: true });
  for (const entry of files)
    assert(entry.isFile() && entry.name !== 'verified.json' && /\.(md|txt|png|json|sha256)$/.test(entry.name), 'Unexpected evidence');
  const dest = join(archive, name);
  mkdirSync(dest, { mode: 0o700 });
  for (const entry of files)
    copyFileSync(join(checks, entry.name), join(dest, entry.name));
  record(join(dest, 'verified.json'), { ...meta, tag, verified: Date.now(), archive: localDirectory(dest),
    files: files.map(f => f.name) });
  assert.equal(localDirectory(dir), ino);
  rmSync(dir, { recursive: true });
  const rounds = [];
  for (const entry of readdirSync(archive, { withFileTypes: true })) {
    if (!entry.isDirectory() || !new RegExp('^' + platform + '-[A-Za-z0-9]{6}$').test(entry.name)) continue;
    const path = join(archive, entry.name), receipt = join(path, 'verified.json');
    if (!existsSync(receipt) || !lstatSync(receipt).isFile()) continue;
    let info;
    try { info = read(receipt); } catch { continue; }
    if (info?.name === entry.name && info.platform === platform && info.archive === localDirectory(path) &&
        Array.isArray(info.files) && Number.isFinite(info.verified) &&
        readdirSync(path, { withFileTypes: true }).every(f => f.isFile() &&
          (f.name === 'verified.json' || info.files.includes(f.name))))
      rounds.push({ path, verified: info.verified });
  }
  for (const old of rounds.sort((a,b) => b.verified - a.verified).slice(2))
    rmSync(old.path, { recursive: true });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [action, arg, ...rest] = process.argv.slice(2);
  if (action === 'build' && rest[0] === '--') build(arg, rest.slice(1));
  else if (action === 'verify' && rest[1] === '--') verify(resolve(arg), rest[0], rest.slice(2));
  else throw Error('build <platform> -- <build command> | verify <directory> <published tag> -- <verification command>');
}
