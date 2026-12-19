import { record } from './common.ts';

export const tikHubPlatform = (url: string) =>
  /^https:\/\/mcp\.tikhub\.io\/(xiaohongshu|weibo|twitter)\/mcp$/.exec(url)?.[1];

export type Problem =
  | 'auth'
  | 'denied'
  | 'quota'
  | 'limited'
  | 'request'
  | 'upstream'
  | 'invalid'
  | 'unknown';
export function problem(code: number): Problem {
  if (code === 401) return 'auth';
  if (code === 403) return 'denied';
  if (code === 402) return 'quota';
  if (code === 429) return 'limited';
  return code >= 500 ? 'upstream' : 'request';
}

export type Outcome = { problem?: Problem; httpStatus?: number; empty?: boolean };
// Only interpret a documented top-level envelope. Social content, nested records,
// command output and snippets containing an HTTP error are not service signals.
export function outcome(url: string, raw: unknown, isError: boolean): Outcome {
  const tik = tikHubPlatform(url);
  let body = raw;
  if (typeof raw === 'string' && raw.trimStart().startsWith('{')) {
    try {
      body = JSON.parse(raw);
    } catch {
      /* A tool can also return plain text. */
    }
  }
  if (record(body)) {
    const wrapped =
      !!body.error && (typeof body.error === 'string' || record(body.error) || body.error === true);
    const status = body.status ?? (tik ? body.code : undefined);
    if (
      (tik || wrapped || isError) &&
      (typeof status === 'number' || typeof status === 'string') &&
      /^[45]\d\d$/.test(String(status))
    ) {
      return { problem: problem(Number(status)), httpStatus: Number(status) };
    }
    if (
      tik &&
      (wrapped || body.success === false || (body.code != null && !['0', '200'].includes(String(body.code))))
    )
      return { problem: 'upstream' };
    if (tik && !isError && 'data' in body) {
      const data = body.data;
      if (
        data == null ||
        (Array.isArray(data) && !data.length) ||
        (record(data) && Array.isArray(data.trends) && !data.trends.length)
      )
        return { empty: true };
    }
  }
  return isError ? { problem: 'upstream' } : {};
}

export const callHelp =
  'tool_call requires exactly {toolId:string, version:integer, key:string, arguments:object}. Copy toolId and numeric version from tool_search or tool_info. Choose a unique short ASCII key per operation, e.g. lookup_1. Pass {} for no arguments. Never retry uncertain calls.';
