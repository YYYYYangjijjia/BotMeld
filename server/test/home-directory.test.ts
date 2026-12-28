import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  readFileSync,
} from 'node:fs';
import { connected, request } from './connected.ts';
import { serverFolders } from '../src/project-files.ts';

async function fixture(t: TestContext) {
  const base = mkdtempSync(join(tmpdir(), 'bm-home-'));
  const home = join(base, 'person'),
    library = join(home, 'Library');
  const state = join(home, 'service-data'),
    work = join(home, 'workspaces'),
    backup = join(home, 'public', 'operator-copies');
  const originals = {
    HOME: process.env.HOME,
    BOTMELD_PROJECT_ROOTS: process.env.BOTMELD_PROJECT_ROOTS,
    BOTMELD_FILE_EXCLUDES: process.env.BOTMELD_FILE_EXCLUDES,
  };
  t.after(() => {
    for (const [name, value] of Object.entries(originals))
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    rmSync(base, { recursive: true, force: true });
  });
  process.env.HOME = home;
  process.env.BOTMELD_FILE_EXCLUDES = backup;
  delete process.env.BOTMELD_PROJECT_ROOTS;
  assert.equal(homedir(), home);
  for (const path of [
    library,
    state,
    work,
    backup,
    join(home, '.ssh'),
    join(home, '.config'),
    join(home, 'credentials'),
    join(library, 'secret'),
    join(library, 'deny'),
  ]) {
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, 'file.md'), 'fixture');
  }
  writeFileSync(join(home, 'id_rsa'), 'fixture');
  writeFileSync(join(home, 'file.p8'), 'fixture');
  symlinkSync(backup, join(home, 'shortcut'));
  const roots = serverFolders(library, [state, work]);
  const s = await connected(t, Date.now, [], undefined, { harness: {} }, roots);
  t.after(() => s.server.close());
  const owner = (await s.pair('windows', true)).c;
  const phone = (await s.pair('ios', true)).c;
  const dir = s.app.directories!;
  const bot = s.w.register('one', 'Alice');
  const browse = async (path: string) =>
    (
      await request<{ folder: { key?: string; share?: string } }>(owner, '/repositories', {
        kind: 'browse',
        path,
      })
    ).folder;
  const { key, share } = await browse(home);
  assert.ok(key);
  assert.equal(share, undefined);
  const add = () => ({
    kind: 'root',
    action: 'add',
    key,
    confirmed: true,
    version: dir.read().version,
    mode: 'write',
    writable: true,
  });
  const save = async (path: string, mode: string, memberId?: string) =>
    request(owner, '/directories', { path, mode, memberId, version: dir.read(memberId, path).version });
  const io = (path: string, content?: string) => s.script('one', 'directory_files', { path, content });
  return {
    ...s,
    base,
    home,
    state,
    work,
    library,
    owner,
    phone,
    browse,
    key,
    dir,
    bot,
    roots,
    add,
    io,
    save,
  };
}
const files = (path: string) => '/project-files?server=1&path=' + encodeURIComponent(path);
test('HOME is a file-only Owner choice, never a project or shared base. Private subtrees remain unreachable', async (t) => {
  const { base, home, key, browse, owner, phone, add, io, dir, roots } = await fixture(t);
  assert.equal((await browse(base)).key, undefined);
  assert.equal((await browse('/')).key, undefined);
  await assert.rejects(request(owner, '/repositories', { kind: 'scan', key }), /denied/);
  await assert.rejects(
    request(owner, '/repositories', { kind: 'shareRoot', key, path: home, enabled: true, confirmed: true }),
    /denied/,
  );
  await assert.rejects(request(phone, '/directories', add()), /denied|owner_required/);
  await request(owner, '/directories', add());
  assert.deepEqual(
    (await request<ReturnType<typeof dir.read>>(phone, '/directories')).items.map((i) => i.path),
    ['Library'],
  );
  await assert.rejects(request(phone, files('person')), /invalid_project_path|owner_required/);
  await assert.rejects(
    request(phone, '/directories', {
      kind: 'root',
      action: 'remove',
      path: 'person',
      confirmed: true,
      version: dir.read(undefined, 'person').version,
    }),
    /owner_required/,
  );
  await assert.rejects(
    request(phone, '/directories', {
      path: 'person/public',
      mode: 'read',
      version: dir.read(undefined, 'person/public').version,
    }),
    /owner_required/,
  );
  const top = await request<{ items: { name: string }[] }>(owner, files('person'));
  assert.deepEqual(top.items.map((i) => i.name).sort(), ['Library', 'public']);
  assert.doesNotMatch(await io('person/public'), /operator-copies/);
  for (const path of [
    '.ssh/file.md',
    '.config/file.md',
    'credentials/file.md',
    'id_rsa',
    'file.p8',
    'service-data/file.md',
    'workspaces/file.md',
    'public/operator-copies/file.md',
    'shortcut/file.md',
    'Library/secret/file.md',
  ]) {
    await assert.rejects(request(owner, files('person/' + path)));
    assert.match(await io('person/' + path), /denied|unavailable/);
  }
  assert.match(await io('person/public/operator-copies/new.md', 'no'), /denied/);
  await assert.rejects(browse(join(home, 'public', 'operator-copies')), /denied/);
  assert.equal(roots.ownerOnly('person'), true);
});

