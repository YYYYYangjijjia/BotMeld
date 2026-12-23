import type { TestContext } from 'node:test';
import { randomBytes } from 'node:crypto';
import { team } from './team.ts';
import { listen } from '../src/http.ts';
import { Client } from '../scripts/client.ts';
import { Fault } from '../src/common.ts';
import type { Target } from '../src/monitors/probes.ts';
import type { NativeProvider } from '../src/native/provider.ts';
import type { Device } from '../src/devices.ts';
export async function request<T>(c: Client, path: string, data?: unknown, publicRoute = false) {
  const response = await fetch(c.root + path, {
    method: data ? 'POST' : 'GET',
    headers: { ...(publicRoute ? {} : c.headers), 'Content-Type': 'application/json' },
    body: data ? JSON.stringify(data) : undefined,
  });
  const result = (await response.json()) as T;
  if (!response.ok) throw new Fault((result as { error: string }).error, response.status);
  return result;
}
export async function connected(
  t: TestContext,
  clock = Date.now,
  monitorTargets: Target[] = [],
  nativeProviders?: NativeProvider[],
  engines?: Pick<NonNullable<Parameters<typeof team>[1]>, 'launch' | 'harness' | 'chatEngines' | 'extensions' | 'jobs' | 'projectCommandReviewer'>,
  folders?: Parameters<typeof listen>[1]['folders'],
) {
  const suite = team(t, { clock, monitorTargets, nativeProviders, ...engines });
  const token = randomBytes(32).toString('hex');
  const server = await listen(suite.app, { token, folders });
  const admin = new Client(server.port, token);
  const invite = (c = admin, manage = false) =>
    request<{ inviteId: string; instanceId: string; code: string; protocol: number }>(c, '/devices', {
      kind: 'invite',
      manage,
    });
  const pair = async (platform: string, manage = false, c = admin) => {
    const { inviteId, instanceId, protocol, code } = await invite(c, manage);
    const result = await request<{ token: string; device: Device }>(
      c,
      '/pair',
      { instanceId, inviteId, protocol, code, platform, name: 'same name' },
      true,
    );
    return { id: result.device.id, c: new Client(server.port, result.token) };
  };
  return { ...suite, server, admin, pair, invite };
}
