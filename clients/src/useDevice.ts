import { isMobile } from './platform.ts';
import { useEffect, useLayoutEffect } from 'react';
import type { Client, Data } from './client.ts';

// Selection alone is not a read. The same session stays mounted underneath
// the phone's home, inspector and dialogs and while the app is backgrounded.
export function useDevice(client: Client, data: Data, visible: boolean) {
  const sid = visible ? data.selected : undefined;
  useLayoutEffect(() => {
    const apply = () =>
      client.focused(!document.hidden && (isMobile(client.api.platform.kind) || document.hasFocus()));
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
  const alerts = data.timeline?.reminders;
  const watching = alerts?.length && data.inbox.some(i => i.sessionId === sid && !i.closed && !i.readAt && i.reminderId);
  useEffect(() => {
    if (!sid || data.historyPending || (!watching && (through === undefined || !data.notificationSettings))) return;
    const log = document.querySelector<HTMLElement>('main.stage:not([inert]) .bubbles[role="log"]');
    if (!log) return;
    let frame = 0;
    const check = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (
          document.hidden ||
          document.querySelector('dialog[open]') ||
          !log.clientHeight || log.closest('[inert]')
        )
          return;
        if (watching) {
          const bounds = log.getBoundingClientRect();
          // The theme can mask the edges under the floating conversation header.
          const style = getComputedStyle(log);
          const pill = log.parentElement?.querySelector('.unread-timers');
          const top = Math.max(bounds.top + (parseFloat(style.scrollPaddingTop) || 0),
            pill?.getBoundingClientRect().bottom ?? 0);
          const bottom = bounds.bottom - (parseFloat(style.scrollPaddingBottom) || 0);
          const visible = new Set<string>();
          for (const card of log.querySelectorAll<HTMLElement>('[data-timer]')) {
            const group = card.closest('.timer-history');
            if (group && (group.hasAttribute('inert') || group.getAnimations().some(a => a.playState === 'running'))) continue;
            const r = card.getBoundingClientRect();
            const height = Math.min(bottom, r.bottom) - Math.max(top, r.top);
            if (height >= Math.min(68, r.height - 1) && r.width && r.right > 0 && r.left < innerWidth)
              visible.add(card.dataset.timer!);
          }
          if (visible.size) void client.readAlerts(sid, visible);
        }
        if (through !== undefined && log.scrollHeight - log.scrollTop - log.clientHeight < 80)
          void client.readVisible(sid, through);
      });
    };
    check();
    // Unfolding older reminders can expose a card without any scroll event.
    const observer = watching ? new ResizeObserver(check) : undefined;
    if (observer && log.firstElementChild) {
      observer.observe(log);
      observer.observe(log.firstElementChild);
    }
    document.addEventListener('close', check, true);
    log.addEventListener('scroll', check);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      document.removeEventListener('close', check, true);
      log.removeEventListener('scroll', check);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [client, sid, through, alerts, watching, data.suspended, data.status, data.inbox, data.historyPending, data.notificationSettings]);
}
