import { codeOf, digest, Fault, inputText, record, safeId, type Dict } from '../common.ts';
import type { Peer } from '../devices.ts';
import type { Runtime } from '../runtime.ts';
import { fields, identifiers, label } from '../work/model.ts';
import { repacked, type NativeEngine, type NativeHistory, type NativeProvider, type NativeThread } from './provider.ts';
import type { NativePage, NativeRow } from './contracts.ts';
import { Access, changed, denied, missing, sourceOf, unavailable } from './access.ts';
import { bindingKey, NativeJournal, sameBinding, version, type Link } from './journal.ts';
import { NativeRuns } from './runs.ts';
import { ManagedHandover } from './managed.ts';
import { TaskReads } from './task-reads.ts';
import { nativeId } from './personal.ts';

const busy = () => new Fault('native_busy', 409);
const unsupported = () => new Fault('native_unsupported', 409);
const flag = (v: unknown) => {
  if (typeof v !== 'boolean') throw new Fault('invalid_permission', 400);
  return v;
};
const empty = (projectId: string, thread: NativeThread): Link => ({
  key: bindingKey(projectId, thread),
  projectId,
  thread,
  epoch: 0,
  writable: false,
  allowedBots: [],
  following: false,
  followers: [],
});
const controls = ['interrupt', 'pause', 'resume', 'approval'];
const limited = (link: Link) => !!(link.origin || link.thread.readLocation);
function restrict(thread: NativeThread): NativeThread {
  return {
    ...thread,
    externalTurn: undefined,
    features: {
      read: thread.features.read,
      observe: thread.features.observe,
      send: false,
      takeover: false,
      pause: false,
      interrupt: false,
      convert: false,
    },
  };
}

