// A local run owns exactly one disposable tree. Hosted jobs have isolated runners.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync,
  readdirSync, readlinkSync, readSync, realpathSync, rmSync, rmdirSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const source = resolve(import.meta.dirname, '..');
const results = resolve(process.env.BOTMELD_RESULTS || join(homedir(), 'Codex_Results', 'BotMeld'));
const platforms = ['windows', 'ios', 'server', 'android'];
const git = (...args) => execFileSync('git', args, { cwd: source, encoding: 'utf8' });
const read = path => {
  assert(lstatSync(path).isFile() && realpathSync(path) === path, 'Expected a regular file');
  return JSON.parse(readFileSync(path, 'utf8'));
};
const record = (path, data) => writeFileSync(path, JSON.stringify(data) + '\n', { flag: 'wx', mode: 0o600 });
const mkdir = path => mkdirSync(path, { recursive: true, mode: 0o700 });
const layout = ['work','tmp','checks'];

function localDirectory(path) {
  const stat = lstatSync(path);
  assert(stat.isDirectory() && realpathSync(path) === path && stat.uid === process.getuid(), 'Unexpected build directory');
  return stat.ino;
}

function fingerprint(dir) {
  return [dir, ...layout.map(name => join(dir,name))].map(localDirectory);
}

function owned(dir, root) {
  assert.equal(dirname(dir), join(root, 'tmp', 'builds'));
  const ids = fingerprint(dir);
  const meta = read(join(dir, 'run.json'));
  assert(platforms.includes(meta.platform) && meta.name === basename(dir));
  assert.match(meta.name, new RegExp('^'+meta.platform+'-[A-Za-z0-9]{6}$'));
  assert.deepEqual(ids, meta.ids, 'Build directories changed');
  return meta;
}

// No dependency, browser or SDK cache is traversed through a symlink.
function inspect(dir, visit) {
  const device = lstatSync(dir).dev;
  let bytes = 0;
  function walk(path) {
    const stat = lstatSync(path);
    assert(stat.uid === process.getuid() && stat.dev === device, 'Unexpected owner or volume');
    if (stat.isDirectory() || stat.nlink === 1) bytes += stat.blocks * 512;
    if (stat.isDirectory()) {
      for (const entry of readdirSync(path)) walk(join(path,entry));
    } else if (stat.isFile()) visit?.(path, stat);
    else assert(stat.isSymbolicLink(), 'Unexpected special file');
  }
  walk(dir);
  return bytes;
}

function idle(dir) {
  if (process.platform === 'linux') {
    const mount = dir.replaceAll(' ', '\\040');
    assert(!readFileSync('/proc/self/mountinfo','utf8').split('\n').some(row =>
      row.split(' ')[4]?.startsWith(mount + '/')), 'Mount inside build directory');
  }
  const sudo = process.env.BM_SUDO_LSOF === '1';
  if (sudo || process.platform !== 'linux') {
    const args = ['-nP', '-t', '+D', dir];
    const check = sudo ? spawnSync('sudo',['-n','/usr/bin/lsof',...args],{encoding:'utf8'}) :
      spawnSync('lsof',args,{encoding:'utf8'});
    assert(check.status === 1 && !check.stderr && !check.stdout, 'Cannot confirm directory is idle');
    return;
  }
  const check = path => {
    let target;
    try { target = readlinkSync(path); } catch (e) {
      if (e.code === 'ENOENT') return;
      throw e;
    }
    assert(target !== dir && !target.startsWith(dir + sep), 'Build directory still in use');
  };
  for (const pid of readdirSync('/proc').filter(name => /^\d+$/.test(name))) {
    const proc = join('/proc',pid);
    try {
      if (lstatSync(proc).uid !== process.getuid()) continue;
      check(join(proc,'cwd'));
      check(join(proc,'exe'));
      assert(!readFileSync(join(proc,'maps'),'utf8').includes(dir+'/'), 'Build file in use');
      for (const fd of readdirSync(join(proc,'fd'))) check(join(proc,'fd',fd));
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  }
}

function lock(path, action, retries = 0) {
  for (;;) {
    try { mkdirSync(path, {mode:0o700}); break; }
    catch (e) {
      if (e.code !== 'EEXIST' || retries-- <= 0) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20);
    }
  }
  try { return action(); } finally { rmdirSync(path); }
}

