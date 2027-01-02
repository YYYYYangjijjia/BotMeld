import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex } from '@noble/hashes/utils';
import { petCatalog } from '../../server/src/work/companions.ts';
import {
  manifestData,
  requireValid,
  size,
  validateCatalog,
  validateManifest,
  type FileRef,
  type Manifest,
  type Notice,
  type Pack,
} from '../../server/src/visual-format.ts';
import type { Connection } from './platform.ts';

type Transport = {
  files(revision: string): Promise<FileRef[]>;
  read(file: FileRef): Promise<string>;
  ack(revision: string): Promise<string>;
};
const digest = (s: string) => bytesToHex(sha256(new TextEncoder().encode(s)));
const emptyRevision = digest('[]');
function verify(m: Manifest) {
  validateManifest(m);
  requireValid(digest(JSON.stringify(manifestData(m.files))) === m.revision);
}
function checked(text: string, f: FileRef) {
  requireValid(
    typeof text === 'string' && text.length <= 32768 && size(text) === f.bytes && digest(text) === f.hash,
  );
  const pack = JSON.parse(text);
  requireValid(pack.id === f.id && pack.version === f.version);
  return pack;
}
function validated(packs: unknown[]) {
  validateCatalog(packs, petCatalog.kinds, petCatalog.items);
  return packs;
}
type Scope = Pick<Connection, 'instanceId' | 'deviceId'>;

// Only the manifest pointer activates content. Interrupted downloads remain
// reusable, while the previous manifest and its files stay intact.
export class VisualSync {
  private key = '';
  private current?: Manifest;
  private target?: Notice;
  private receipt = '';
  private epoch = 0;
  private cursor = -1;
  private timer?: ReturnType<typeof setTimeout>;
  private delay = 1500;
  private transport: Transport;
  private publish: (packs: Pack[], revision?: string) => void;
  private cache: () => Storage;
  constructor(transport: Transport, publish: (packs: Pack[], revision?: string) => void, cache = () => localStorage) {
    this.transport = transport;
    this.publish = publish;
    this.cache = cache;
  }
  pause() {
    ++this.epoch;
    this.target = undefined;
    clearTimeout(this.timer);
    this.delay = 1500;
  }
  bind(account?: Scope) {
    const key = account ? 'bm:visual:1:' + JSON.stringify([account.instanceId, account.deviceId]) + ':' : '';
    if (this.key === key) return;
    this.pause();
    this.current = undefined;
    this.cursor = -1;
    this.receipt = '';
    this.key = key;
    this.publish([]);
    if (!key) return;
    try {
      const saved = this.cache().getItem(key);
      if (!saved) return;
      const m: Manifest = JSON.parse(saved);
      verify(m);
      const packs = m.files.map((f) => checked(this.cache().getItem(key + f.hash)!, f));
      this.publish(validated(packs),m.revision);
      this.current = m;
    } catch {
      // A corrupt or evicted cache is rebuilt from the authenticated workspace.
    }
  }
  private prune(keep: FileRef[]) {
    const storage = this.cache();
    const keys = new Set(keep.map((f) => this.key + f.hash));
    for (let i = storage.length - 1; i >= 0; i--) {
      const k = storage.key(i);
      if (k && k !== this.key && k.startsWith(this.key) && !keys.has(k)) storage.removeItem(k);
    }
  }
  forget() {
    if (this.key) {
      try {
        this.cache().removeItem(this.key);
        this.prune([]);
      } catch {
        /* persistent storage unavailable */
      }
    }
    this.bind();
  }
  update(m: Notice | undefined, cursor: number) {
    if (!this.key || cursor < this.cursor) return;
    this.cursor = cursor;
    m = m?.workshop?.extended ?? m?.workshop?.catalog ?? m;
    if (m && m.format !== 1) {
      this.pause();
      return;
    }
    if (!m) {
      this.pause();
      if (this.current) {
        this.publish([]);
        this.current = undefined;
      }
      return;
    }
    if (this.target?.revision === m.revision) {
      // The POST may have been committed even though the response never arrived.
      if (m.received && this.current?.revision === m.revision) {
        this.receipt = m.revision;
        clearTimeout(this.timer);
      }
      return;
    }
    this.pause();
    this.target = m;
    void this.install(m, this.epoch);
  }
  private async install(notice: Notice, epoch: number, pending?: Manifest) {
    try {
      if (this.current?.revision !== notice.revision) {
        if (!pending) {
          requireValid(typeof notice.revision === 'string' && /^[0-9a-f]{64}$/.test(notice.revision));
          const files = notice.revision === emptyRevision ? [] : await this.transport.files(notice.revision);
          if (epoch !== this.epoch) return;
          const received = { ...notice, files };
          verify(received);
          pending = received;
        }
        const m = pending;
        const packs: unknown[] = [];
        const cache = this.cache();
        this.prune([...(this.current?.files ?? []), ...m.files]);
        for (const f of m.files) {
          const key = this.key + f.hash;
          const saved = cache.getItem(key);
          if (saved !== null && saved.length <= 32768 && digest(saved) === f.hash) {
            packs.push(checked(saved, f));
            continue;
          }
          const text = await this.transport.read(f);
          if (epoch !== this.epoch) return;
          packs.push(checked(text, f));
          cache.setItem(key, text);
        }
        const ready = validated(packs);
        cache.setItem(this.key, JSON.stringify(m));
        this.current = m;
        this.receipt = '';
        this.publish(ready,m.revision);
        this.prune(m.files);
      }
      if (!notice.received && this.receipt !== notice.revision) {
        const revision = await this.transport.ack(notice.revision);
        if (epoch !== this.epoch) return;
        requireValid(revision === notice.revision);
        this.receipt = revision;
      }
    } catch {
      if (epoch !== this.epoch) return;
      if (this.receipt === notice.revision && this.current?.revision === notice.revision) return;
      this.timer = setTimeout(() => void this.install(notice, epoch, pending), this.delay);
      this.delay = Math.min(this.delay * 2, 60000);
    }
  }
}
