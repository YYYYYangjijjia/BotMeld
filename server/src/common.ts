import { createHash } from 'node:crypto';

// Leave room for the live database, journals and normal work on this volume.
// A deployment's disk maintenance reserve is independent of the upload quota.
export function hasStorageRoom(available: number, writeBytes = 0) {
  return available - writeBytes >= 256 * 1024 * 1024;
}

export function digest(input: unknown) {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}

// Errors crossing the local API carry stable codes, never native stderr or RPC payloads.
export class Fault extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, status = 502) {
    super(code);
    this.code = code;
    this.status = status;
  }
}
export function codeOf(error: unknown): string {
  return error instanceof Fault ? error.code : 'internal_error';
}

export type Dict = Record<string, unknown>;
export function record(value: unknown): value is Dict {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
export function object(value: unknown): Dict {
  if (!record(value)) throw new Fault('invalid_engine_payload');
  return value;
}
export function string(value: unknown): string {
  if (typeof value !== 'string' || !value) throw new Fault('invalid_engine_payload');
  return value;
}
export function inputText(value: unknown, max = 128_000): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0')) {
    throw new Fault('invalid_text', 400);
  }
  return value;
}
export function safeId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(value)) throw new Fault('invalid_id', 400);
  return value;
}
export const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
