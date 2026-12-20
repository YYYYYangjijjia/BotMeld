import { digest, Fault, safeId, type Dict } from '../common.ts';
import type { Runtime } from '../runtime.ts';
import type { Peer } from '../devices.ts';
import { fields, positive } from '../work/model.ts';
import type { Link } from './journal.ts';
import type { NativeSource } from './contracts.ts';

export const denied = () => new Fault('native_denied', 403);
export const changed = () => new Fault('native_changed', 409);
export const unavailable = () => new Fault('native_unavailable', 409);
export const missing = () => new Fault('native_not_found', 404);

export function sourceOf(input: Dict): NativeSource | undefined {
  if (input.source === undefined) return;
  fields(input.source, ['sessionId', 'messageId', 'version']);
  return {
    sessionId: safeId(input.source.sessionId),
    messageId: safeId(input.source.messageId),
    version: positive(input.source.version),
  };
}

export class Access {
  readonly app: Runtime;
  constructor(app: Runtime) {
    this.app = app;
  }
  device(peer: Peer) {
    if (!peer.manage || !this.app.devices.current(peer)) throw denied();
  }
  directory(projectId: string) {
    const project = this.app.work.ledger.project(projectId);
    return this.app.work.files.workspace({ kind: 'project', id: project.id });
  }
  matches(link: Link, target: string) {
    return (link.origin?.target ?? link.thread.cwd) === target;
  }
  source(cwd: string) {
    try {
      return this.app.work.files.repositories.directories.nativeFolder(cwd);
    } catch {
      throw changed();
    }
  }
  pin(projectId: string, cwd: string) {
    const source = this.source(cwd);
    if (source.project !== projectId) throw changed();
    return source.pin;
  }
  location(link: Link, botId?: string, writable = link.writable) {
    const place = link.origin ?? link.thread.readLocation;
    const cwd = link.thread.readLocation?.cwd ?? link.thread.cwd;
    if (botId && this.app.directories) {
      const bot = this.bot(link.projectId, botId);
      this.app.directories.checkProjectReader(bot, cwd, !writable);
    }
    if (!place) return;
    const source = this.source(cwd);
    if (source.pin !== place.pin || (!link.origin && source.project !== link.projectId)) throw changed();
    return source.name;
  }
  bot(projectId: string, id: string) {
    const ledger = this.app.work.ledger;
    const bot = ledger.bot(id);
    if (
      ledger.removed(projectId) ||
      bot.archived ||
      bot.departure ||
      bot.scope.kind !== 'project' ||
      bot.scope.id !== projectId
    )
      throw denied();
    if (bot.globalId) {
      const grant = ledger.grant(bot.globalId, projectId);
      if (grant.mode !== 'join' || grant.memberId !== bot.id) throw denied();
    }
    return bot;
  }
  epoch(projectId: string, id: string) {
    const bot = this.bot(projectId, id);
    return digest([
      id,
      bot.sessionId,
      bot.globalId ? this.app.work.ledger.grant(bot.globalId, projectId).epoch : null,
    ]);
  }
  // A plain link has no ACL. Even an empty saved ACL is an explicit override.
  projectRead(link: Link) {
    return (
      !!link.generation &&
      !link.writable &&
      !link.controller &&
      link.grants === undefined &&
      !link.allowedBots.length
    );
  }
  readers(link: Link) {
    const ids = this.projectRead(link)
      ? this.app.work.ledger.db
          .prepare(
            "SELECT id FROM members WHERE scope=? AND json_extract(data,'$.role')='bot' ORDER BY rowid",
          )
          .all('project:' + link.projectId)
          .map((r) => String(r.id))
      : link.allowedBots;
    return ids.filter((id) => this.authorized(link, id));
  }
  authorized(link: Link, id: string) {
    try {
      this.location(link, id);
      if (link.invalid) return false;
      const epoch = this.epoch(link.projectId, id);
      return this.projectRead(link) || (link.allowedBots.includes(id) && link.grants?.[id] === epoch);
    } catch {
      return false;
    }
  }
  write(projectId: string, id?: string) {
    const scope = { kind: 'project', id: projectId } as const;
    if (!this.app.work.files.writable(scope)) throw denied();
    const policy = this.app.harness;
    if (policy) {
      if (!policy.permitsOriginal(projectId, id ? this.bot(projectId, id) : undefined)) throw denied();
      const project = policy.read({ projectId });
      if (!project.items.some((i) => i.key === 'write' && i.enabled)) throw denied();
      if (id && !policy.effective(this.bot(projectId, id)).write) throw denied();
    }
  }
  relay(link: Link, botId: string | undefined, source: NativeSource | undefined, ids: string[]) {
    if (!botId) {
      if (source || ids.length) throw denied();
      return [];
    }
    if (!source || !this.authorized(link, botId)) throw denied();
    const bot = this.bot(link.projectId, botId);
    if (source.sessionId !== bot.sessionId) throw denied();
    const message = this.app.messages.relaySource(source.sessionId, source);
    if (!ids.length) return [];
    if (!link.thread.features.images) throw new Fault('native_attachment_unavailable', 409);
    return this.app.uploads.nativeImages(message.attachments ?? [], source.sessionId, source.messageId, ids);
  }
}