function digest(path) {
  const hash = createHash('sha256'), buffer = Buffer.alloc(256 * 1024);
  const fd = openSync(path, 'r');
  try {
    let n;
    while ((n = readSync(fd, buffer))) hash.update(buffer.subarray(0,n));
    return hash.digest('hex');
  } finally { closeSync(fd); }
}

function inventory(dir) {
  const work = join(dir, 'work');
  const outputs = ['release','clients/out','clients/out-ios','clients/out-android'].map(p => join(work,p));
  const assets = [];
  const allocated = inspect(dir, (path, stat) => {
    const name = basename(path);
    if (outputs.includes(dirname(path))) {
      if (name === 'source.json' && dirname(path) === join(work,'clients/out-ios')) return;
      assert(stat.size && !assets.some(a => a.name === name), 'Empty or duplicate release file');
      assets.push({name, size:stat.size, sha256:digest(path)});
    } else if (/\.(exe|ipa|apk|aab|zip|tar\.gz)$/i.test(path) && (path.startsWith(work + sep) ||
      (/^BotMeld[-_.]/i.test(name) && !path.startsWith(join(dir,'tmp','verify-'))))) {
      // Packaging tools unpack executables here before producing the installer.
      assert(/[/\\](node_modules|\.package-[^/\\]+)[/\\]/.test(path), 'Undeclared package outside the release directory');
    }
  });
  return { allocated, assets:assets.sort((a,b) => a.name.localeCompare(b.name)) };
}

function run(dir, command, phase, extra = {}) {
  assert(command.length, 'Missing command');
  const work = join(dir,'work'), temp = mkdtempSync(join(dir,'tmp',phase+'-'));
  // Chromium creates a Unix socket under TMPDIR, limited to 108 bytes on Linux.
  const scratch = join(dir,'tmp');
  const result = spawnSync(command[0], command.slice(1), {
    cwd: work, stdio: ['inherit', 2, 2],
    env: { ...process.env, BM_SOURCE: source, BM_RUN:dir, BM_CHECKS:join(dir,'checks'),
      BM_ASSETS:join(work,'release'), BOTMELD_OUTPUT:join(work,'clients/out'),
      BM_SCREENSHOTS:process.env.BM_SCREENSHOTS ? join(temp,'screenshots') : '',
      TMPDIR:scratch, TMP:scratch, TEMP:scratch, RUNNER_TEMP:scratch, ...extra },
  });
  record(join(temp,'result.json'), {phase, exit:result.status, signal:result.signal, error:result.error?.code});
  assert.equal(result.status, 0, phase+' failed, see '+temp);
}

