import { resourceTransfer } from './resources.ts';
import { visualWorkshop } from './visual-workshop.ts';
import { acknowledgeVisuals, readVisual, visualFiles } from './visuals.ts';
import { homedir } from 'node:os';
import { hostFiles, pairedOwner } from './host-files.ts';
import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { Fault, safeId, record } from './common.ts';
import type { Runtime } from './runtime.ts';
import { SpeechService, type SpeechOptions } from './speech/service.ts';
import { DirectoryAccess } from './directory-access.ts';
import type { serverFolders } from './project-files.ts';
import { administrator } from './devices.ts';
import { workspace, timeline, search } from './workspace.ts';
import { generatedImage } from './codex/generated.ts';

const maxBody = 512 * 1024;
const queries = new Map<string, string[]>([
  ['/v1/visuals', ['id', 'hash', 'revision']],
  ['/v1/monitors',['services','projectId']],
  ['/v1/connections',['serviceId','memberId','projectId','query','offset']],
  ['/v1/engine', ['provider']],
  ['/v1/engine/verification', ['sessionId', 'reviewId']],
  ['/v1/usage', ['provider','days']],
  ['/v1/directories', ['memberId','path']],
  ['/v1/harness', ['memberId', 'projectId']],
  ['/v1/skills', ['memberId', 'projectId']],
  ['/v1/memory', ['botId', 'projectId', 'taskId', 'details', 'sharedProject']],
  ['/v1/project-files', ['projectId', 'memberId', 'server', 'folder', 'path', 'offset', 'revision', 'generated']],
  ['/v1/events', ['after', 'limit', 'watch']],
  ['/v1/messages', ['after', 'limit', 'sessionId']],
  ['/v1/queued-message', ['id','sessionId']],
  ['/v1/timeline', ['before', 'limit', 'sessionId']],
  ['/v1/attachments', ['sessionId', 'id']],
  ['/v1/work', ['botId', 'viewing', 'routineMode', 'routineProjects', 'workerId']],
  ['/v1/work/task', ['botId', 'taskId', 'after']],
  ['/v1/work/report', ['botId', 'taskId', 'version']],
  ['/v1/work/changes', ['botId', 'after']],
  ['/v1/work/reminders', ['botId', 'before', 'preview']],
  ['/v1/board', ['memberId', 'projectId', 'after']],
  ['/v1/board/inbox', ['memberId', 'after']],
  ['/v1/inbox', ['after','messages','open']],
  ['/v1/device-actions', ['after', 'capability']],
  ['/v1/requests', ['sessionId', 'projectId', 'scope', 'after', 'taskId', 'requestId', 'from', 'until']],
]);
function json(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(value));
}
function reject(response: ServerResponse, error: unknown) {
  const fault = error instanceof Fault ? error : new Fault('internal_error', 500);
  if (!response.headersSent) json(response, fault.status, { error: fault.code });
  else response.destroy();
}
async function body(request: IncomingMessage, limit = maxBody) {
  if (request.headers['content-type']?.split(';')[0]?.trim() !== 'application/json')
    throw new Fault('json_required', 415);
  if (Number(request.headers['content-length']) > limit) throw new Fault('body_too_large', 413);
  const parts: Buffer[] = [];
  let bytes = 0;
  for await (const part of request.iterator({ destroyOnReturn: false })) {
    bytes += part.length;
    if (bytes > limit) throw new Fault('body_too_large', 413);
    parts.push(part);
  }
  try {
    return JSON.parse(
      new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(parts, bytes)),
    ) as unknown;
  } catch {
    throw new Fault('invalid_json', 400);
  }
}
function number(value: string | null, fallback: number) {
  if (value === null) return fallback;
  if (!/^(0|[1-9][0-9]{0,15})$/.test(value)) throw new Fault('invalid_number', 400);
  if (!Number.isSafeInteger(Number(value))) throw new Fault('invalid_number', 400);
  return Number(value);
}

