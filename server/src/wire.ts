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
export type Dict = Record<string, unknown>;
export function record(value: unknown): value is Dict {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
