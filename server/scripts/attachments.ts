// Opt in only. Synthetic files, isolated data, no existing thread or account settings changed.
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localCodex } from '../src/codex/host.ts';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';
import { codeOf, delay, Fault } from '../src/common.ts';

async function run() {
  const provider = process.argv[2];
  if (process.argv[3] !== '--live' || !['codex','claude','antigravity'].includes(provider ?? ''))
    throw new Fault('live_opt_in_required');
  const dir = mkdtempSync(join(tmpdir(), 'bm-attachment-probe-'));
  const cwd = join(dir, 'work');
  mkdirSync(cwd);
  const app = new Runtime(new Store(join(dir, 'state.db'), 'isolated'), {
    launch: localCodex(cwd),
    chatEngines: { root: join(dir, 'engines') },
    harness: { write: false, web: false, memory: false, apps: false, extensions: false, subagents: false },
    session: { ephemeral: true, instructions: 'Isolated attachment check. No web, edits or other files.' },
    autoRegister: true,
  });
  const sessionId = 'sample';
  const device = 'server';
  const marker = randomBytes(8).toString('hex');
  const upload = (name: string, content: Buffer) => {
    const id = randomBytes(16).toString('hex');
    const hash = createHash('sha256').update(content).digest('hex');
    app.uploads.command(device, {kind:'begin', bytes:content.length, hash, sessionId, id, name});
    for (let offset = 0; offset < content.length; offset += 65536)
      app.uploads.command(device, {kind:'append', offset, id, content:content.subarray(offset,offset+65536).toString('base64')});
    return id;
  };
  try {
    if (provider === 'claude' || provider === 'antigravity') await app.inspect(provider);
    app.work.command({kind:'bot', sessionId, id:'create', name:'Inspector', provider, model:null});
    const image = process.argv[4];
    const data = image ? readFileSync(image) : Buffer.from(marker);
    const attachments = [upload('first.txt',randomBytes(10)),upload(image ? 'second.png':'second.txt',data),upload('last.csv',Buffer.from('a,b'))];
    const cursor = app.store.latest();
    const text = '仅调用 attachment_read (mode=native) 获取第2个附件的路径，再用原生只读工具读取它，不读第一或第三个。' +
      (image ? '只用英文回答图片中央图形的颜色和形状。' : '只回答第二份文件中的代号。');
    await app.store.fromDevice(device, () => app.command({ kind:'message', id:'readsecond', sessionId, text, attachments }));
    for (let i = 0; i < 1100; i++) {
      await delay(100);
      const s = app.work.ledger.state(sessionId)!;
      if (s.review || s.recovery?.status === 'failed' || s.active?.questions.length)
      {
        console.log({provider, reads:app.uploads.list(device, sessionId).items.filter(f=>f.accessedAt).map(f=>f.name),
          tools:app.store.after(cursor,256).map(e=>e.event).filter(e=>e.type==='tool.completed').map(e=>[e.tool,e.status])});
        throw new Fault(s.review?.reason ?? s.recovery?.reason ?? 'blocked');
      }
      if (s.active || s.queue.length) continue;
      const answer = app.messages.page(sessionId,0,100).messages.filter(m => m.direction === 'out' && m.status === 'complete').at(-1)?.text ?? '';
      const ok = image ? /blue/i.test(answer) && /circle|disk|disc/i.test(answer) : answer.includes(marker);
      const reads = app.uploads.list(device, sessionId).items.filter(f=>f.accessedAt).map(f=>f.name);
      const tools = app.store.after(cursor,256).map(e => e.event).filter(e=>e.type==='tool.completed').map(e=>e.tool);
      console.log({ provider, bytes:data.length, ok, reads, tools });
      if (!ok || reads.length !== 1 || !reads[0]?.startsWith('second.')) throw new Fault('wrong_attachment');
      return;
    }
    throw new Fault('probe_timeout');
  } finally {
    await app.shutdown();
    app.store.close();
    rmSync(dir,{recursive:true,force:true});
  }
}
run().catch(e => { console.error(codeOf(e)); process.exitCode = 1; });
