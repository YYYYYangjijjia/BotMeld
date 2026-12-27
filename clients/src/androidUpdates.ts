import type { Reply, UpdateStatus, UpdateCommand } from './platform.ts';
import { tr } from './locale.ts';
import { updateDue } from './iosUpdates.ts';

export function androidUpdates(call: <T>(action:string) => Promise<Reply<T>>) {
  const key = 'botmeld.android.update.';
  const listeners = new Set<(s:UpdateStatus)=>void>();
  let state: UpdateStatus | undefined;
  let initializing: Promise<void> | undefined;
  const patch = (change: Partial<UpdateStatus>) => {
    state = {...state!, ...change, revision:state!.revision+1};
    listeners.forEach(fn => fn(state!));
  };
  async function init() {
    const result = await call<string>('androidVersion');
    if (!result.ok || !result.data) return;
    state = {version:result.data, mode:'installed', repository:'YYYYYangjijjia/BotMeld',
      phase:'idle', channel:'stable', revision:1, autoCheck:localStorage.getItem(key+'auto')!=='0',
      autoDownload:localStorage.getItem(key+'download')==='1'};
  }
  const busy = () => state && ['checking','downloading','installing'].includes(state.phase);
  async function download() {
    patch({phase:'downloading',percent:0,problem:undefined});
    const result = await call('androidDownload');
    patch(result.ok ? {phase:'ready'} : {phase:'available',problem:tr('下载或校验失败，请重试。')});
  }
  async function check() {
    patch({phase:'checking',problem:undefined});
    const result = await call<string>('androidCheck');
    const checked = Date.now();
    localStorage.setItem(key+'last',String(checked));
    localStorage.setItem(key+'failed',result.ok ? '0' : '1');
    if (!result.ok) {
      patch({phase:'error',checked,problem:tr('无法检查更新，请稍后重试。')});
      return;
    }
    localStorage.setItem(key+'pending',result.data ? '1':'0');
    patch({phase:result.data ? 'available':'current',next:result.data || undefined,checked});
    if (result.data && state!.autoDownload) await download();
  }
  function resume() {
    if (!state?.autoCheck || busy() || state.phase==='ready') return;
    if (updateDue(Number(localStorage.getItem(key+'last')),Date.now(),localStorage.getItem(key+'failed')==='1'))
      void check();
  }
  async function update(command:UpdateCommand):Promise<Reply<UpdateStatus>> {
    if (!state || !state.version) {
      await (initializing ??= init().finally(()=>{initializing=undefined;}));
      if (!state) return {ok:false,error:'version_unavailable'};
      // Recheck on each cold launch so a pending download remains discoverable.
      if (state.autoCheck && localStorage.getItem(key+'pending')==='1' && !busy()) void check();
      else resume();
    }
    if (command !== 'status' && !busy()) {
      if (command==='check') await check();
      else if (command==='download' && state.phase==='available') await download();
      else if (command==='install' && state.phase==='ready') {
        patch({phase:'installing',problem:undefined});
        const opened = await call<boolean>('androidInstall');
        if (!opened.ok) patch({phase:'available',problem:tr('下载或校验失败，请重试。')});
        else patch({phase:'ready', problem:opened.data ? undefined : tr('请允许来自 BotMeld 的安装请求，返回后再点安装。')});
      } else if (typeof command==='object') {
        localStorage.setItem(key+'auto',command.autoCheck?'1':'0');
        localStorage.setItem(key+'download',command.autoDownload?'1':'0');
        patch({autoCheck:command.autoCheck,autoDownload:command.autoDownload});
        if (command.autoDownload && state.phase==='available') await download();
        else resume();
      }
    }
    return {ok:true,data:state!};
  }
  return {resume,progress:(percent:number)=>{if(state?.phase==='downloading') patch({percent});},
    bridge:{update,onUpdate(fn:(s:UpdateStatus)=>void) { listeners.add(fn); return ()=>{listeners.delete(fn);}; }}};
}