test('HOME coexists with pinned children. Rules, writes and member overrides agree through both paths', async (t) => {
  const { home, owner, dir, add, io, save, bot, library, app, state, work } = await fixture(t);
  await save('Library/deny', 'none');
  await request(owner, '/directories', add());
  assert.match(await io('person/Library/deny/file.md'), /denied/);
  assert.match(await io('Library/deny/file.md'), /denied/);
  assert.match(await io('person/Library/test.md', 'saved'), /saved/);
  assert.equal(readFileSync(join(library, 'test.md'), 'utf8'), 'saved');
  await save('person/Library', 'read', bot.id);
  assert.equal(dir.read(bot.id, 'Library').items.find((i) => i.path === 'Library')?.custom, 'read');
  assert.match(await io('Library/new.md', 'no'), /denied/);
  assert.match(await io('person/Library/new.md', 'no'), /denied/);
  await save('Library', 'inherit', bot.id);
  assert.match(await io('Library/new.md', 'yes'), /saved/);
  mkdirSync(join(home, 'later'));
  assert.match(await io('person/later/test.md', 'saved'), /saved/);
  await save('person/later', 'none');
  assert.match(await io('person/later/test.md'), /denied/);
  const restart = serverFolders(library, [state, work], undefined, app.store.db);
  restart.restore(app.store.db);
  assert.equal(restart.ownerOnly('person'), true);
  assert.equal(restart.writable.has(home), true);
  await assert.rejects(restart.browse('person/workspaces/file.md'));
  const remove = (path: string) =>
    request(owner, '/directories', {
      kind: 'root',
      action: 'remove',
      path,
      confirmed: true,
      version: dir.read(undefined, path).version,
    });
  await remove('Library');
  assert.match(await io('person/Library/test.md'), /denied/);
  await remove('person');
  assert.equal(dir.read().items.length, 0);
});

test('a replaced child cannot be read through the parent alias', async (t) => {
  const { owner, add, io, library } = await fixture(t);
  await request(owner, '/directories', add());
  renameSync(library, library + '-moved');
  mkdirSync(library);
  writeFileSync(join(library, 'file.md'), 'wrong');
  await assert.rejects(request(owner, files('person/Library/file.md')));
  assert.match(await io('person/Library/file.md'), /denied|changed|unavailable/);
  assert.match(await io('person/Library/new.md', 'no'), /denied|changed|unavailable/);
});

test('an explicitly disabled child write ceiling cannot be reopened by adding HOME', async (t) => {
  const { owner, dir, add, io, save, bot } = await fixture(t);
  await request(owner, '/directories', {
    kind: 'root',
    action: 'access',
    path: 'Library',
    mode: 'inherit',
    writable: false,
    confirmed: true,
    version: dir.read(undefined, 'Library').version,
  });
  await request(owner, '/directories', add());
  assert.equal(dir.read(bot.id).items.find((i) => i.path === 'Library')?.mode, 'read');
  assert.match(await io('person/Library/new.md', 'no'), /denied/);
  await assert.rejects(save('person/Library', 'write', bot.id), /denied/);
  assert.match(await io('person/public/new.md', 'ok'), /saved/);
});

