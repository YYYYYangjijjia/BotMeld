import { isMobile } from './platform.ts';
import type { NotificationSettings } from '../../server/src/devices.ts';
import { type Api, type Attention } from './api.ts';
import type { SystemPermission } from './platform.ts';
import pkg from '../package.json' with { type: 'json' };

export type { NotificationSettings };
export const capability = 'notification.show';

export async function registerDevice(api: Api, foreground: boolean, permission: SystemPermission) {
  return api.call('operation', {
    kind: 'register',
    foreground,
    client: pkg.version,
    offers: [
      {
        capability,
        version: 1,
        implementation: 'native',
        system: permission === 'unknown' ? 'ask' : permission,
        foreground: isMobile(api.platform.kind),
        confirmation: false,
      },
    ],
  });
}
export function permits(prefs: NotificationSettings, bot?: string) {
  return prefs.enabled && (bot && Object.hasOwn(prefs.bots, bot) ? prefs.bots[bot] : prefs.defaultEnabled);
}

export async function deviceActions(api: Api) {
  const page = await api.call('operations', { capability });
  let after = page.after;
  while (after && after < page.cursor && page.items.length % 100 === 0) {
    const more = await api.call('operations', { capability, after });
    if (more.after <= after) break;
    page.items.push(...more.items);
    after = more.after;
  }
  page.items = page.items.filter((o) => o.capability === capability).reverse();
  return page;
}

// The request is untrusted until the server validates the current version,
// target, permission and source on claim. Never replay an uncertain OS call.
export async function executeNotices(api: Api, device: string, active: () => boolean) {
  for (const o of (await deviceActions(api)).items) {
    if (!active()) return;
    if (o.targetId !== device || o.state !== 'ready') continue;
    const params = { operationId: o.id, version: o.version };
    let request;
    try {
      request = (await api.call('operation', { kind: 'claim', ...params })) as {
        execute: { capability: string; args: { label: string } };
      };
    } catch (e) {
      if (
        e instanceof Error &&
        ['stale_operation', 'operation_closed', 'operation_not_ready', 'already_claimed'].includes(e.message)
      )
        continue;
      throw e;
    }
    if (!active() || request.execute.capability !== capability) return;
    const ok = await api.platform.notify('operation:' + o.id, 'BotMeld', request.execute.args.label);
    if (!active()) return;
    await api.call('operation', {
      kind: 'result',
      ...params,
      outcome: ok ? 'done' : 'unknown',
      ...(ok ? { resourceId: o.id } : {}),
    });
  }
}

export function freshNotices(inbox: Attention[], seen: Set<string>, view?: string, now = Date.now()) {
  const latest = inbox.filter((i) => i.notify && !seen.has(i.notificationId));
  // Do not drip-feed a backlog on each refresh. Read state is independent.
  for (const i of latest) seen.add(i.notificationId);
  return latest.filter((i) => i.sessionId !== view && now - i.at < 120_000).slice(0, 3);
}