export class NativeSessions {
  readonly journal: NativeJournal;
  readonly taskReads: TaskReads;
  readonly access: Access;
  readonly runs: NativeRuns;
  private readonly managed: ManagedHandover;
  private readonly app: Runtime;
  private readonly clock: () => number;
  private readonly wake: () => void;
  private readonly providers = new Map<NativeEngine, NativeProvider>();
  private readonly candidates = new Map<string, Link>();
  private readonly previews = new Map<string, { link: Link; expires: number }>();
  private readonly scans = new Map<
    string,
    Promise<{ threads: NativeThread[]; issues: NonNullable<NativePage['issues']> }>
  >();
  private readonly pending = new Set<Promise<unknown>>();
  private due = 0;
  private watching?: Promise<void>;
  private closing = false;
  get busy(){return this.runs.count + this.pending.size;}
  constructor(app: Runtime, providers: NativeProvider[], clock: () => number, wake: () => void) {
    this.app = app;
    this.clock = clock;
    this.wake = wake;
    for (const p of providers) this.providers.set(p.engine, p);
    this.access = new Access(app);
    this.journal = new NativeJournal(app.store);
    this.runs = new NativeRuns(app.store, this.journal, clock, (key, status) => this.changed(key, status));
    this.managed = new ManagedHandover(app, this.journal, this.providers.get('codex'));
    this.taskReads = app.work.nativeReads = new TaskReads(this, wake);
    app.work.board.nativeQuestion = (n) => this.taskReads.prompt(n);
    app.work.board.nativeValid = (n) => {
      if (n.native?.status === 'request') return !!this.taskReads.prompt(n);
      if (!n.native) return false;
      const link = this.journal.get(n.native.key);
      return (
        !!link &&
        link.projectId === n.projectId &&
        link.followers.includes(n.memberId) &&
        link.watches?.[n.memberId] === n.native.generation &&
        this.access.authorized(link, n.memberId)
      );
    };
    const releaseControl = (id: string) => {
      this.runs.revokeDevice(id);
      for (const link of this.journal.list())
        if (link.controller === id) {
          delete link.controller;
          this.app.store.transaction(() => {
            link.epoch++;
            this.journal.put(link);
            this.journal.touch(link.key);
          });
        }
    };
    app.devices.onRevoke(releaseControl);
    app.devices.onPermission((device) => {
      if (!device.manage) releaseControl(device.id);
    });
  }
  away(sid: string) {
    return this.managed.away(sid);
  }
  private provider(link: Link) {
    const p = this.providers.get(link.thread.engine);
    if (!p) throw unavailable();
    return p;
  }
  private linked(projectId: string, key: string) {
    const link = this.journal.get(key);
    if (!link || link.projectId !== projectId) throw missing();
    return link;
  }
  private current(l: Link) {
    const saved = this.linked(l.projectId, l.key);
    if (version(saved) !== version(l)) throw changed();
    return saved;
  }
  private row(link: Link, peer: Peer, linked = true): NativeRow {
    const revision = version(link);
    let readOnlySource: string | undefined;
    if (limited(link) && !link.invalid) {
      try {
        readOnlySource = this.access.location(link);
      } catch {
        link = { ...link, invalid: 'native_changed' };
      }
    }
    const { thread, key } = link;
    const run = linked ? this.runs.latest(key) : undefined;
    const active = this.runs.busy(key);
    const reason = link.invalid ?? (active ? undefined : thread.reason);
    const allowedBots = this.access.readers(link);
    let writable = true;
    try {
      this.access.write(link.projectId);
    } catch {
      writable = false;
    }
    return {
      key,
      engine: thread.engine,
      title: thread.title,
      model: thread.model,
      updatedAt: thread.updatedAt,
      state: active ? 'busy' : link.invalid ? 'unknown' : thread.state,
      version: revision,
      reason,
      linked,
      readOnlySource,
      controller: !link.controller ? 'none' : link.controller === peer.id ? 'mine' : 'other',
      writable: link.writable && writable && !link.invalid,
      projectRead: linked && this.access.projectRead(link),
      canBindReadOnly: !link.writable && !link.invalid && !link.controller && !active && thread.features.read,
      allowedBots,
      following: link.following,
      followers: link.followers.filter((id) => allowedBots.includes(id)),
      features: {
        ...thread.features,
        read: thread.features.read && !link.invalid,
        send: thread.features.send && writable && !link.invalid,
        convert: thread.features.convert && thread.engine === 'codex' && writable && !link.invalid,
        takeover: thread.features.takeover && writable && !link.invalid,
      },
      run: run?.id === link.reviewed ? undefined : run,
    };
  }
  private bound(thread: Pick<NativeThread, 'engine' | 'id'>) {
    return (
      !!this.app.store.db
        .prepare('SELECT 1 FROM managed_threads WHERE engine=? AND native=?')
        .get(thread.engine, thread.id) ||
      !!this.app.store.db
        .prepare(`SELECT 1 FROM sessions WHERE json_extract(state,?)=?`)
        .get(
          thread.engine === 'codex' ? '$.binding.nativeId' : '$.chatBindings.' + thread.engine + '.nativeId',
          thread.id,
        )
    );
  }
  private async scan(cwd: string) {
    const running = this.scans.get(cwd);
    if (running) return running;
    if (this.scans.size >= 2) throw busy();
    const threads: NativeThread[] = [],
      issues: NonNullable<NativePage['issues']> = [];
    const job = Promise.all(
      [...this.providers.values()].map(async (p) => {
        try {
          const results = await p.scan(cwd);
          for (const t of results)
            if (t.cwd === cwd && t.engine === p.engine && t.id && t.features.read) threads.push(t);
        } catch (e) {
          const code = codeOf(e);
          issues.push({ engine: p.engine, reason: code.startsWith('native_') ? code : 'native_unavailable' });
        }
      }),
    )
      .then(() => ({ threads, issues }))
      .finally(() => this.scans.delete(cwd));
    this.scans.set(cwd, job);
    return job;
  }
  // Only an explicit paste by a management device can create a cross-project
  // preview. No paths, credentials or host names are accepted from the client.
  private async locate(peer: Peer, projectId: string, cwd: string, input: Dict): Promise<NativePage> {
    fields(input, ['kind', 'projectId', 'engine', 'id']);
    const provider = this.providers.get(input.engine as NativeEngine);
    if (!provider?.locate || typeof input.id !== 'string' || !nativeId.test(input.id)) throw missing();
    const id = input.id.toLowerCase();
    const key = bindingKey(projectId, { engine: provider.engine, id });
    if (this.journal.get(key) || this.bound({ engine: provider.engine, id })) throw missing();
    const thread = await provider.locate(cwd, id, (path) => {
      if (path !== cwd) this.access.source(path);
    });
    this.access.device(peer);
    if (
      this.closing ||
      this.access.directory(projectId) !== cwd ||
      this.journal.get(key) ||
      this.bound(thread) ||
      thread.engine !== provider.engine ||
      thread.id !== id ||
      !thread.features.read ||
      thread.readLocation
    )
      throw missing();
    const link = empty(projectId, restrict(thread));
    if (thread.cwd !== cwd) {
      const source = this.access.source(thread.cwd);
      link.origin = { target: cwd, pin: source.pin, name: source.name };
    }
    this.previews.set(digest([peer.id, key, version(link)]), { link, expires: this.clock() + 300000 });
    while (this.previews.size > 100) this.previews.delete(this.previews.keys().next().value!);
    return { items: [this.row(link, peer, false)] };
  }
  private async list(peer: Peer, projectId: string): Promise<NativePage> {
    const cwd = this.access.directory(projectId);
    const prior = new Map(this.journal.list(projectId).map((l) => [l.key, version(l)]));
    const { threads, issues } = await this.scan(cwd);
    this.access.device(peer);
    if (this.closing || this.access.directory(projectId) !== cwd) throw changed();
    const seen = new Map<string, NativeRow>();
    for (const [key, l] of this.candidates) if (l.projectId === projectId) this.candidates.delete(key);
    for (const thread of threads) {
      if (this.bound(thread)) continue;
      const candidate = empty(projectId, thread);
      const { key } = candidate;
      const saved = this.journal.get(key);
      if (!saved) {
        this.candidates.set(key, candidate);
        seen.set(key, this.row(candidate, peer, false));
      } else if (!saved.origin && prior.get(key) === version(saved) && !this.runs.busy(key)) {
        this.observe(saved, thread);
      }
    }
    while (this.candidates.size > 1000) this.candidates.delete(this.candidates.keys().next().value!);
    for (const l of this.journal.list(projectId)) {
      if (!this.access.matches(l, cwd) || this.bound(l.thread)) continue;
      seen.set(l.key, this.row(l, peer));
    }
    const items = [...seen.values()].sort(
      (a, b) => Number(b.linked) - Number(a.linked) || b.updatedAt - a.updatedAt,
    );
    return { items: [...items, ...this.managed.rows(projectId)], issues };
  }
  private sameRead(l: Link, t: NativeThread) {
    if (sameBinding(l.thread, t)) return true;
    // A storage transition never renews a write grant, a pending operation,
    // a stale link or an unconfirmed candidate.
    return !!l.generation && !l.invalid && !l.writable && !l.controller &&
      !this.runs.latest(l.key) && repacked(l.thread, t);
  }
  private observe(l: Link, t: NativeThread) {
    if (this.runs.busy(l.key)) return;
    const old = l.thread;
    // Never reinterpret a changed grant or outstanding execution as a harmless
    // refresh. Only a personal, same-directory read link can be refreshed here.
    const passive = !limited(l) && !l.writable && !l.controller && !l.allowedBots.length &&
      !l.following && !l.followers.length && !this.runs.latest(l.key);
    if (passive && (!l.invalid || l.invalid === 'native_changed') && t.features.read &&
        !t.readLocation && old.engine === t.engine && old.id === t.id && old.cwd === t.cwd &&
        old.account === t.account && old.profile !== t.profile &&
        ((t.engine === 'claude' && old.fileIdentity && old.fileIdentity === t.fileIdentity &&
          old.profile === t.beforeGit) ||
         (t.engine === 'codex' && old.readIdentity && old.readIdentity === t.readIdentity &&
          (!old.fileIdentity || old.fileIdentity === t.fileIdentity)))) {
      this.app.store.transaction(() => {
        l.thread = t;
        delete l.invalid;
        this.journal.put(l);
        this.journal.touch(l.key);
        this.changed(l.key, 'closed');
      });
      return;
    }
    if (l.invalid) return;
    const updated = l.thread.version !== t.version;
    if (limited(l)) {
      try {
        this.access.location(l);
      } catch {
        l.invalid = 'native_changed';
      }
      t = restrict({ ...t, readLocation: l.thread.readLocation });
    }
    if (l.invalid || !this.sameRead(l, t)) l.invalid = 'native_changed';
    else if (!updated && digest(t) === digest(l.thread)) return;
    else l.thread = t;
    this.app.store.transaction(() => {
      this.journal.put(l);
      if (l.invalid) this.changed(l.key, 'native_changed');
      else if (updated && (l.following || l.followers.length)) this.changed(l.key, 'updated');
    });
  }
  private async history(l: Link, before?: string, inspectOnly = false): Promise<NativeHistory> {
    try {
      this.access.location(l);
      const provider = this.provider(l);
      const h =
        inspectOnly && provider.inspectReadOnly
          ? {
              thread: await provider.inspectReadOnly(l.thread, (cwd) => this.access.pin(l.projectId, cwd)),
              messages: [],
            }
          : await provider.read(l.thread, before);
      if (!this.sameRead(l, h.thread)) throw changed();
      if (
        h.thread.readLocation?.pin !== l.thread.readLocation?.pin &&
        !(
          inspectOnly &&
          !l.epoch &&
          !l.origin &&
          !l.thread.readLocation &&
          h.thread.engine === 'codex' &&
          h.thread.readLocation
        )
      )
        throw changed();
      this.access.location({ ...l, thread: h.thread });
      if (l.origin || h.thread.readLocation) h.thread = restrict(h.thread);
      return h;
    } catch (e) {
      // A missing page cursor is not evidence of an account or thread change.
      const code = codeOf(e);
      if (
        !before &&
        l.generation &&
        !this.closing &&
        !this.runs.busy(l.key) &&
        ['native_changed', 'native_not_found'].includes(code)
      ) {
        const current = this.journal.get(l.key);
        if (current && version(current) === version(l) && !current.invalid) {
          this.app.store.transaction(() => {
            current.invalid = code;
            this.journal.put(current);
            this.journal.touch(l.key);
            this.changed(l.key, code);
          });
        }
      }
      throw e;
    }
  }
  private async read(l: Link, before?: string, check?: () => void): Promise<NativeHistory> {
    if (l.invalid || this.bound(l.thread) || !this.access.matches(l, this.access.directory(l.projectId)))
      throw changed();
    if (!l.thread.features.read) throw unsupported();
    const active = this.runs.latest(l.key)?.id;
    const h = await this.history(l, before);
    check?.();
    if (
      this.closing ||
      !this.access.matches(l, this.access.directory(l.projectId)) ||
      !this.sameRead(l, h.thread)
    )
      throw changed();
    const current = this.current(l);
    if (active === this.runs.latest(l.key)?.id) this.observe(current, h.thread);
    return h;
  }
  private send(peer: Peer, link: Link, input: Dict, commandId: string) {
    const { thread, key, projectId } = link;
    const text = inputText(input.text);
    const botId = input.botId === undefined ? undefined : safeId(input.botId);
    const source = sourceOf(input);
    const ids = identifiers(input.attachments, this.app.uploads.limits.countLimit);
    const verify = (current: Link) => {
      this.access.device(peer);
      if (
        this.access.directory(projectId) !== thread.cwd ||
        this.bound(thread) ||
        !sameBinding(thread, current.thread)
      )
        throw changed();
      this.access.write(projectId, botId);
      if (
        !current.writable ||
        current.invalid ||
        current.controller !== link.controller ||
        (current.controller && current.controller !== peer.id)
      )
        throw denied();
      return this.access.relay(current, botId, source, ids);
    };
    if (thread.state !== 'idle') throw busy();
    if (!thread.features.send) throw unsupported();
    const images = verify(link);
    this.runs.start({
      peer,
      link,
      commandId,
      botId,
      provider: this.provider(link),
      text,
      images,
      source,
      validate: () => {
        const current = this.linked(projectId, key);
        if (current.authority !== link.authority || digest(verify(current)) !== digest(images))
          throw changed();
      },
    });
  }
  private edit(peer: Peer, link: Link, data: Dict, commandId: string, hash: string): NativePage {
    const { key, projectId, thread } = link;
    const control = controls.includes(String(data.kind));
    const active = this.runs.busy(key);
    const last = this.runs.latest(key);
    const uncertain = last?.phase === 'uncertain' && link.reviewed !== last.id;
    const owner = !link.controller || link.controller === peer.id;
    const requireIdle = () => {
      if (active) throw busy();
      if (uncertain) throw new Fault('native_review_required', 409);
    };
    const fixed = ['projectId', 'commandId', 'kind', 'key', 'version'];
    const check = (...keys: string[]) => fields(data, [...fixed, ...keys]);
    if (control) {
      check('runId', 'turnId', 'control', ...(data.kind === 'approval' ? ['id', 'approve'] : []));
      if (!owner) throw denied();
      this.runs.control(key, data);
    } else {
      if (link.invalid && !['release', 'unlink', 'grant', 'review', 'follow'].includes(String(data.kind)))
        throw changed();
      link.epoch++;
      link.revision = hash;
      switch (data.kind) {
        case 'bindReadOnly': {
          check('botId', 'confirm', 'proposalId');
          requireIdle();
          if (data.confirm !== true || link.controller || link.writable || !thread.features.read)
            throw denied();
          const id = safeId(data.botId);
          this.access.location(link, id);
          const alreadyShared = this.access.projectRead(link);
          const grant = this.access.epoch(projectId, id);
          if (link.epoch === 1) {
            if (this.journal.get(key)) throw changed();
            link.authority = hash;
            link.generation = hash;
          }
          if (!alreadyShared) {
            if (!link.allowedBots.includes(id)) {
              if (link.allowedBots.length >= 48) throw denied();
              link.allowedBots.push(id);
            }
            link.grants ??= {};
            link.grants[id] = grant;
          }
          if (data.proposalId !== undefined)
            this.app.work.proposals.bind(projectId, safeId(data.proposalId), id);
          break;
        }
        case 'link':
          check('confirm');
          if (link.origin && data.confirm !== true) throw denied();
          if (link.epoch !== 1 || this.journal.get(key)) throw changed();
          link.authority = hash;
          link.generation = hash;
          break;
        case 'unlink':
          check('abandon');
          if (!link.invalid || data.abandon !== true) requireIdle();
          else if (active) throw busy();
          if (link.controller) throw busy();
          this.changed(key, 'closed');
          this.journal.drop(key);
          this.candidates.delete(key);
          this.journal.commit(commandId, hash, key);
          return { items: [] };
        case 'grant': {
          check('writable', 'allowedBots', 'projectRead');
          const writable = flag(data.writable);
          const ids = identifiers(data.allowedBots, 48);
          const share = data.projectRead === true;
          if (
            data.projectRead !== undefined &&
            (!share || writable || ids.length || link.controller || link.invalid || !link.generation || active)
          ) throw denied();
          if (share) this.access.location(link);
          if (limited(link) && writable) throw denied();
          for (const id of ids) this.access.location(link, id, writable);
          if (writable) {
            this.access.write(projectId);
            if (
              (!thread.features.send &&
                !link.writable &&
                !(thread.features.takeover && thread.externalTurn)) ||
              link.invalid
            )
              throw unsupported();
          }
          if (!owner && (writable || ids.some((id) => !this.access.authorized(link, id)))) throw denied();
          const grants = Object.fromEntries(ids.map((id) => [id, this.access.epoch(projectId, id)]));
          for (const id of new Set([...link.allowedBots, ...link.followers]))
            if (!share && (!ids.includes(id) || (link.grants && grants[id] !== link.grants[id]))) {
              this.runs.revoke(key, id);
              link.followers = link.followers.filter((x) => x !== id);
              if (link.watches) delete link.watches[id];
            }
          if (link.writable && !writable) {
            this.runs.revoke(key);
            link.authority = hash;
            delete link.controller;
          }
          link.writable = writable;
          link.allowedBots = ids;
          link.grants = share ? undefined : grants;
          link.readerRevision = hash;
          break;
        }
        case 'follow': {
          check('enabled', 'botId');
          const enabled = flag(data.enabled);
          if (enabled && (link.invalid || !thread.features.observe)) throw unsupported();
          if (data.botId === undefined) {
            link.following = enabled;
            if (!enabled && !last?.approval) this.changed(key, 'closed');
          } else {
            const id = safeId(data.botId);
            if (!this.access.authorized(link, id)) throw denied();
            link.followers = link.followers.filter((x) => x !== id);
            link.watches ??= {};
            if (enabled) {
              link.followers.push(id);
              link.watches[id] = hash;
            } else delete link.watches[id];
          }
          break;
        }
        case 'send':
          check('botId', 'source', 'text', 'attachments');
          requireIdle();
          this.send(peer, link, data, commandId);
          break;
        case 'claim':
          check();
          requireIdle();
          this.access.write(projectId);
          if (!link.writable || link.controller) throw denied();
          link.controller = peer.id;
          if (thread.state === 'busy' && thread.features.takeover && thread.externalTurn) {
            this.runs.start({
              peer,
              link,
              provider: this.provider(link),
              commandId,
              external: true,
              text: '',
              images: [],
              validate: () => {
                const current = this.linked(projectId, key);
                this.access.device(peer);
                this.access.write(projectId);
                if (
                  this.access.directory(projectId) !== thread.cwd ||
                  current.controller !== peer.id ||
                  !current.writable ||
                  current.authority !== link.authority ||
                  current.thread.externalTurn !== thread.externalTurn ||
                  current.invalid ||
                  !sameBinding(current.thread, thread)
                )
                  throw changed();
              },
            });
          } else if (thread.state !== 'idle' || !thread.features.send) throw busy();
          break;
        case 'release':
          check();
          if (!owner || !link.controller) throw denied();
          if (active) {
            if (!last?.external || last.phase === 'interrupting') throw busy();
            this.runs.revoke(key);
          }
          delete link.controller;
          break;
        case 'review':
          check();
          if (!uncertain || !owner || active) throw changed();
          link.reviewed = last.id;
          this.changed(key, 'closed');
          break;
        case 'convert': {
          check('name', 'confirm');
          requireIdle();
          if (data.confirm !== true || !owner) throw denied();
          this.access.write(projectId);
          if (
            !thread.features.convert ||
            thread.engine !== 'codex' ||
            thread.state !== 'idle' ||
            !thread.model
          )
            throw unsupported();
          const convertedSession = this.app.adoptNative(projectId, commandId, label(data.name), {
            nativeId: thread.id,
            toolNames: [],
            accountKey: thread.account,
            model: thread.model,
          });
          this.changed(key, 'closed');
          this.journal.drop(key);
          this.candidates.delete(key);
          this.journal.commit(commandId, hash, key, convertedSession);
          return { items: [], convertedSession };
        }
        default:
          throw unsupported();
      }
      this.journal.put(link);
    }
    this.journal.commit(commandId, hash, key);
    return { items: [this.row(link, peer)] };
  }
  private track<T>(promise: Promise<T>) {
    this.pending.add(promise);
    const done = () => this.pending.delete(promise);
    promise.then(done, done);
    return promise;
  }
  command(peer: Peer, input: unknown, actor?: string) {
    return this.track(this.dispatch(peer, input, actor));
  }
  private async dispatch(peer: Peer, input: unknown, actor?: string): Promise<NativePage> {
    if (this.closing) throw unavailable();
    this.access.device(peer);
    if (!record(input) || typeof input.kind !== 'string') throw unsupported();
    const projectId = safeId(input.projectId);
    const cwd = this.access.directory(projectId);
    if (actor && (input.botId !== actor || !['send', 'follow'].includes(input.kind))) throw denied();
    if (input.kind === 'list') {
      fields(input, ['kind', 'projectId']);
      return this.list(peer, projectId);
    }
    if (input.kind === 'locate') return this.locate(peer, projectId, cwd, input);
    const key = safeId(input.key);
    if (input.kind === 'read' || input.kind === 'status') {
      fields(input, ['projectId', 'key', 'kind', 'before']);
      const l = this.journal.get(key);
      if (!l) {
        const managed = this.managed.rows(projectId).find((m) => m.key === key);
        if (managed && input.kind === 'status') return { items: [managed] };
        throw missing();
      }
      if (l.projectId !== projectId || !this.access.matches(l, cwd)) throw missing();
      if (input.kind === 'status') return { items: [this.row(l, peer)] };
      const { messages, more } = await this.read(
        l,
        input.before === undefined ? undefined : safeId(input.before),
        () => this.access.device(peer),
      );
      return {
        items: [this.row(this.linked(projectId, key), peer)],
        messages,
        more,
        receipts: this.journal.receipts(key),
      };
    }
    const commandId = safeId(input.commandId);
    const hash = digest([peer.id, actor, input]);
    const replay = (): NativePage | undefined => {
      const done = this.journal.replay(commandId, hash);
      if (!done) return;
      const l = this.journal.get(key);
      if (
        l &&
        l.projectId === projectId &&
        this.access.matches(l, cwd) &&
        (!actor || this.access.authorized(l, actor))
      )
        return { items: [this.row(l, peer)] };
      return { items: actor ? [] : this.managed.rows(projectId).filter((r) => r.key === key), ...done };
    };
    const done = replay();
    if (done) return done;
    const linking = input.kind === 'link' || (input.kind === 'bindReadOnly' && !this.journal.get(key));
    const token = digest([peer.id, key, input.version]);
    const preview = linking && this.previews.get(token);
    const link = linking
      ? structuredClone(preview && preview.expires > this.clock() ? preview.link : this.candidates.get(key))
      : this.journal.get(key);
    if (!link) {
      if (input.kind !== 'release' && input.kind !== 'claim') throw missing();
      fields(input, ['projectId', 'kind', 'commandId', 'key', 'version']);
      const row = this.managed.rows(projectId).find((r) => r.key === key);
      if (!row) throw missing();
      if (row.version !== input.version) throw changed();
      const updated = await this.managed.transfer(
        projectId,
        row,
        input.kind === 'release',
        () => {
          this.access.device(peer);
          if (this.closing) throw unavailable();
          if (input.kind === 'release') this.access.write(projectId);
          return this.access.directory(projectId);
        },
        () => this.journal.commit(commandId, hash, key),
      );
      this.wake();
      return { items: [updated] };
    }
    if (link.projectId !== projectId || !this.access.matches(link, cwd) || this.bound(link.thread))
      throw missing();
    if (actor && !this.access.authorized(link, actor)) throw denied();
    if (version(link) !== input.version) throw changed();
    if (limited(link) && !['link', 'bindReadOnly', 'follow', 'unlink', 'grant'].includes(input.kind))
      throw denied();
    if (limited(link) && input.kind === 'follow' && input.enabled) this.access.location(link);
    if (['link', 'bindReadOnly', 'convert', 'review', 'claim'].includes(input.kind)) {
      if (input.kind === 'convert' && input.confirm !== true) throw denied();
      if (this.runs.busy(key)) throw busy();
      const readOnly = input.kind === 'link' || input.kind === 'bindReadOnly';
      const { thread } = await this.history(link, undefined, readOnly);
      if (readOnly && !thread.features.read) throw unsupported();
      this.access.device(peer);
      if (
        this.closing ||
        this.access.directory(projectId) !== cwd ||
        this.bound(link.thread) ||
        !sameBinding(link.thread, thread)
      )
        throw changed();
      const duplicate = replay();
      if (duplicate) return duplicate;
      if (!linking) this.current(link);
      const external = input.kind === 'claim' && !!thread.externalTurn && thread.features.takeover;
      if (
        input.kind !== 'review' &&
        !readOnly &&
        (thread.externalTurn !== link.thread.externalTurn || thread.version !== link.thread.version)
      )
        throw changed();
      if (!linking && input.kind !== 'bindReadOnly' && !external && thread.state !== 'idle') throw busy();
      link.thread = thread;
    }
    const result = this.app.store.transaction(() => this.edit(peer, link, input, commandId, hash));
    if (preview) this.previews.delete(token);
    if (linking) this.candidates.delete(key);
    return result;
  }
  forBot(projectId: string, id: string) {
    this.access.bot(projectId, id);
    const cwd = this.access.directory(projectId);
    return this.journal
      .list(projectId)
      .filter((l) => this.access.matches(l, cwd) && this.access.authorized(l, id) && !this.bound(l.thread))
      .map((l) => {
        const run = this.runs.latest(l.key);
        return {
          key: l.key,
          title: l.thread.title,
          version: version(l),
          engine: l.thread.engine,
          following: l.followers.includes(id),
          canRelay: l.writable && l.thread.features.send && !l.controller && !this.runs.busy(l.key),
          state: this.runs.busy(l.key) ? 'busy' : l.thread.state,
          last: run?.phase,
        };
      });
  }
  readForBot(projectId: string, key: string, id: string, before?: string) {
    const verify = () => {
      if (!this.access.authorized(this.linked(projectId, key), id)) throw denied();
    };
    verify();
    return this.track(this.read(this.linked(projectId, key), before, verify));
  }
  private changed(key: string, status: string) {
    const link = this.journal.get(key);
    if (!link) return;
    const { projectId } = link;
    const run = this.runs.latest(key);
    // A stale link without subscriptions, delegation or an execution is a
    // library status, not an unresolved result. Keep the reason on the link.
    if ((status === 'native_changed' || status === 'native_not_found') && !run &&
        !link.writable && !link.controller && !link.following && !link.followers.length &&
        !link.allowedBots.length) return;
    const required = [
      'approval',
      'uncertain',
      'native_changed',
      'native_not_found',
      'failed',
      'rejected',
    ].includes(status);
    if (status === 'closed' || required || link.following) {
      const ledger = this.app.work.ledger;
      const target = ledger.bot(ledger.project(projectId).coordinatorId);
      this.app.store.append(target.sessionId, { type: 'inbox.native', key, projectId, reason: status });
    }
    if (status === 'closed' || status === 'approval' || status === 'released' || link.invalid) return;
    for (const botId of link.followers) {
      if (!this.access.authorized(link, botId)) continue;
      const generation = link.watches?.[botId];
      if (!generation) continue;
      const bot = this.access.bot(projectId, botId);
      const notice = digest([
        'native',
        key,
        generation,
        status === 'updated' ? link.thread.version : run?.id,
      ]);
      this.app.work.board.notices.deliver(bot, notice, {
        source: 'native',
        projectId,
        native: { key, generation, status },
      });
    }
    if (link.followers.length) this.wake();
  }
  sweep() {
    this.runs.revalidate();
    if (this.closing || this.watching || this.due > this.clock()) return;
    this.due = this.clock() + 30000;
    this.watching = this.watch().finally(() => {
      this.watching = undefined;
    });
  }
  private async watch() {
    const links = this.journal.list().filter((l) => !l.invalid && (l.following || l.followers.length));
    const watched = new Map<string, Link[]>();
    for (const l of links) {
      if (this.runs.busy(l.key)) continue;
      // An exact link need not appear on the first page of a directory
      // scan. Check its own metadata without opening any other history.
      if (limited(l) && this.providers.get(l.thread.engine)?.inspectReadOnly) {
        if (this.closing) return;
        try {
          if (!this.access.matches(l, this.access.directory(l.projectId))) continue;
          const { thread } = await this.history(l, undefined, true);
          if (!this.closing && !this.bound(thread)) this.observe(this.current(l), thread);
        } catch {
          this.due = Math.max(this.due, this.clock() + 60000);
        }
        continue;
      }
      const k = digest([l.projectId, l.thread.engine, l.thread.cwd]);
      if (!watched.has(k)) watched.set(k, []);
      watched.get(k)!.push(l);
    }
    for (const group of watched.values()) {
      if (this.closing) return;
      const first = group[0]!;
      try {
        const target = this.access.directory(first.projectId);
        const cwd = first.thread.cwd;
        if (!this.access.matches(first, target)) continue;
        this.access.location(first);
        const found = await this.provider(first).scan(cwd);
        if (this.closing || this.access.directory(first.projectId) !== target) continue;
        for (const l of group) {
          const t = found.find((t) => t.id === l.thread.id && t.engine === l.thread.engine && t.cwd === cwd);
          const current = this.journal.get(l.key);
          if (t && current && version(current) === version(l) && !this.bound(t)) this.observe(current, t);
        }
      } catch {
        // A temporary provider outage never grants write access, changes
        // cursors or generates notifications for every missed poll.
        this.due = Math.max(this.due, this.clock() + 60000);
      }
    }
  }
  async close() {
    this.taskReads.close();
    this.closing = true;
    await Promise.allSettled([this.runs.close(), this.watching, ...this.pending]);
  }
}