test('paired owner manages ordinary documents, managers can opt into safe dotfiles only',async t => {
  const { app, owner, phone, library, add, pair } = await fixture(t);
  await request(owner,'/directories',add());
  const standard=(await pair('ios',false)).c;
  const at='/project-files?server=hidden&path=Library';
  const items=async ()=>(await request<{items:{name:string;revision:string}[]}>(owner,at)).items;
  const mutate=(action:string,name:string,params={}) => request(owner,'/project-files',{action,path:'Library/'+name,...params});
  writeFileSync(join(library,'.env'),'hidden');
  writeFileSync(join(library,'.gitignore'),'ignored');
  const read=await request<{items:{name:string}[]}>(phone,at);
  assert.ok(read.items.some(i => i.name==='.gitignore'));
  assert.ok(!read.items.some(i => i.name==='.env'));
  await assert.rejects(request(standard,at),/admin_required/);
  await assert.rejects(request(phone,'/project-files',{action:'create',path:'Library/new',content:'data'}),/owner_required/);
  await assert.rejects(request(phone,at+'%2F.env'),/invalid_project_path/);
  await assert.rejects(request(owner,'/project-files?server=hidden&path=person%2F.ssh'),/invalid_project_path/);
  for (const name of ['../escape','.ssh/k','secret','auth.json','.env','.config/t','a//b']) {
    await assert.rejects(mutate('create',name,{content:'a'}));
  }
  await mutate('mkdir','new');
  await mutate('create','new/note.md',{content:'one'});
  await assert.rejects(mutate('create','new/note.md',{content:'other'}),/changed/);
  const folder=(await items()).find(i => i.name==='new')!;
  await assert.rejects(mutate('remove','new',{revision:folder.revision,confirmed:true}),/folder_not_empty/);
  const list=async ()=>(await request<{items:{name:string;revision:string}[]}>(owner,at+'%2Fnew')).items;
  const first=(await list())[0]!;
  await mutate('edit','new/note.md',{revision:first.revision, content:'two'});
  await assert.rejects(mutate('edit','new/note.md',{revision:first.revision,content:'stale'}),/changed/);
  assert.equal(readFileSync(join(library,'new/note.md'),'utf8'),'two');
  await mutate('rename','new/note.md',{revision:(await list())[0]!.revision,name:'notes.md'});
  const renamed=(await list())[0]!;
  assert.equal(renamed.name,'notes.md');
  await assert.rejects(mutate('remove','new/notes.md',{revision:renamed.revision}),/denied/);
  await mutate('remove','new/notes.md',{revision:renamed.revision,confirmed:true});
  await mutate('remove','new',{revision:(await items()).find(i=>i.name==='new')!.revision,confirmed:true});
  assert.ok(!(await items()).some(i=>i.name==='new'));
  assert.ok(app.directories);
});

type HostPage = {items: {name:string; folder:boolean; revision:string; link?:boolean}[]; parent:string; next?:number};
const host = (action:string,path:string,options={}) => ({server:'host',action,path,...options});
const route = '/project-files';

