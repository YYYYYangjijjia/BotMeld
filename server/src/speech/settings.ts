import { randomBytes } from 'node:crypto';
import {
  constants,
  closeSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { Fault, record, type Dict } from '../common.ts';
import { administrator, type Peer } from '../devices.ts';
import { Vault } from '../extension-sources.ts';
import { fields } from '../work/model.ts';
import type { BillingAuth, ServiceReading } from '../monitors/accounts.ts';

type Preferences = {
  enabled: boolean;
  hotwords: string[];
  delay: 'medium' | 'high';
  useHotwords: boolean;
};
const speechOrigin = 'botmeld:speech-asr';
const iamOrigin = 'botmeld:speech-monitor';
type Iam = { source: 'off' } | { source: 'shared'; project: string }
  | { source: 'dedicated'; project: string; auth?: BillingAuth; cipher?: string };
type Stored = Preferences & { version: 1; apiKey?: string; iam?: Iam };
export type SpeechStatus = Preferences & {
  configured: boolean;
  syncAvailable?: boolean;
  source: 'none' | 'env' | 'file';
  revision: string;
  manage: boolean;
  iam?: { source: Iam['source']; project: string; sharedAvailable: boolean; needsKeys?: boolean };
  iamTest?: { pack: NonNullable<ServiceReading['speechPack']>['state']; balance: boolean };
  projectWords?: string[];
  includeFilenames?: boolean;
};
export type SessionHints = { delay: Preferences['delay']; keywords: string[] };
const defaults: Stored = { version: 1, enabled: false, hotwords: [], delay: 'medium', useHotwords: true };
const revision = () => randomBytes(12).toString('hex');
const invalid = () => new Fault('speech_invalid_settings', 400);

function key(value: unknown) {
  if (typeof value !== 'string' || !/^[!-~]{8,512}$/.test(value)) throw invalid();
  return value;
}

function projectName(value: unknown) {
  if (typeof value !== 'string' || !/^[\p{L}\p{N}._-]{1,128}$/u.test(value)) throw invalid();
  return value;
}
function readIam(input: unknown, previous?: Iam): Iam {
  fields(input, ['source', 'project', 'accessKey', 'secretKey']);
  const { source, project, accessKey, secretKey } = input;
  if (source === 'off' && Object.keys(input).length === 1) return { source };
  if (source === 'shared' && accessKey === undefined && secretKey === undefined)
    return { source, project: projectName(project) };
  if (source !== 'dedicated') throw invalid();
  if (accessKey === undefined && secretKey === undefined && previous?.source === 'dedicated' && previous.auth)
    return { ...previous, project: projectName(project) };
  if (accessKey === secretKey) throw invalid();
  return { source, project: projectName(project), auth: { accessKey: key(accessKey), secretKey: key(secretKey) } };
}
function loadIam(path: string, input: unknown): Iam | undefined {
  if (input === undefined) return;
  if (!record(input) || input.source !== 'dedicated') return readIam(input);
  fields(input, ['source', 'project', 'cipher']);
  if (typeof input.cipher !== 'string') throw invalid();
  const saved = { source: 'dedicated' as const, project: projectName(input.project), cipher: input.cipher };
  try {
    const pair = JSON.parse(new Vault(dirname(path)).open(saved.cipher, iamOrigin));
    return { ...saved, auth: { accessKey: key(pair.accessKey), secretKey: key(pair.secretKey) } };
  } catch {
    // A missing vault key must not disable dictation. Keep the ciphertext for recovery.
    return saved;
  }
}
function storedIam(path: string, iam?: Iam) {
  if (iam?.source !== 'dedicated') return iam;
  const { source, project, auth } = iam;
  if (!iam.cipher && auth) iam.cipher = new Vault(dirname(path)).seal(JSON.stringify(auth), iamOrigin);
  if (!iam.cipher) throw invalid();
  return { source, project, cipher: iam.cipher };
}

export function hotwords(...lists: unknown[]) {
  const unique = new Map<string, string>();
  for (const list of lists) {
    if (!Array.isArray(list) || list.length > 128) throw invalid();
    for (const input of list) {
      if (typeof input !== 'string' || input.length > 128 || /[\p{C}]/u.test(input)) throw invalid();
      const word = input.trim().replace(/\s+/gu, ' ');
      const normalized = word.normalize('NFKC').toLowerCase();
      if (!word || [...word].length > 32 || /[\\/]/.test(normalized)) throw invalid();
      if (unique.size < 32 && !unique.has(normalized)) unique.set(normalized, word);
    }
  }
  return [...unique.values()];
}
function preferences(data: Dict): Preferences {
  const { enabled, delay, useHotwords } = data;
  if (
    typeof enabled !== 'boolean' ||
    typeof useHotwords !== 'boolean' ||
    (delay !== 'medium' && delay !== 'high')
  )
    throw invalid();
  return { enabled, delay, useHotwords, hotwords: hotwords(data.hotwords) };
}

function checkFile(path: string) {
  const dir = dirname(path);
  const info = lstatSync(dir);
  if (
    !isAbsolute(dir) ||
    realpathSync(dir) !== dir ||
    !info.isDirectory() ||
    info.uid !== process.getuid!() ||
    info.mode & 0o077
  )
    throw new Fault('speech_storage');
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (file && (!file.isFile() || file.nlink !== 1 || file.uid !== info.uid || (file.mode & 0o777) !== 0o600))
    throw new Fault('speech_storage');
  return file;
}
function load(path: string): Stored {
  const f = checkFile(path);
  if (!f) return defaults;
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (info.ino !== f.ino || info.dev !== f.dev || info.size > 16384) throw invalid();
    const data: unknown = JSON.parse(readFileSync(fd, 'utf8'));
    fields(data, ['version', 'apiKey', 'sealedKey', 'enabled', 'delay', 'useHotwords', 'hotwords', 'iam']);
    if (data.version !== 1 || (data.sealedKey !== undefined && data.apiKey !== undefined)) throw invalid();
    if (data.sealedKey !== undefined && typeof data.sealedKey !== 'string') throw invalid();
    const apiKey = data.sealedKey !== undefined
      ? key(new Vault(dirname(path), 'speech.key').open(data.sealedKey, speechOrigin))
      : data.apiKey === undefined ? undefined : key(data.apiKey);
    const config: Stored = { version: 1, ...preferences(data), apiKey, iam: loadIam(path, data.iam) };
    // Migrate a validated legacy file by atomic replacement only.
    if (data.apiKey !== undefined) persist(path, config);
    return config;
  } finally {
    closeSync(fd);
  }
}
function persist(path: string | undefined, config: Stored) {
  if (!path) throw new Fault('speech_storage', 503);
  const tmp = path + '.' + revision();
  let created = false;
  try {
    checkFile(path);
    const fd = openSync(tmp, 'wx', 0o600);
    created = true;
    try {
      const { apiKey, iam, ...prefs } = config;
      const sealedKey = apiKey && new Vault(dirname(path), 'speech.key').seal(apiKey, speechOrigin);
      writeFileSync(fd, JSON.stringify({ ...prefs, sealedKey, iam: storedIam(path, iam) }));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, path);
  } catch {
    if (created) unlinkSync(tmp);
    throw new Fault('speech_storage', 503);
  }
}

