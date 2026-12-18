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
import { Fault, type Dict } from '../common.ts';
import { administrator, type Peer } from '../devices.ts';
import { fields } from '../work/model.ts';

type Preferences = {
  enabled: boolean;
  hotwords: string[];
  delay: 'medium' | 'high';
  useHotwords: boolean;
};
type Stored = Preferences & { version: 1; apiKey?: string };
export type SpeechStatus = Preferences & {
  configured: boolean;
  source: 'none' | 'env' | 'file';
  revision: string;
  manage: boolean;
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
    fields(data, ['version', 'apiKey', 'enabled', 'delay', 'useHotwords', 'hotwords']);
    if (data.version !== 1) throw invalid();
    return {
      version: 1,
      ...preferences(data),
      apiKey: data.apiKey === undefined ? undefined : key(data.apiKey),
    };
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
      writeFileSync(fd, JSON.stringify(config));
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
  #config?: Stored;
  #revision = revision();
  constructor(dir?: string, apiKey?: string) {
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
  status(peer: Peer): SpeechStatus {
    const { enabled, delay, useHotwords, hotwords, apiKey } = this.current;
    const source = this.#override ? 'env' : apiKey ? 'file' : 'none';
    this.checkWords(hotwords);
    return {
      enabled: enabled && source !== 'none',
      delay,
      useHotwords,
      hotwords: [...hotwords],
      configured: source !== 'none',
      source,
      revision: this.#revision,
      manage: peer.manage,
    };
  }
  checkWords(words: string[]) {
    const keys = [this.#override, this.current.apiKey];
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
    const apiKey = replace ? key(input.apiKey) : input.clearKey ? undefined : cfg.apiKey;
    const prefs = preferences({ delay: cfg.delay, useHotwords: cfg.useHotwords, ...input });
    if (prefs.enabled && !(this.#override ?? apiKey)) throw new Fault('speech_not_configured', 409);
    if (
      prefs.hotwords.some((word) => [this.#override, apiKey, cfg.apiKey].some((k) => k && word.includes(k)))
    )
      throw invalid();
    const next = { ...prefs, apiKey, version: 1 as const };
    persist(this.#path, next);
    this.#config = next;
    this.#revision = revision();
    return !prefs.enabled || cfg.apiKey !== apiKey;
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