test('only a paired owner can manage Linux paths without registering them, including with an empty catalog', async t => {
  const roots = serverFolders('',[]);
  const s = await connected(t,Date.now,[],undefined,{},roots);
  t.after(()=>s.server.close());
  const {c,id} = await s.pair('windows',true);
  const where = mkdtempSync(join(tmpdir(),'bm-host-'));
  t.after(()=>rmSync(where,{recursive:true,force:true}));
  const manager = (await s.pair('ios',true)).c;
  const plain = (await s.pair('android',false)).c;
  const view = await request<{serverHome:string;serverFolders:boolean}>(c,'/workspace');
  assert.equal(view.serverHome,homedir());
  assert.equal(view.serverFolders,true);
  const list = (hidden=false)=>request<HostPage>(c,route,host('list',where,{hidden}));
  const {parent} = await list();
  const path = join(where,'.local-note');
  const create = host('create',path,{parent,content:'one'});
  for (const other of [s.admin, manager, plain]) {
    assert.equal((await request<{serverHome?:string}>(other,'/workspace')).serverHome,undefined);
    for (const data of [host('list',where),create,host('read',path)])
      await assert.rejects(request(other,route,data),/owner_required/);
  }
  await request(c,route,create);
  assert.equal((await list()).items.length,0);
  const entry = (await list(true)).items[0]!;
  const {content}=await request<{content:string}>(c,route,host('read',path,{revision:entry.revision,offset:0}));
  assert.equal(Buffer.from(content,'base64').toString(),'one');
  await request(c,route,host('edit',path,{parent,revision:entry.revision,content:'second'}));
  await assert.rejects(request(c,route,host('edit',path,{parent,revision:entry.revision,content:'stale'})),/changed/);
  await assert.rejects(request(c,route,host('rename',path,{parent,revision:(await list(true)).items[0]!.revision,name:'../bad'})),/invalid/);
  await request(c,route,host('rename',path,{parent,revision:(await list(true)).items[0]!.revision,name:'note.md'}));
  const renamed = join(where,'note.md');
  assert.equal(readFileSync(renamed,'utf8'),'second');
  const revision = (await list()).items[0]!.revision;
  await assert.rejects(request(c,route,host('remove',renamed,{parent,revision})),/denied/);
  await request(c,route,host('remove',renamed,{parent,revision,confirmed:true}));
  await request(c,route,host('mkdir',join(where,'child'),{parent}));
  assert.ok((await list()).items[0]?.folder);
  assert.equal(roots.enabled,false);
  await request(s.admin,'/devices',{kind:'permission',deviceId:id,revision:s.app.devices.device(id).permissionRevision,level:'manager'});
  await assert.rejects(request(c,route,create),/owner_required/);
  await assert.rejects(request(c,route,host('list',where)),/owner_required/);
});

test('host file edits honor Linux write permissions, stale parents and alias isolation', async t => {
  const {owner,home,base,state,io,dir} = await fixture(t);
  const before=dir.read().version;
  const list=(path:string)=>request<HostPage>(owner,route,host('list',path,{hidden:true}));
  const {parent}=await list(home);
  const file=join(home,'readonly.txt');
  writeFileSync(file,'original',{mode:0o400});
  const revision=(await list(home)).items.find(i=>i.name==='readonly.txt')!.revision;
  await assert.rejects(request(owner,route,host('edit',file,{parent,revision,content:'lost'})),/denied/);
  assert.equal(readFileSync(file,'utf8'),'original');
  for(const invalid of ['Library',home+'/..',home+'//sub','/proc','/sys','/dev'])
    await assert.rejects(list(invalid),/denied|invalid/);
  assert.ok((await list(state)).items.some(i=>i.name==='file.md'));
  const other=join(base,'unregistered');
  mkdirSync(other);
  const old=await list(other);
  renameSync(other,other+'-old');
  mkdirSync(other);
  await assert.rejects(request(owner,route,host('create',join(other,'new'),{parent:old.parent,content:'lost'})),/changed/);
  assert.equal(dir.read().version,before);
  await assert.rejects(request(owner,files(other)),/invalid/);
  assert.match(await io(other),/denied/);
});

test('owner listing paginates, follows ordinary links for previews and rejects changed or special targets', async t => {
  const {owner,base} = await fixture(t);
  const path=join(base,'archive');
  mkdirSync(path);
  const note=join(path,'.note.txt');
  writeFileSync(note,'private fixture');
  symlinkSync(note,join(path,'reference'));
  symlinkSync('/proc',join(path,'virtual'));
  const list=(start=0)=>request<HostPage>(owner,route,host('list',path,{start}));
  const page=await list();
  assert.deepEqual(page.items.map(i=>i.name),['reference']);
  const {revision,link}=page.items[0]!;
  assert.ok(link);
  await assert.rejects(request(owner,route,host('list',join(path,'virtual'))),/denied/);
  await assert.rejects(request(owner,route,host('edit',join(path,'reference'),{revision,parent:page.parent,content:'no'})),/changed/);
  const result=await request<{content:string}>(owner,route,host('read',join(path,'reference'),{revision,offset:0}));
  assert.equal(Buffer.from(result.content,'base64').toString(),'private fixture');
  writeFileSync(note,'changed fixture');
  await assert.rejects(request(owner,route,host('read',note,{revision,offset:0})),/changed/);
  for(let i=0;i<201;i++) writeFileSync(join(path,'note'+i),'');
  const first=await list();
  assert.equal(first.items.length,200);
  const second=await list(first.next);
  assert.equal(second.next,undefined);
  assert.equal(new Set([...first.items,...second.items].map(i=>i.name)).size,202);
});
