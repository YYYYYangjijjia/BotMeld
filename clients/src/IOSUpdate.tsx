import { useEffect, useRef, useState } from 'react';
import type { Platform } from './platform.ts';
import { iosUpdate, updateDue, catalogUrl, type IOSUpdate } from './iosUpdates.ts';
import { onLocaleChange, locale, tr } from './locale.ts';
import { useSyncExternalStore } from 'react';
import { ArrowUpRight, X } from 'lucide-react';
import { backdrop, sheetPortal, useLocalSheet } from './sheet.ts';

// Independent of pairing and connection retries. No device or server information
// is sent to the public catalog. Avoid interrupting dictation and task approvals.
export function IOSUpdateNotice({ platform }: { platform: Platform }) {
  useSyncExternalStore(onLocaleChange, locale);
  const [release, set] = useState<IOSUpdate>();
  const dialog = useRef<HTMLDialogElement>(null);
  const [visible, show] = useState(false);
  const dismiss = useLocalSheet(dialog, visible);
  const [failed, fail] = useState(false);
  useEffect(() => {
    let active = true, busy = false;
    async function check() {
      if (busy || !platform.iosCatalog) return;
      const now = Date.now();
      const key = 'botmeld.ios.check';
      if (!updateDue(Number(localStorage.getItem(key)), now, localStorage.getItem(key+'.error')==='1')) return;
      busy = true;
      try {
        const result = await platform.iosCatalog();
        if (!active || !result.ok) throw Error('unavailable');
        const value = iosUpdate(result.data);
        if (value?.next && value.next !== localStorage.getItem(key+'.dismissed')) set(value);
        localStorage.setItem(key+'.error','0');
      } catch {
        // Offline checks must not raise a connection error in the user's chat.
        localStorage.setItem(key+'.error','1');
      } finally {
        localStorage.setItem(key, String(now));
        busy = false;
      }
    }
    void check();
    const off = platform.subscribe(f => { if (f.kind === 'lifecycle' && f.active) void check(); });
    return () => { active = false; off(); };
  }, [platform]);
  if (!release) return null;
  return <>
    <button className="ios-update" onClick={() => show(true)}>
      {tr('有新版本 {0}', release.next)} <ArrowUpRight size={14} />
    </button>
    {visible && sheetPortal(<dialog ref={dialog} className="sheet" data-tier="md" onClose={() => show(false)} aria-label={tr('版本说明')}
      onClick={e => { if (backdrop(e)) dismiss(); }}>
      <header><strong>BotMeld {release.installed} → {release.next}</strong>
        <span className="fill" /><button className="icon" aria-label={tr('收起菜单')} onClick={dismiss}><X size={18}/></button>
      </header>
      <div className="sheet-body scroll form">
        <b>{tr('版本说明')}</b>
        <div style={{whiteSpace:'pre-wrap'}}>{release.notes}</div>
        <small>{tr('在 siboot 或 SideInstaller 刷新应用源，用原签名账号覆盖安装。')}</small>
        {failed && <small role="alert">{tr('操作未完成，请稍后重试。')}</small>}
        <button className="primary" onClick={async () => fail(!(await platform.external(release.page)).ok)}>{tr('前往更新')}</button>
        <button className="secondary" onClick={async () => fail(!(await platform.copyText?.(catalogUrl))?.ok)}>{tr('复制应用源地址')}</button>
        <button className="link" onClick={() => {
          localStorage.setItem('botmeld.ios.check.dismissed', release.next);
          dismiss();
          show(false);
          set(undefined);
        }}>{tr('跳过此版本')}</button>
      </div>
    </dialog>)}
  </>;
}
