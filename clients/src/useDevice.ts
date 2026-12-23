import { useEffect, useLayoutEffect } from 'react';
import type { Client, Data } from './client.ts';

// Selection alone is not a read. The same session stays mounted underneath
// the phone's home, inspector and dialogs and while the app is backgrounded.
export function useDevice(client: Client, data: Data, visible: boolean) {
  const sid = visible ? data.selected : undefined;
  useLayoutEffect(() => {
    const apply = () =>
      client.focused(!document.hidden && (client.api.platform.kind === 'ios' || document.hasFocus()));
    const online = () => {
      if (client.snapshot().status === 'offline') void client.connect();
    };
    apply();
    window.addEventListener('focus', apply);
    window.addEventListener('blur', apply);
    window.addEventListener('online', online);
    document.addEventListener('visibilitychange', apply);
    return () => {
      window.removeEventListener('focus', apply);
      window.removeEventListener('blur', apply);
      window.removeEventListener('online', online);
      document.removeEventListener('visibilitychange', apply);
    };
  }, [client]);
  useLayoutEffect(() => {
    client.setViewing(sid);
    return () => client.setViewing();
  }, [client, sid]);
  const reply = sid && data.inbox.find(i => i.sessionId === sid && i.kind === 'message' && !i.readAt);
  // Both the inbox and the rendered page must have reached this reply. They
  // can arrive in either order, especially when reopening a cached chat.
  const through = reply && data.timeline && data.timeline.cursor >= reply.revision &&
    data.timeline.messages.some(m => m.id === reply.messageId && m.status === 'complete')
    ? reply.revision : undefined;
  useEffect(() => {
    if (!sid || through === undefined || data.historyPending || !data.notificationSettings) return;
    const log = document.querySelector<HTMLElement>('main.stage:not([inert]) .bubbles[role="log"]');
    if (!log) return;
    let frame = 0;
    const check = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (
          document.hidden ||
          document.querySelector('dialog[open]') ||
          !log.clientHeight ||
          log.scrollHeight - log.scrollTop - log.clientHeight >= 80
        )
          return;
        void client.readVisible(sid, through);
      });
    };
    check();
    log.addEventListener('scroll', check);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      cancelAnimationFrame(frame);
      log.removeEventListener('scroll', check);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [client, sid, through, data.inbox, data.historyPending, data.notificationSettings]);
}
