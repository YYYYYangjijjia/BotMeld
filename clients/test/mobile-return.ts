import assert from 'node:assert/strict';
import type {Locator,Page} from 'playwright';

// A cached chat can change size twice before WebKit or Chromium reports
// either resize. Exercise the browser's own scroll clamping, not a mock.
export async function checkReturn(page:Page, contact:Locator) {
  const log=page.locator('main .bubbles');
  const settle=()=>page.waitForFunction(()=>!document.querySelector('[data-chat-motion]'));
  const frame=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await settle();
  const style=await page.addStyleTag({content:'main .bubbles > .column {padding-top:1600px}'});
  await frame();
  for (const read of [false,true,false]) {
    await log.evaluate((el,read)=>{el.scrollTop=read ? 420 : el.scrollHeight;},read);
    await frame();
    await page.locator('.phone-head').getByRole('button',{name:'返回',exact:true}).tap();
    await page.locator('[data-phone-view=home]').waitFor();
    await log.evaluate(el=>{
      const column=el.firstElementChild as HTMLElement;
      column.style.paddingTop='1200px';
      void el.scrollHeight;
      column.style.removeProperty('padding-top');
    });
    await frame();
    await contact.tap();
    await page.locator('[data-phone-view=chat]').waitFor();
    await settle();
    await frame();
    const pos=await log.evaluate(el=>({top:el.scrollTop,gap:el.scrollHeight-el.clientHeight-el.scrollTop}));
    assert.ok(read ? Math.abs(pos.top-420)<2 : Math.abs(pos.gap)<2,JSON.stringify({read,pos}));
  }
  await style.evaluate(el=>el.parentNode!.removeChild(el));
  await frame();
}
