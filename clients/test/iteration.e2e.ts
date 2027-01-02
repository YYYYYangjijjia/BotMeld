import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connected } from '../../server/test/connected.ts';
import { desktop, pair } from './desktop.ts';
import { until } from '../../server/test/util.ts';

test('single-line pane resizing and phone controls keep the live conversation', { timeout: 65000 }, async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  const sid = s.cmd('home','project',{projectId:'paper',name:'文献笔记',coordinatorName:'Alice',
    coordinator:{pet:{kind:'fox',color:'#DE7751',item:'leaf'}},team:[{name:'Bob',title:'文献综述'}]}).sessionId!;
  const output = s.app.messages.output.bind(s.app.messages);
  const exchanges = [
    ['这周先读哪几篇？','先看两篇综述，梳理研究中常用的睡眠分期标准。'],
    ['也帮我对照一下两篇文章的实验设计。','我会重点对照样本选择、睡眠监测方法和记忆测试的时间安排。'],
  ];
  for (const [question,answer] of exchanges) {
    s.app.messages.output = (state,turn,e) => output(state,turn,e.type==='message.completed'?{...e,text:answer!}:e);
    await s.chat(sid,question!);
    await until(()=>!s.state(sid)?.active && s.app.messages.page(sid,0,1,true).messages.at(-1)?.text===answer);
  }
  const d=await desktop();
  t.after(d.close);
  const {page:p,shot}=d;
  await d.size(1440,900);
  await pair(p,s.server.port,await s.invite(s.admin,true));
  await p.locator('.pet-head .who').waitFor();
  const composer=p.locator('main #message');
  const pick=p.getByLabel('选择文件',{exact:true});
  await pick.setInputFiles(Array.from({length:9},(_,i)=>({name:'笔记-'+(i+1)+'.txt',mimeType:'text/plain',buffer:Buffer.from('notes')})));
  await p.locator('.pick').nth(8).waitFor();
  assert.doesNotMatch(await p.locator('.composer-area').innerText(),/2 MiB/);
  await pick.setInputFiles({name:'无内容.txt',mimeType:'text/plain',buffer:Buffer.from('')});
  await p.getByText(/附件不能为空/).first().waitFor();
  for (const side of ['left','right']) {
    const bar=p.locator('.'+side+'-split');
    await p.waitForFunction(()=>!document.querySelector('.workspace')!.getAnimations().length);
    const r=(await bar.boundingBox())!;
    const x=r.x+5;
    await p.mouse.move(x,300);
    assert.equal(await bar.evaluate(el=>getComputedStyle(el,'::after').width),'1px');
    await p.mouse.down();
    await p.mouse.move(x+32,300,{steps:4});
    assert.deepEqual(await bar.evaluate(el=>[getComputedStyle(el).outlineStyle,getComputedStyle(el,'::after').width]),['none','2px']);
    await p.mouse.up();
    await bar.dblclick();
    await p.mouse.move(40,270);
    await p.waitForFunction(sel=>getComputedStyle(document.querySelector(sel)!,'::after').opacity==='0','.'+side+'-split');
    await bar.focus();
    await bar.press('ArrowRight');
    assert.equal(await bar.evaluate(el=>getComputedStyle(el,'::after').width),'2px');
    await bar.evaluate(el=>(el as HTMLElement).blur());
  }
  for (let i=0;i<9;i++) await p.locator('.pick button').first().click();
  await p.getByText(/附件不能为空/).first().waitFor({state:'hidden'});
  await shot('windows-038');
  await d.size(375,667);
  await p.locator('.phone-head').waitFor();
  await p.locator('.phone-balance').filter({hasText:'%'}).waitFor();
  assert.equal(await p.locator('.composer .engine').count(),0);
  await shot('phone-se-project');
  await p.locator('.phone-balance').click();
  await p.locator('.sheet-engine[open] .meter').first().waitFor();
  await shot('phone-se-model');
  await p.keyboard.press('Escape');
  await composer.fill('先从入组标准开始。');
  await p.locator('.project-route').waitFor();
  await p.waitForFunction(()=>document.querySelector('.phone-head')!.getBoundingClientRect().height<=56);
  await shot('phone-se-compact');
  await composer.blur();
  await d.size(430,932);
  await shot('phone-wide-project');
  const who=p.locator('.phone-head .who');
  await who.hover();
  await p.mouse.down();
  await p.locator('dialog.sheet-profile[open]').waitFor();
  await p.mouse.up();
  await p.keyboard.press('Escape');
  assert.equal(await composer.inputValue(),'先从入组标准开始。');
});

test('desktop chat copies a typeset LaTeX expression once with its original delimiters', {timeout:40000}, async t => {
  const { formulaReply, objective } = await import('./formula-fixture.ts');
  const s = await connected(t);
  t.after(() => s.server.close());
  const { sessionId } = s.cmd('home','project',{projectId:'paper',name:'Study',coordinatorName:'Alice'});
  await formulaReply(s, sessionId);
  await until(() => s.replies(sessionId).at(-1)?.status === 'complete');
  const d = await desktop();
  t.after(d.close);
  const p = d.page;
  await d.size(1280,860);
  await pair(p,s.server.port,await s.invite(s.admin,true));
  const formula = p.locator('main .theirs .display-formula').first();
  await formula.locator('.katex-html').waitFor();
  await p.evaluate(() => document.fonts.ready);
  await d.shot('chat-math');
  const point = await formula.evaluate(el => {
    const range = document.createRange();
    range.selectNode(el);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    const box = el.getBoundingClientRect();
    return { x:box.x+box.width/2,y:box.y+box.height/2 };
  });
  await p.keyboard.press('Control+c');
  assert.equal(await d.instance.evaluate(({ clipboard }) => clipboard.readText()), objective);
  await d.instance.evaluate(({ clipboard }) => clipboard.clear());
  await p.mouse.click(point.x,point.y,{button:'right'});
  await p.locator('.excerpt-menu').getByText('复制',{exact:true}).click();
  assert.equal(await d.instance.evaluate(({ clipboard }) => clipboard.readText()), objective);
});
