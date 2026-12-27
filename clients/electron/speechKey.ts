import { constants, createDecipheriv, createPublicKey, generateKeyPair, privateDecrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { speechKeyValid } from './speech.ts';

export type SealedSpeech = { revision: string; box: string };

export async function newSpeechIdentity() {
  const { privateKey } = await promisify(generateKeyPair)('rsa', { modulusLength: 2048 });
  return privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
}

export function speechPublicKey(identity: string) {
  return createPublicKey(identity).export({ format:'der', type:'spki' }).toString('base64');
}

export function validSpeechBox(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 1200) return false;
  const parts = value.split('.');
  return parts.length === 4 && parts.every((part,i) => {
    const bytes = Buffer.from(part, 'base64');
    return bytes.toString('base64') === part &&
      (i === 2 ? bytes.length >= 8 && bytes.length <= 512 : bytes.length === [256,12,0,16][i]);
  });
}

// Decrypt only for the fixed provider connection, never for the renderer.
export function openSpeechKey(identity: string, device: string, envelope: SealedSpeech) {
  if (!validSpeechBox(envelope.box)) throw Error('speech_key_mismatch');
  const [wrapped, iv, body, tag] = envelope.box.split('.').map(part => Buffer.from(part,'base64'));
  let key: Buffer | undefined;
  try {
    key = privateDecrypt({ key: identity, oaepHash: 'sha256', padding: constants.RSA_PKCS1_OAEP_PADDING }, wrapped);
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from('botmeld-speech-v1:' + device + ':' + envelope.revision));
    decipher.setAuthTag(tag);
    const value = Buffer.concat([decipher.update(body),decipher.final()]).toString();
    if (!speechKeyValid(value)) throw Error('speech_key_mismatch');
    return value;
  } catch {
    throw Error('speech_key_mismatch');
  } finally {
    key?.fill(0);
  }
}
