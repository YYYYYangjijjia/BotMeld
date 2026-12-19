const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const {pathToFileURL} = require('node:url');
const path = require('node:path');

(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROME_PATH || undefined});
  try {
    const page = await browser.newPage({viewport:{width:1280,height:800},reducedMotion:'reduce'});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(3500);
    await page.goto(pathToFileURL(path.join(__dirname,'BotMeld.html')).href);
    const click = async action => page.locator((await page.isVisible('#box')?'#box ':'')+'[data-do="'+action+'"]:visible').first().click();
    const sizes = () => page.evaluate(()=>['#tree','#chat','aside'].map(q=>document.querySelector(q).offsetWidth));
    const drag = async (side,dx,release=true) => {
      const b=await page.locator('#split-'+side).boundingBox();
      const x=b.x+b.width/2;
      await page.mouse.move(x,220);
      await page.mouse.down();
      await page.mouse.move(x+dx,220,{steps:4});
      if(release) await page.mouse.up();
    };
    assert.deepEqual(await sizes(),[264,696,320]);
    const seam = side=>page.locator('#split-'+side).evaluate(el=>{
      const mark=getComputedStyle(el,'::after');
      return {outline:getComputedStyle(el).outlineStyle,width:parseFloat(mark.width),
        opacity:Number(mark.opacity),top:parseFloat(mark.top),target:el.offsetWidth};
    });
    for (const side of ['left','right']) {
      const slider=page.locator('#split-'+side);
      await slider.hover();
      const hover=await seam(side);
      assert.ok(hover.target>=9 && hover.top>0 && hover.width===1 && hover.opacity>0);
      await page.mouse.down();
      const active=await seam(side);
      assert.ok(active.outline==='none' && active.width===2 && active.opacity>hover.opacity);
      await page.mouse.up();
      assert.equal((await seam(side)).opacity,0);
      await slider.press(side==='left'?'ArrowRight':'ArrowLeft');
      const focus=await seam(side);
      assert.ok(focus.outline==='none' && focus.width===2 && focus.opacity>0);
      await slider.press(side==='left'?'ArrowLeft':'ArrowRight');
    }
    await drag('left',76);
    await drag('right',-68);
    await page.reload();
    assert.deepEqual(await sizes(),[340,552,388]);
    await drag('right',-245,false);
    assert.deepEqual(await sizes(),[340,352,588]);
    await page.mouse.move(485,220);
    assert.deepEqual(await sizes(),[340,0,940]);
    await page.mouse.move(495,220);
    assert.deepEqual(await sizes(),[340,0,940]);
    await page.mouse.move(530,220);
    assert.deepEqual(await sizes(),[340,352,588]);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    assert.deepEqual(await sizes(),[340,552,388]);
    await drag('right',-416);
    await click('maximize');
    assert.deepEqual(await sizes(),[340,552,388]);
    await drag('left',-182);
    assert.deepEqual(await sizes(),[240,652,388]);
    await drag('left',-140);
    assert.deepEqual(await sizes(),[0,892,388]);
    await page.locator('#split-left').click();
    assert.deepEqual(await sizes(),[240,652,388]);
    await page.locator('#split-left').dblclick();
    assert.deepEqual(await sizes(),[264,628,388]);
    await page.emulateMedia({reducedMotion:'no-preference'});
    await drag('right',264);
    assert.ok(await page.evaluate(()=>snapMotion?.effect.getTiming().duration===170));
    await page.evaluate(()=>snapMotion.finished);
    assert.deepEqual(await sizes(),[264,1016,0]);
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.locator('#split-right').press('Enter');
    assert.deepEqual(await sizes(),[264,628,388]);
    console.log('分栏偏好、越界拖动、吸附动画、反向拖回、取消及键盘还原通过');

    const positions=()=>page.evaluate(()=>[...document.querySelectorAll('.contact-text,.contact-meta time,.member-main small')].map(el=>{
      const r=el.getBoundingClientRect();
      return [r.x,r.right];
    }));
    const before=await positions();
    await click('fold b');
    await page.evaluate(()=>{people.papers.unread=false;tree()});
    assert.deepEqual(await positions(),before);
    const roles=before.slice(-3);
    assert.equal(new Set(roles.map(pair=>pair[1])).size,1);
    await click('serviceOverview');
    await click('servicePin -3');
    await click('close');
    await click('serviceFold');
    await page.reload();
    assert.equal(await page.locator('#monitorDock .dock-card:visible').count(),0);
    await click('serviceFold');
    await page.locator('#monitorDock .dock-card').click();
    assert.match(await page.innerText('#box'),/计算节点 A/);
    await click('servicePin -3');
    await click('close');
    assert.equal(await page.locator('#monitorDock .dock-card').count(),0);
    await click('memberSettings');
    await click('catalog Skills 成员');
    await click('close');
    await page.locator('#tree [data-do="go b"]').click({button:'right'});
    await click('openMember b');
    assert.match(await page.innerText('#box'),/Bob/);
    await click('close');
    await click('settings');
    assert.equal(await page.locator('#settings [data-do^=catalog]').count(),0);
    await click('close');
    console.log('时间列、未读标记、角色对齐、监控置顶与设置作用域通过');

    await click('tab 成员');
    const seats=page.locator('.desks .seat');
    assert.equal(await seats.count(),5);
    assert.equal((await seats.first().boundingBox()).y,(await seats.nth(1).boundingBox()).y);
    await click('teamMode activity');
    assert.ok(await page.locator('.network-event time').count()>0);
    await seats.first().click();
    assert.equal(await page.evaluate(()=>active),'a');
    assert.ok(await page.evaluate(()=>{
      const past=stamp(Date.now()-3*86400000);
      return recordTime({})==='时间未知' && /^\d{4}-\d\d-\d\d /.test(recordTime(past)) && timestamp(past).includes('datetime=');
    }));
    await page.setViewportSize({width:1120,height:495});
    for (const theme of ['mist light','mist dark']) {
      await page.evaluate(theme=>handle('palette '+theme),theme);
      for (const action of ['profile','settings']) {
        await click(action);
        const result=await page.evaluate(()=>{
          const dialog=document.querySelector('#box'), list=dialog.querySelector('.form-scroll');
          const rect=q=>dialog.querySelector(q).getBoundingClientRect();
          const top=rect('header').top,bottom=rect('.form-footer').top;
          list.scrollTop=list.scrollHeight;
          return list.scrollTop>0 && dialog.scrollHeight===dialog.clientHeight &&
            rect('header').top===top && rect('.form-footer').top===bottom &&
            rect('.form-scroll').bottom<=bottom+1 && getComputedStyle(list).scrollbarWidth==='thin';
        });
        assert.ok(result,theme+' / '+action);
        await click('close');
      }
    }
    await page.setViewportSize({width:1500,height:850});
    // The resize handler cancels a drag in progress. Wait for layout before pressing the splitter.
    await page.waitForFunction(()=>document.querySelector('aside').offsetWidth === 388);
    await drag('left',300);
    assert.equal((await sizes())[0],520);
    await page.setViewportSize({width:1080,height:850});
    await page.waitForFunction(()=>document.querySelector('#tree').offsetWidth === 408);
    const constrained=(await sizes())[0];
    await drag('right',254);
    assert.equal((await sizes())[0],constrained);
    await page.locator('#split-right').press('Enter');
    await drag('right',-248);
    assert.deepEqual(await sizes(),[constrained,0,1080-constrained]);
    await page.keyboard.press('Escape');
    assert.equal((await sizes())[0],constrained);
    await page.setViewportSize({width:390,height:844});
    assert.equal(await page.locator('.column-split:visible').count(),0);
    assert.deepEqual(errors,[]);
    console.log('工位、协作记录、跨日时间、浅色与深色短窗口滚动和手机布局通过');
  } finally {
    await browser.close();
  }
})().catch(error=>{ console.error(error); process.exitCode=1; });
