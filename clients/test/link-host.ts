import type { TestContext } from 'node:test';
import { connected } from '../../server/test/connected.ts';
import { inviteText, type Frame, type Platform } from '../src/platform.ts';
import { Link, result, type Credential, type Vault } from '../electron/link.ts';

class MemoryVault implements Vault {
  persistent = true;
  value: Credential | null = null;
  contents = '';
  read() {
    return this.value;
  }
  write(value: Credential) {
    this.value = value;
  }
  forget() {
    this.value = null;
    this.contents = '';
  }
  drafts(next?: string) {
    if (next !== undefined) this.contents = next;
    return this.contents;
  }
}
// Exercise the same host and renderer state machines as Electron, including
// the actual local HTTP/WebSocket transport. Only IPC and key storage differ.
export function host(vault = new MemoryVault()) {
  let sink: ((event: Frame) => void) | undefined;
  let current = '';
  const link = new Link(vault, (frame) => sink?.(frame));
  const bridge: Platform = {
    watch: (key, after, session) =>
      result(() => {
        current = key;
        return link.watch(key, after, session);
      }),
    unwatch: () => link.unwatch(),
    subscribe: (fn) => {
      sink = fn;
      return () => {
        sink = undefined;
      };
    },
    readDrafts: () => result(() => link.drafts() as string),
    saveDrafts: (device, contents) => result(() => link.drafts(device, contents) as null),
    pair: (p) => result(() => link.pair(p)),
    restore: () => result(() => link.restore()),
    forget: () => result(() => link.forget()),
    call: (route, p) => result(() => link.call(route, p)),
    notify: async () => true,
    external: async () => ({ ok: false, error: 'invalid_link' }),
  };
  return {
    bridge,
    vault,
    link,
    emit:(frame:Frame)=>sink?.(frame),
    disconnect: () => sink?.({ kind: 'closed', key: current, error: 'connection_lost' }),
  };
}
export async function setup(t: TestContext) {
  const suite = await connected(t);
  t.after(() => suite.server.close());
  const origin = 'http://127.0.0.1:' + suite.server.port;
  const h = host();
  const grant = { origin, name: '设备', invitation: inviteText(await suite.invite(suite.admin, true)) };
  return { ...suite, ...h, origin, grant };
}