// Never serialize secrets into a status object, command log, cache or model
// request. The optional environment key overrides a separate local file key.
export class SpeechSettings {
  readonly #path?: string;
  readonly #override?: string;
  readonly #shared?: BillingAuth;
  readonly #project: string;
  #config?: Stored;
  #revision = revision();
  constructor(dir?: string, apiKey?: string, shared?: BillingAuth, project = 'default') {
    this.#shared = shared;
    this.#project = project;
    try {
      this.#override = apiKey === undefined ? undefined : key(apiKey);
      this.#path = dir && join(dir, 'speech.json');
      this.#config = this.#path ? load(this.#path) : defaults;
    } catch {
      // Fail closed for this feature only. Do not overwrite a damaged file.
      this.#config = undefined;
    }
  }
  private get current() {
    if (!this.#config) throw new Fault('speech_storage', 503);
    return this.#config;
  }
  private get iam(): Iam {
    return this.current.iam ?? (this.#shared ? { source: 'shared', project: this.#project } : { source: 'off' });
  }
  get sharedIam() {
    return this.iam.source === 'shared' && !!this.#shared;
  }
  private candidate(input: unknown) {
    const next = readIam(input, this.current.iam);
    if (next.source === 'shared' && !this.#shared) throw invalid();
    if (next.source !== 'off') this.checkWords([next.project]);
    if (next.source === 'dedicated' && next.auth) {
      if ([next.auth.accessKey, next.auth.secretKey].some(k =>
        k === this.#override || k === this.current.apiKey || next.project.includes(k))) throw invalid();
    }
    return next;
  }
  allowance(input?: unknown): { auth?: BillingAuth; project: string } {
    const iam = input === undefined ? this.iam : this.candidate(input);
    if (iam.source === 'off') return { project: this.#project };
    return { auth: iam.source === 'shared' ? this.#shared : iam.auth, project: iam.project };
  }
  status(peer: Peer): SpeechStatus {
    const { enabled, delay, useHotwords, hotwords, apiKey } = this.current;
    const source = this.#override ? 'env' : apiKey ? 'file' : 'none';
    const iam = this.iam;
    const project = iam.source === 'off' ? this.#project : iam.project;
    this.checkWords([...hotwords, project]);
    return {
      enabled: enabled && source !== 'none',
      delay,
      useHotwords,
      hotwords: [...hotwords],
      configured: source !== 'none',
      source,
      revision: this.#revision,
      manage: peer.manage,
      ...(peer.manage && peer.id !== administrator.id && { syncAvailable: true }),
      ...(peer.manage && { iam: {
        source: iam.source, project,
        sharedAvailable: !!this.#shared,
        ...(iam.source === 'dedicated' && !iam.auth && { needsKeys: true }),
      } }),
    };
  }
  checkWords(words: string[]) {
    const iam = this.current.iam;
    const keys = [this.#override, this.current.apiKey, this.#shared?.accessKey, this.#shared?.secretKey];
    if (iam?.source === 'dedicated' && iam.auth) keys.push(iam.auth.accessKey, iam.auth.secretKey);
    if (words.some((word) => keys.some((k) => k && word.includes(k)))) throw invalid();
  }
  checkRevision(peer: Peer, expected: unknown) {
    if (!peer.manage || peer.id === administrator.id) throw new Fault('device_admin_required', 403);
    if (expected !== this.#revision) throw new Fault('speech_stale_settings', 409);
    if (!this.#config) throw new Fault('speech_storage', 503);
  }
  renewed() {
    this.#revision = revision();
  }
  save(peer: Peer, input: unknown) {
    fields(input, [
      'kind',
      'enabled',
      'revision',
      'delay',
      'useHotwords',
      'hotwords',
      'apiKey',
      'iam',
      'clearKey',
      'projectId',
    ]);
    if (input.kind !== 'settings') throw invalid();
    this.checkRevision(peer, input.revision);
    if (input.clearKey !== undefined && typeof input.clearKey !== 'boolean') throw invalid();
    const replace = input.apiKey !== undefined;
    if (this.#override && (replace || input.clearKey)) throw new Fault('speech_key_managed', 409);
    if (replace && input.clearKey) throw invalid();
    const cfg = this.current;
    const iam = input.iam === undefined ? cfg.iam : this.candidate(input.iam);
    const apiKey = replace ? key(input.apiKey) : input.clearKey ? undefined : cfg.apiKey;
    const prefs = preferences({ delay: cfg.delay, useHotwords: cfg.useHotwords, ...input });
    if (prefs.enabled && !(this.#override ?? apiKey)) throw new Fault('speech_not_configured', 409);
    this.checkWords(prefs.hotwords);
    const secrets = [apiKey];
    if (replace && apiKey && [this.#shared?.accessKey, this.#shared?.secretKey].includes(apiKey)) throw invalid();
    if (iam?.source === 'dedicated' && iam.auth) {
      if (iam.auth.accessKey === apiKey || iam.auth.secretKey === apiKey) throw invalid();
      secrets.push(iam.auth.accessKey, iam.auth.secretKey);
    }
    const project = iam && iam.source !== 'off' ? iam.project : this.#project;
    if ([...prefs.hotwords, project].some(word => secrets.some(k => k && word.includes(k)))) throw invalid();
    const next = { ...prefs, apiKey, iam, version: 1 as const };
    persist(this.#path, next);
    this.#config = next;
    this.#revision = revision();
    return !prefs.enabled || cfg.apiKey !== apiKey;
  }
  // Separate from settings and status. Never return billing credentials.
  syncKey(peer: Peer) {
    if (!peer.manage || peer.id === administrator.id) throw new Fault('device_admin_required', 403);
    const { apiKey } = this.session({ kind: 'start', useHotwords: false });
    return { apiKey, revision: this.#revision };
  }
  session(body: unknown) {
    const cfg = this.current;
    const apiKey = this.#override ?? cfg.apiKey;
    if (!apiKey) throw new Fault('speech_not_configured', 409);
    if (!cfg.enabled) throw new Fault('speech_disabled', 409);
    fields(body, ['kind', 'hotwords', 'projectHotwords', 'useHotwords']);
    if (body.kind !== 'start' || (body.useHotwords !== undefined && typeof body.useHotwords !== 'boolean'))
      throw invalid();
    const keywords =
      cfg.useHotwords && body.useHotwords !== false
        ? hotwords(body.projectHotwords ?? [], cfg.hotwords, body.hotwords ?? [])
        : [];
    this.checkWords(keywords);
    return { apiKey, hints: { delay: cfg.delay, keywords } };
  }
}
