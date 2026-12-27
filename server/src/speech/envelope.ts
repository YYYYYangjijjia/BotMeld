import { constants, createCipheriv, createPublicKey, publicEncrypt, randomBytes } from 'node:crypto';
import { Fault } from '../common.ts';

// iOS exports PKCS#1. Android and Electron export SPKI. Canonicalize before
// pinning, and accept only public encodings, never a private key or certificate.
export function speechRecipient(header: unknown) {
  if (typeof header !== 'string' || !/^[A-Za-z0-9+/]{340,440}={0,2}$/.test(header))
    throw new Fault('speech_key_mismatch', 409);
  const bytes = Buffer.from(header, 'base64');
  try {
    const type = bytes.length === 270 ? 'pkcs1' : 'spki';
    const key = createPublicKey({ key: bytes, format: 'der', type });
    const spki = key.export({ format: 'der', type: 'spki' });
    // A DER RSA SubjectPublicKeyInfo embeds the complete PKCS#1 public key
    // at its end. Node 24 cannot always re-export imported PKCS#1 directly.
    const canonical = type === 'pkcs1' ? spki.subarray(-270) : spki;
    if (key.asymmetricKeyType === 'rsa' && key.asymmetricKeyDetails?.modulusLength === 2048 &&
        key.asymmetricKeyDetails.publicExponent === 65537n && bytes.equals(canonical))
      return { key, pin: spki.toString('base64') };
  } catch { /* Reject malformed encodings without echoing input. */ }
  throw new Fault('speech_key_mismatch', 409);
}

export function sealSpeech(key: ReturnType<typeof speechRecipient>['key'], deviceId: string,
  { apiKey, revision }: {apiKey: string; revision: string}) {
  const secret = randomBytes(32);
  try {
    const wrapped = publicEncrypt({key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256'}, secret);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm',secret,iv);
    cipher.setAAD(Buffer.from('botmeld-speech-v1:' + deviceId + ':' + revision));
    const body = Buffer.concat([cipher.update(apiKey, 'utf8'), cipher.final()]);
    const box = [wrapped, iv, body, cipher.getAuthTag()].map(part => part.toString('base64')).join('.');
    return {revision, box};
  } finally {
    secret.fill(0);
  }
}