export function build(platform, command, check = false, root = results) {
  assert(platforms.includes(platform), 'Expected windows, ios, server or android');
  const parent = join(root,'tmp','builds');
  mkdir(parent);
  localDirectory(parent);
  const dir = mkdtempSync(join(parent, platform + '-'));
  console.error('Build directory:', dir);
  const work = join(dir, 'work');
  for (const sub of layout) mkdir(join(dir, sub));
  mkdir(join(work,'release'));
  const inputs = ['clients', 'server', 'scripts', 'shared', 'docs/images', '.github/workflows', 'LICENSE'];
  const head = git('rev-parse', 'HEAD').trim();
  const modified = !!git('status', '--porcelain', '--', ...inputs);
  const version = read(join(source, 'clients/package.json')).version;
  const meta = { name:basename(dir), platform, head, version, modified, check, ids:fingerprint(dir) };
  record(join(dir,'run.json'), meta);
  const files = git('ls-files', '-z', '--', ...inputs).split('\0').filter(Boolean);
  if (modified) files.push(...git('ls-files','--others','--exclude-standard','-z','--',
    'clients/src','clients/test','server/src','server/test','server/scripts').split('\0')
    .filter(name => /\.(tsx?|css|mjs)$/.test(name)));
  if (modified && platform === 'android') files.push(...git('ls-files','--others','--exclude-standard','-z','--',
    'clients/android/app/src','clients/scripts/android-build.sh','clients/scripts/android-device.sh','clients/scripts/android-icons.mjs').split('\0')
    .filter(name => /\.(java|kt|xml|sh|mjs)$/.test(name)));
  for (const name of files) {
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
  run(dir,command,check ? 'check' : 'build');
  const {assets} = inventory(dir);
  if (check) assert(!assets.length, 'Test produced a release candidate; retaining it');
  record(join(dir,'built.json'), {assets});
  if (check) return finish(dir,meta,{assets},root);
  return dir;
}

function published(tag) {
  const gh = (...args) => execFileSync('gh', args, { cwd:source, encoding:'utf8' });
  const release = JSON.parse(gh('api', 'repos/{owner}/{repo}/releases/tags/'+tag));
  return { ...release, head: gh('api', 'repos/{owner}/{repo}/commits/'+tag, '--jq', '.sha').trim() };
}

function confirm(meta, tag, assets, lookup) {
  const {platform,version,head} = meta;
  assert(!meta.check && !meta.modified, 'Release requires a clean committed build');
  const tags = platform === 'server' ? ['server-v', 'v'] : [platform === 'windows' ? 'v' : platform + '-v'];
  assert(tags.some(prefix => tag === prefix + version), 'Wrong platform or version');
  const extension = {ios:/\.ipa$/, android:/\.(apk|aab)$/, windows:/\.(exe|zip)$/, server:/\.tar\.gz$/}[platform];
  assert(assets.some(a => extension.test(a.name) && a.name.includes('-'+version+'-') ||
    platform === 'server' && a.name === 'BotMeld-Server-'+version+'.tar.gz'), 'Missing platform package');
  const release = lookup(tag);
  assert(release.tag_name === tag && release.draft === false && Date.parse(release.published_at) &&
    release.head === head, 'Not published at the built commit');
  for (const a of assets) {
    const remote = release.assets.filter(r => r.name === a.name);
    assert(remote.length === 1 && remote[0].state === 'uploaded' && remote[0].size === a.size &&
      remote[0].digest === 'sha256:'+a.sha256, 'Missing or mismatched public asset: '+a.name);
  }
  return release.published_at;
}

export function verify(dir, tag, command, lookup = published, root = results, dry = false) {
  const meta = owned(dir,root);
  const before = read(join(dir,'built.json'));
  const verifyAssets = () => {
    const {allocated,assets} = inventory(dir);
    for (const file of before.assets) assert.deepEqual(assets.find(a=>a.name===file.name),file,'Candidate changed');
    const publishedAt = confirm(meta,tag,assets,lookup);
    return {allocated,assets,publishedAt};
  };
  if (dry) return {dryRun:true,...verifyAssets()};
  return lock(dir+'.lock', () => {
    verifyAssets();
    run(dir,command,'verify',{BM_PUBLIC_TAG:tag});
    assert.deepEqual(owned(dir,root),meta);
    return finish(dir,meta,{tag,...verifyAssets()},root);
  });
}

function finish(dir,meta,summary,root) {
  assert.deepEqual(owned(dir,root),meta);
  record(join(dir,'passed.json'), {...meta,...summary,verified:Date.now(),result:'passed'});
  return cleanup(dir,root,false,true);
}

function rotate(archive,platform) {
  const rounds = [];
  for (const entry of readdirSync(archive, {withFileTypes:true})) {
    if (!entry.isDirectory() || !new RegExp('^'+platform+'-[A-Za-z0-9]{6}$').test(entry.name)) continue;
    const path = join(archive,entry.name);
    let info;
    try { info = read(join(path,'verified.json')); } catch { continue; }
    if (info?.name === entry.name && info.platform === platform && info.archive === localDirectory(path) &&
        Array.isArray(info.files) && Number.isFinite(info.verified) && info.result === 'passed' &&
        readdirSync(path,{withFileTypes:true}).every(f => f.isFile() && (f.name==='verified.json' || info.files.includes(f.name))))
      rounds.push({ path, verified:info.verified });
  }
  for (const old of rounds.sort((a,b)=>b.verified-a.verified).slice(2)) {
    idle(old.path);
    rmSync(old.path,{recursive:true});
  }
}

export function cleanup(dir,root = results,dry = false,locked = false) {
  assert.equal(dirname(dir),join(root,'tmp','builds'));
  if (!existsSync(dir)) return {removed:false,freedBytes:0};
  const meta = owned(dir,root);
  const {allocated,assets} = inventory(dir);
  const pass = join(dir,'passed.json');
  if (dry) return {dryRun:true,allocated,eligible:existsSync(pass)};
  if (!locked) return lock(dir+'.lock',()=>cleanup(dir,root,false,true));
  const info = read(pass);
  for (const key of Object.keys(meta)) assert.deepEqual(info[key],meta[key]);
  assert.deepEqual(info.assets,assets);
  assert(info.result==='passed' && (meta.check ? !assets.length : info.publishedAt && info.tag && assets.length));
  assert.deepEqual(readdirSync(dir).sort(),['built.json','checks','passed.json','run.json','tmp','work']);
  idle(dir);
  const checks = join(dir,'checks');
  const archive = join(root,'runs',meta.check?'test-checks':'build-checks',meta.platform);
  mkdir(archive);
  localDirectory(archive);
  const dest = join(archive,meta.name);
  const entries = readdirSync(checks,{withFileTypes:true});
  let evidenceBytes = 0;
  const files = entries.map(e=>{
    assert(e.isFile() && e.name!=='verified.json' && /\.(md|txt|png|json|sha256)$/.test(e.name),'Unexpected evidence');
    evidenceBytes += lstatSync(join(checks,e.name)).size;
    return e.name;
  });
  assert(evidenceBytes<=12*1024*1024,'Keep only necessary evidence in BM_CHECKS');
  if (!existsSync(dest)) {
    mkdirSync(dest,{mode:0o700});
    for (const file of files) copyFileSync(join(checks,file),join(dest,file));
    record(join(dest,'verified.json'),{...info,files,archive:localDirectory(dest)});
  } else assert.deepEqual(read(join(dest,'verified.json')),{...info,files,archive:localDirectory(dest)});
  assert.deepEqual(owned(dir,root),meta);
  rmSync(dir,{recursive:true});
  // Concurrent successful runs can finish together. Rotate serially.
  const guard = join(archive,'.rotate');
  lock(guard,()=>rotate(archive,meta.platform),100);
  return {removed:true,freedBytes:allocated,receipt:join(dest,'verified.json')};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [action,arg,...rest] = process.argv.slice(2);
  if ((action==='build'||action==='check') && rest[0]==='--') console.log(build(arg,rest.slice(1),action==='check'));
  else if (action==='verify' && ['--','--dry-run'].includes(rest[1]))
    console.log(verify(resolve(arg),rest[0],rest.slice(2),published,results,rest[1]==='--dry-run'));
  else if (action==='clean' && (!rest.length || rest.join()==='--dry-run')) console.log(cleanup(resolve(arg),results,!!rest.length));
  else throw Error('build|check <platform> -- <command> | verify <directory> <tag> -- <command> | clean <directory> [--dry-run]');
}
