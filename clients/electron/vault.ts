import { safeStorage } from 'electron';
import { writeFileSync, readFileSync, existsSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { Credential, Vault } from './link.ts';

// On systems without a usable keyring, fall back to memory, never to
// Chromium's basic_text backend. The pairing screen discloses this mode.
export class LocalVault implements Vault {
  readonly persistent =
    safeStorage.isEncryptionAvailable() &&
    (process.platform !== 'linux' ||
      ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(
        safeStorage.getSelectedStorageBackend(),
      ));
  private dir: string;
  private session: Credential | null = null;
  private text = '';
  constructor(dir: string) {
    this.dir = dir;
  }
  private readValue(key: string) {
    const file = join(this.dir, key);
    if (!existsSync(file)) return null;
    if (!this.persistent) throw new Error('keyring_unavailable');
    try {
      return safeStorage.decryptString(readFileSync(file));
    } catch {
      throw new Error('keyring_unavailable');
    }
  }
  private writeValue(key: string, text: string) {
    if (!this.persistent) return;
    const file = join(this.dir, key);
    try {
      const encrypted = safeStorage.encryptString(text);
      writeFileSync(file + '.new', encrypted, { mode: 0o600 });
      renameSync(file + '.new', file);
    } catch {
      throw new Error('keyring_write_failed');
    }
  }
  read() {
    if (this.session) return this.session;
    const raw = this.readValue('connection.bin');
    if (!raw) return null;
    try {
      this.session = JSON.parse(raw) as Credential;
      return this.session;
    } catch {
      throw new Error('keyring_unavailable');
    }
  }
  write(credential: Credential) {
    this.writeValue('connection.bin', JSON.stringify(credential));
    this.session = credential;
  }
  forget() {
    this.session = null;
    this.text = '';
    for (const key of ['drafts.bin', 'drafts.bin.new', 'connection.bin', 'connection.bin.new']) {
      const file = join(this.dir, key);
      if (existsSync(file)) unlinkSync(file);
    }
  }
  drafts(value?: string) {
    if (value !== undefined) {
      this.writeValue('drafts.bin', value);
      this.text = value;
    } else if (this.persistent) this.text = this.readValue('drafts.bin') ?? '';
    return this.text;
  }
}