// Bind only to loopback. The HTTPS entry point overwrites X-Forwarded-Proto
// on both HTTP and WebSocket requests. Only device credentials cross it.
export async function listen(app: Runtime, config: { token: string; publicOrigin?: string; port?: number; tickMs?: number; folders?: ReturnType<typeof serverFolders>; speech?: SpeechOptions }) {
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(config.token)) throw new Fault('invalid_server_token', 400);
  const port = config.port ?? 0;
  if (!Number.isInteger(port) || (port !== 0 && (port < 1024 || port > 65535 || port === 8443)))
    throw new Fault('invalid_port', 400);
  if (config.folders) {
    config.folders.restore(app.store.db);
    app.directories = new DirectoryAccess(app, config.folders);
  }
  const speech = new SpeechService(app.devices, app.work.ledger, config.speech);
  app.monitors.speechProbe=signal=>speech.probe(signal);
  const expected = Buffer.from('Bearer ' + config.token);
  function authenticate(request: IncomingMessage) {
    const value = Buffer.from(request.headers.authorization ?? '');
    if (
      request.headers['x-forwarded-proto'] === undefined &&
      request.headers.forwarded === undefined &&
      request.headers['x-forwarded-for'] === undefined &&
      value.length === expected.length &&
      timingSafeEqual(value, expected)
    )
      return administrator;
    return app.devices.authenticate(request.headers.authorization ?? '');
  }
  function route(request: IncomingMessage) {
    if (request.headers.origin !== undefined) throw new Fault('browser_not_enabled', 403);
    if (!request.url?.startsWith('/v1/')) throw new Fault('not_found', 404);
    const url = new URL(request.url, 'http://127.0.0.1');
    const keys = [...url.searchParams.keys()];
    const allowed = request.method === 'GET' ? (queries.get(url.pathname) ?? []) : [];
    if (keys.length !== new Set(keys).size || keys.some((k) => !allowed.includes(k)))
      throw new Fault('invalid_query', 400);
    return url;
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const { pathname, searchParams } = route(request);
    if (pathname === '/v1/identity' && request.method === 'GET')
      return json(response, 200, app.devices.identity);
    if (pathname === '/v1/pair' && request.method === 'POST')
      return json(response, 200, { ...app.devices.pair(await body(request)), publicOrigin: config.publicOrigin });
    const peer = authenticate(request);
    if (pathname==='/v1/maintenance') {
      if (peer!==administrator) throw new Fault('operator_required',403);
      if (request.method==='GET') return json(response,200,app.maintenance());
      if (request.method!=='POST') throw new Fault('not_found',404);
      const data=await body(request);
      if(!record(data) || Object.keys(data).length!==1 || (data.action!=='prepare' && data.action!=='cancel'))
        throw new Fault('invalid_command',400);
      return json(response,200,app.maintenance(data.action==='prepare'));
    }
    // A permission change can race body reads, remote calls or a directory preview.
    const recheck = () => {
      const current = authenticate(request);
      if (peer.permissionRevision !== current.permissionRevision) throw new Fault('stale_device_permission', 409);
      return current;
    };
    if ((pathname === '/v1/extensions'||pathname === '/v1/connections'||pathname==='/v1/library'||pathname === '/v1/directories' || pathname === '/v1/harness' || pathname === '/v1/skills') && !peer.manage)
      throw new Fault('device_admin_required', 403);
    if (request.method === 'GET') {
      if (searchParams.has('sessionId') && app.work.ledger.removedSession(searchParams.get('sessionId')!))
        throw new Fault('project_not_found',404);
      // Only the native key store requests this response. The generic UI
      // request bridge cannot set this header, even on older clients.
      if (pathname === '/v1/speech-key') {
        if (request.headers['x-botmeld-speech-key'] !== 'sync') throw new Fault('not_found', 404);
        return json(response, 200, speech.syncKey(recheck(), request.headers['x-botmeld-speech-public']));
      }
      if (pathname === '/v1/directories' && app.directories) return json(response,200,app.directories.read(searchParams.get('memberId') ?? undefined, searchParams.get('path') || undefined, peer));
      if(pathname==='/v1/connections'&&app.work.connections)return json(response,200,app.work.connections.page(Object.fromEntries(searchParams)));
      if (pathname === '/v1/visuals') {
        if (searchParams.has('revision') && searchParams.size === 1)
          return json(response, 200, visualFiles(searchParams.get('revision'), app.store, peer.id));
        return json(response, 200, readVisual(searchParams.get('id'), searchParams.get('hash'), app.store, peer.id));
      }
      if (pathname === '/v1/presets') return json(response,200,app.presets.read());
      if (pathname === '/v1/harness' && app.harness)
        return json(response, 200, app.harness.read(Object.fromEntries(searchParams)));
      if (pathname === '/v1/skills') {
        const result = await app.skills(Object.fromEntries(searchParams));
        recheck();
        return json(response, 200, result);
      }
      if (pathname === '/v1/monitors') return json(response, 200, app.monitors.page(peer,searchParams.get('services')==='1', searchParams.get('projectId') ?? undefined));
      if (pathname === '/v1/usage') {
        if (!peer.manage) throw new Fault('device_admin_required', 403);
        return json(response, 200, app.usage.page(searchParams.get('provider'), number(searchParams.get('days'), 7)));
      }
      if (pathname === '/v1/memory') {
        if (searchParams.get('details') === 'policy' && !peer.manage)
          throw new Fault('device_admin_required', 403);
        return json(response, 200, app.notes.list(Object.fromEntries(searchParams)));
      }
      if (pathname === '/v1/devices')
        return json(response, 200, {
          ...app.devices.identity,
          self: peer,
          ownerTransfer: !!peer.owner,
          devices: app.deviceActions.registry.directory(),
          notifications: app.devices.notifications(peer.id),
          publicOrigin: config.publicOrigin,
          cursor: app.store.latest(),
        });
      const bot = () => safeId(searchParams.get('botId'));
      const task = () => safeId(searchParams.get('taskId'));
      const after = () => number(searchParams.get('after'), 0);
      if (pathname === '/v1/inbox') {
        const mode = searchParams.get('messages');
        const open = searchParams.get('open');
        if ((mode !== null && mode !== '1') || (open !== null && open !== '1')) throw new Fault('invalid_query', 400);
        return json(response, 200, app.inbox.page(peer.id, after(), mode === '1', open === '1'));
      }
      if (pathname === '/v1/device-actions')
        return json(
          response,
          200,
          app.deviceActions.page(peer, after(), searchParams.get('capability') ?? undefined),
        );
      if (pathname === '/v1/requests/counts') return json(response, 200, app.decisions.counts());
      if (pathname === '/v1/requests')
        return json(
          response,
          200,
          app.decisions.list(
            searchParams.has('sessionId') ? safeId(searchParams.get('sessionId')) : undefined,
            searchParams.has('projectId') ? safeId(searchParams.get('projectId')) : undefined,
            searchParams.get('scope') ?? 'pending',
            after(),
            searchParams.has('taskId') ? safeId(searchParams.get('taskId')) : undefined,
            searchParams.has('requestId') ? safeId(searchParams.get('requestId')) : undefined,
            peer.manage,
            searchParams.has('from') || searchParams.has('until') ? {
              from: number(searchParams.get('from'), -1),
              until: number(searchParams.get('until'), -1),
            } : undefined,
          ),
        );
      const member = () => safeId(searchParams.get('memberId'));
      if (pathname === '/v1/board')
        return json(
          response,
          200,
          app.work.board.page(member(), safeId(searchParams.get('projectId')), after()),
        );
      if (pathname === '/v1/board/inbox') return json(response, 200, app.work.board.inbox(member(), after()));
      if (pathname === '/v1/work')
        return json(
          response,
          200,
          app.work.desk(bot(), searchParams.has('viewing') ? safeId(searchParams.get('viewing')) : undefined,
            searchParams.has('routineMode') ? {
              mode: searchParams.get('routineMode')!,
              projects: searchParams.get('routineProjects')?.split(',').filter(Boolean) ?? [],
              workerId: searchParams.get('workerId') ?? undefined,
            } : undefined),
        );
      if (pathname === '/v1/work/reminders')
        return json(response, 200, app.work.board.reminderHistory(bot(), number(searchParams.get('before'), 0), searchParams.get('preview') === '1'));
      if (pathname === '/v1/work/task') return json(response, 200, app.work.detail(bot(), task(), after()));
      if (pathname === '/v1/work/changes') return json(response, 200, app.work.changes(bot(), after()));
      if (pathname === '/v1/work/report')
        return json(response, 200, app.work.read(bot(), task(), number(searchParams.get('version'), 0)));
      if (pathname === '/v1/project-files') {
        const sources = ['projectId', 'memberId', 'server'].filter(k => searchParams.has(k));
        if (sources.length !== 1 || (searchParams.has('folder') && !searchParams.has('projectId'))) throw new Fault('invalid_query', 400);
        const path = searchParams.get('path') ?? '';
        const chunk = searchParams.has('offset') || searchParams.has('revision')
          ? { offset: number(searchParams.get('offset'), -1), revision: searchParams.get('revision') ?? '' }
          : undefined;
        let page;
        if (searchParams.has('generated')) {
          if (!chunk || !searchParams.has('memberId')) throw new Fault('invalid_query', 400);
          page = await generatedImage(app.work.ledger, safeId(searchParams.get('memberId')),
            searchParams.get('generated'), path, chunk);
        } else if (searchParams.has('server')) {
          if (!peer.manage) throw new Fault('device_admin_required', 403);
          const hidden = searchParams.get('server') === 'hidden';
          if ((!hidden && searchParams.get('server') !== '1') || !config.folders ||
              (!config.folders.enabled && !(pairedOwner(peer) && !path && !chunk)))
            throw new Fault('invalid_project_path', 400);
          page = await config.folders.browse(path, chunk, !!peer.owner, hidden);
        } else if (searchParams.has('memberId')) {
          const member = app.work.ledger.member(safeId(searchParams.get('memberId')));
          page = await app.work.files.browseMember(member.scope, path, chunk);
          app.work.ledger.member(member.id);
        } else {
          const project = app.work.ledger.project(safeId(searchParams.get('projectId')));
          page = await app.work.files.browse(project.id, path, chunk, searchParams.get('folder') ?? undefined);
        }
        recheck();
        return json(response, 200, page);
      }
      if (pathname === '/v1/engine/verification') {
        if (!peer.manage) throw new Fault('device_admin_required', 403);
        const info = await app.verification(safeId(searchParams.get('sessionId')), safeId(searchParams.get('reviewId')));
        recheck();
        response.setHeader('Cache-Control', 'no-store');
        return json(response, 200, info);
      }
      if (pathname === '/v1/engine') {
        const result = await app.inspect(searchParams.get('provider') ?? 'codex');
        recheck();
        if (!peer.manage && result.resetCards)
          return json(response, 200, { ...result, resetCards: result.resetCards.map(({ selection, ...card }) => card) });
        return json(response, 200, result);
      }
      if (pathname === '/v1/messages')
        return json(
          response,
          200,
          app.messages.page(
            safeId(searchParams.get('sessionId')),
            number(searchParams.get('after'), 0),
            number(searchParams.get('limit'), 50),
          ),
        );
      if (pathname === '/v1/protected-services') return json(response,200,app.protection.view(peer.manage));
      if (pathname === '/v1/snapshot') return json(response, 200, app.snapshot());
      if (pathname === '/v1/workspace') return json(response, 200, {
        usageStats: peer.manage,
        ...workspace(app, peer.id),
          serverHome: pairedOwner(peer) && config.folders ? homedir() : undefined,
          serverFileMode: pairedOwner(peer) && config.folders ? 'manage' : peer.manage && config.folders?.enabled ? 'read' : undefined,
          resourceBundles:peer.manage&&!!app.work.connections&&!!app.work.library, extensionPackages:peer.manage&&!!app.work.connections&&!!app.work.library, serviceMonitors:true, webSearchCn:peer.manage&&!!app.work.connections, connections:peer.manage&&!!app.work.connections,library:peer.manage&&!!app.work.library, directoryAccess: peer.manage && !!app.directories, memberFiles: true, fileLinks: true, generatedImages: true, serverFolders: peer.manage && !!config.folders && (config.folders.enabled || pairedOwner(peer)),
      });
      if (pathname === '/v1/attachments')
        return json(
          response,
          200,
          app.uploads.list(
            peer.id,
            searchParams.has('sessionId') ? safeId(searchParams.get('sessionId')) : undefined,
            searchParams.has('id') ? safeId(searchParams.get('id')) : undefined,
          ),
        );
      if (pathname === '/v1/queued-message')
        return json(response,200,app.queuedMessage(safeId(searchParams.get('sessionId')),safeId(searchParams.get('id'))));
      if (pathname === '/v1/timeline')
        return json(
          response,
          200,
          timeline(
            app,
            safeId(searchParams.get('sessionId')),
            number(searchParams.get('before'), 0),
            number(searchParams.get('limit'), 50),
          ),
        );
      if (pathname === '/v1/events') {
        const cursor = number(searchParams.get('after'), 0);
        const entries = app.store.after(cursor, number(searchParams.get('limit'), 100));
        return json(response, 200, {
          entries,
          cursor: entries.at(-1)?.seq ?? cursor,
          latest: app.store.latest(),
        });
      }
    }
    if (request.method === 'POST') {
      const data = await body(request, pathname === '/v1/extensions' ? 20 * 1024 * 1024 : maxBody);
      // A revoke may race a slow upload. Do not trust the check before await.
      recheck();
      if (pathname === '/v1/matters') {
        if (!record(data)) throw new Fault('invalid_query',400);
        return json(response,200,app.matters.request(data));
      }
      if (pathname === '/v1/workspace-files') {
        if (!record(data)) throw new Fault('invalid_query',400);
        if (data.action === undefined) return json(response,200,app.workspaceFiles.list(data));
        const result = await app.workspaceFiles.change(data,recheck);
        return json(response,200,result);
      }
      if (pathname === '/v1/project-files' && app.directories) {
        if (record(data) && data.server === 'host') {
          const result = await hostFiles(data, recheck);
          recheck();
          return json(response, 200, result);
        }
        return json(response, 200, app.directories.manageFile(data, recheck()));
      }
      if (pathname === '/v1/engine/reset') {
        if (!peer.manage) throw new Fault('device_admin_required', 403);
        const result = await app.redeemReset(data, recheck);
        recheck();
        return json(response, 200, result);
      }
      if (pathname === '/v1/protected-services') {
        if(!peer.manage)throw new Fault('device_admin_required',403);
        return json(response,200,app.protectionDecision(data,peer.id));
      }
      if (pathname === '/v1/attachments' && record(data) && data.kind === 'putThumbnail') {
        if (Object.keys(data).some(k => !['kind', 'id', 'content'].includes(k))) throw new Fault('invalid_query', 400);
        return json(response, 200, await app.uploads.putThumbnail(peer.id, data.id, data.content, recheck));
      }
      if (pathname === '/v1/attachments' && record(data) && data.kind === 'thumbnail') {
        if (Object.keys(data).some(k => !['kind', 'sessionId', 'messageId', 'id'].includes(k)))
          throw new Fault('invalid_query', 400);
        const result = app.messages.attachmentThumbnail({
          sessionId: safeId(data.sessionId), messageId: safeId(data.messageId), id: safeId(data.id),
        });
        recheck();
        return json(response, 200, result);
      }
      if (pathname === '/v1/file-link') {
        if (!record(data) || typeof data.path !== 'string' || typeof data.preview !== 'boolean' ||
            Object.keys(data).some(k => !['path', 'memberId', 'preview', 'generated'].includes(k)))
          throw new Fault('invalid_query', 400);
        const m = app.work.ledger.member(safeId(data.memberId));
        if (data.generated !== undefined) {
          const result = await generatedImage(app.work.ledger, m.id, data.generated, data.path,
            data.preview ? 'thumbnail' : 'file');
          recheck();
          return json(response, 200, result);
        }
        const visible = () => {
          if (m.quick || app.work.ledger.removedScope(m.scope)) throw new Fault('member_not_found', 404);
        };
        visible();
        const result = await app.work.files.link(m.scope, data.path, data.preview);
        visible();
        recheck();
        return json(response, 200, result);
      }
      if (pathname === '/v1/monitors' && record(data) && data.kind === 'refreshBill') {
        const result = await app.monitors.refreshSpeechBill(recheck(), data, () => speech.plan(true));
        recheck();
        return json(response, 200, result);
      }
      if (pathname === '/v1/speech' && record(data) && data.kind === 'testIam') {
        const result = await speech.testIam(recheck(), data);
        recheck();
        return json(response, 200, result);
      }
      if (pathname === '/v1/native') {
        if (!app.native) throw new Fault('native_unavailable', 409);
        const result = await app.native.command(peer, data);
        recheck();
        return json(response, 200, result);
      }
      if(pathname==='/v1/extensions' && record(data) && data.action === 'resources')
        return json(response,200,resourceTransfer(app, data, recheck().id));
      if(pathname==='/v1/extensions'&&app.work.connections)
        return json(response,200,app.work.connections.registry(data));
      if(pathname==='/v1/connections'&&app.work.connections){
        const result=await app.work.connections.command(data,recheck,peer.id);
        recheck();
        return json(response,200,result);
      }
      if(pathname==='/v1/library'&&app.work.library&&record(data)){
        const {id,...args}=data;
        return json(response,200,app.work.library.request(args));
      }
      if (pathname === '/v1/repositories') {
        const result = await app.work.files.repositories.command(data, recheck);
        recheck();
        return json(response, 200, result);
      }
      const result = await app.store.fromDevice(peer.id, () => {
        if (pathname === '/v1/directories' && app.directories && record(data) && data.kind === 'revokeRemote') {
          app.directories.remote.revoke(data.grantId, recheck());
          return app.directories.read(undefined,undefined,peer);
        }
        if (pathname === '/v1/directories' && app.directories) return record(data) && data.kind === 'root'
          ? app.directories.manage(data, peer)
          : app.directories.save(data, peer);
        if (pathname === '/v1/visuals' && record(data) && 'action' in data)
          return visualWorkshop(app.work, data, recheck().id);
        if (pathname === '/v1/visuals') return acknowledgeVisuals(app.store, peer.id, data);
        if (pathname === '/v1/presets') return app.presets.save(data,peer.id);
        if (pathname === '/v1/harness' && app.harness) {
          const saved=app.harness.save(data, peer.id);
          app.native?.runs.revalidate();
          return saved;
        }
        if (pathname === '/v1/speech') {
          const result=speech.command(peer,data);
          if(record(data)&&data.kind==='settings')app.monitors.invalidate('doubao');
          return result;
        }
        if (pathname === '/v1/handoff') return app.independent.handoff(data, peer.id);
        if (pathname === '/v1/monitors') return app.monitors.command(peer, data);
        if (pathname === '/v1/memory') {
          if (record(data) && (data.action === 'organizer' || data.action === 'batchSchedule') && !recheck().manage)
            throw new Fault('device_admin_required', 403);
          return app.notes.save(data);
        }
        if (pathname === '/v1/devices') return app.devices.command(peer, data);
        if (pathname === '/v1/device-actions') return app.deviceActions.command(peer, data);
        if (pathname === '/v1/inbox') return app.inbox.command(peer.id, data);
        if (pathname === '/v1/quick') return app.quick.command(peer.id, data);
        if (pathname === '/v1/search') return search(app, data);
        if (pathname === '/v1/attachments') {
          if (record(data) && data.kind === 'save') {
            if (!peer.manage) throw new Fault('device_admin_required', 403);
            return app.uploads.save(data, (session) => {
              const member = app.work.ledger.actor(session);
              if (!member || member.departure || member.scope.kind !== 'project' ||
                  !app.work.files.writable(member.scope)) throw new Fault('invalid_attachment_target', 403);
              return app.work.files.workspace(member.scope);
            });
          }
          if (record(data) && data.kind === 'configure') {
            if (!peer.manage) throw new Fault('device_admin_required', 403);
            return app.uploads.configure(data);
          }
          return app.uploads.command(peer.id, data);
        }
        if (pathname === '/v1/work') {
          if (
            record(data) &&
            ['visitPolicy', 'channels', 'access'].includes(String(data.kind)) &&
            !peer.manage
          )
            throw new Fault('device_admin_required', 403);
          return app.work.command(data);
        }
        if (pathname === '/v1/board') return app.work.board.command(data);
        if (pathname === '/v1/messages') {
          if (record(data) && data.kind === 'reply') return app.command(data);
          if (!record(data) || !['message', 'edit', 'withdraw'].includes(String(data.kind ?? 'message')))
            throw new Fault('invalid_message', 400);
          return app.command({ kind: 'message', ...data });
        }
        if (pathname === '/v1/commands') return app.command(data);
        throw new Fault('not_found', 404);
      });
      return json(response, 200, result);
    }
    throw new Fault('not_found', 404);
  }

  const server = createServer({ headersTimeout: 5000, requestTimeout: 15_000 }, (req, res) => {
    handle(req, res).catch((e) => {
      req.resume();
      reject(res, e);
    });
  });
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 4096 });
  const audio = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 16_384 });
  server.maxConnections = 64;
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    try {
      const url = route(req);
      const peer = authenticate(req);
      if (url.pathname === '/v1/speech') {
        if (peer.id === administrator.id) throw new Fault('paired_device_required', 403);
        audio.handleUpgrade(req, socket, head, (ws) => speech.accept(peer, ws));
        return;
      }
      if (url.pathname !== '/v1/events' || url.searchParams.has('limit'))
        throw new Fault('invalid_stream', 400);
      const watch = url.searchParams.has('watch') ? safeId(url.searchParams.get('watch')) : undefined;
      let cursor = number(url.searchParams.get('after'), 0);
      if (cursor > app.store.latest()) throw new Fault('invalid_cursor', 409);
      wss.handleUpgrade(req, socket, head, (ws) => {
        const disconnect = app.devices.connect(peer.id);
        let alive = true;
        ws.on('pong', () => {
          if (ws.readyState !== WebSocket.OPEN) return;
          alive = true;
          app.devices.touch(peer.id);
        });
        // A TCP connection may linger when iOS suspends the process or its
        // network disappears. Do not consider a stale socket a notification target.
        const heartbeat = setInterval(() => {
          if (!alive) return ws.terminate();
          if (ws.readyState !== WebSocket.OPEN) return;
          alive = false;
          ws.ping();
        }, 25_000);
        heartbeat.unref();
        const unbind = app.devices.onRevoke((id) => {
          if (id === peer.id) ws.terminate();
        });
        // Reconnect with the same credential so existing mobile builds reload
        // the server's role without clearing their pairing or local drafts.
        const unbindPermission = app.devices.onPermission((device) => {
          if (device.id === peer.id) ws.close(1012, 'permissions changed');
        });
        const unwatch = watch ? app.watch(watch) : undefined;
        let writing = false;
        let timer: NodeJS.Timeout | undefined;
        // One outstanding write. Replay and live traffic use the same SQL cursor.
        function pump() {
          if (writing || ws.readyState !== WebSocket.OPEN) return;
          if (!app.devices.active(peer.id)) return ws.terminate();
          const rows = app.store.after(cursor, 32);
          if (!rows.length) return;
          writing = true;
          timer = setTimeout(() => ws.terminate(), 15_000);
          const next = () => {
            if (ws.readyState !== WebSocket.OPEN) return;
            if (!app.devices.active(peer.id)) return ws.terminate();
            const row = rows.shift();
            if (!row) {
              clearTimeout(timer);
              writing = false;
              pump();
              return;
            }
            ws.send(JSON.stringify(row), (err) => {
              if (err) {
                ws.terminate();
                return;
              }
              cursor = row.seq;
              next();
            });
          };
          next();
        }
        const unsubscribe = app.store.subscribe(pump);
        ws.on('error', () => ws.terminate());
        ws.on('message', () => ws.close(1008, 'receive only'));
        ws.once('close', () => {
          clearTimeout(timer);
          clearInterval(heartbeat);
          disconnect();
          unbind();
          unbindPermission();
          unsubscribe();
          unwatch?.();
        });
        pump();
      });
    } catch (e) {
      const status = e instanceof Fault ? e.status : 400;
      socket.end(`HTTP/1.1 ${status} Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    }
  });

  const address = await new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      const info = server.address();
      if (!info || typeof info === 'string') reject(new Fault('no_tcp_port'));
      else resolve(info.port);
    });
  });
  let ticking: Promise<void> | undefined;
  const interval = setInterval(() => {
    if (!ticking)
      ticking = app.sweep().finally(() => {
        ticking = undefined;
      });
  }, config.tickMs ?? 2000);
  return {
    port: address,
    async close() {
      clearInterval(interval);
      speech.close();
      const silenced = new Promise<void>((resolve) => audio.close(() => resolve()));
      for (const client of audio.clients) client.terminate();
      const stopped = new Promise<void>((resolve) => server.close(() => resolve()));
      const disconnected = new Promise<void>((resolve) => wss.close(() => resolve()));
      for (const client of wss.clients) client.terminate();
      server.closeAllConnections();
      await Promise.all([ticking, stopped, disconnected, silenced]);
      await app.shutdown();
    },
  };
}
