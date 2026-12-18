// Run from an isolated copy of the pinned T3 package. No Effect dependency in BotMeld.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdtempSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { localCodex } from '../src/codex/host.ts';
import { askTool } from '../src/codex/requests.ts';

const fromStage = createRequire(join(process.cwd(), 'package.json'));
const load = (name) => import(pathToFileURL(fromStage.resolve(name)).href);
const Schema = await load('effect/Schema');
const generated = await load('./src/_generated/schema.gen.ts');
const encoded = Schema.encodeSync(generated.V2ThreadStartParams)({
  ephemeral: true,
  dynamicTools: [askTool],
});
console.log('typed thread/start preserves dynamicTools:', !!encoded.dynamicTools?.length);
if (!process.argv.includes('--live')) process.exit(0);

const Effect = await load('effect/Effect');
const { ChildProcess, ChildProcessSpawner } = await load('effect/process');
const NodeServices = await load('@effect/platform-node/NodeServices');
const Client = await load('./src/client.ts');
const cwd = mkdtempSync(join(tmpdir(), 'botmeld-compare-'));
const launch = localCodex(cwd);
const raw = process.argv.includes('--raw');
const marker = randomBytes(8).toString('hex');
let called = false,
  matched = false,
  ended = false,
  delta = false;
const work = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const handle = yield* spawner.spawn(
    ChildProcess.make(launch.bin, launch.args, { cwd, env: launch.env, extendEnv: false, shell: false }),
  );
  yield* Effect.gen(function* () {
    const client = yield* Client.CodexAppServerClient;
    yield* client.handleServerNotification('turn/completed', () =>
      Effect.sync(() => {
        ended = true;
      }),
    );
    yield* client.handleServerNotification('item/agentMessage/delta', () =>
      Effect.sync(() => {
        delta = true;
      }),
    );
    yield* client.handleServerNotification('item/completed', ({ item }) =>
      Effect.sync(() => {
        if (item.type === 'agentMessage' && item.phase !== 'commentary')
          matched = item.text.trim() === marker;
      }),
    );
    yield* client.handleServerRequest('item/tool/call', (p) =>
      Effect.sync(() => {
        called = p.tool === askTool.name;
        return { success: called, contentItems: [{ type: 'inputText', text: called ? marker : '' }] };
      }),
    );
    yield* client.request('initialize', {
      clientInfo: { name: 'botmeld_probe', title: 'BotMeld', version: '0.1' },
      capabilities: { experimentalApi: true, optOutNotificationMethods: null },
    });
    yield* client.notify('initialized', undefined);
    const account = yield* client.request('account/read', { refreshToken: false });
    const models = yield* client.request('model/list', {});
    const limits = yield* client.request('account/rateLimits/read', {});
    console.log({ signedIn: !!account.account, models: models.data.length, limits: !!limits.rateLimits });
    const { thread } = yield* (raw ? client.raw : client).request('thread/start', {
      cwd,
      sandbox: 'read-only',
      approvalPolicy: 'never',
      ephemeral: true,
      dynamicTools: [askTool],
      developerInstructions:
        'Isolated test. Only call botmeld_ask, no shell, files or other tools. If unavailable, say unavailable.',
    });
    yield* client.request('turn/start', {
      threadId: thread.id,
      effort: 'low',
      input: [
        {
          type: 'text',
          text: 'Use botmeld_ask once to ask Marker? with no options. Print only its exact response.',
        },
      ],
    });
    for (let i = 0; !ended && i < 400; i++) yield* Effect.sleep(100);
  }).pipe(Effect.provide(Client.layerChildProcess(handle)));
});
try {
  const result = await Effect.runPromiseExit(
    work.pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.timeout(55000)),
  );
  console.log({ raw, exit: result._tag, ended, delta, called, matched });
  if (result._tag === 'Failure' || !ended || !delta || (raw && (!called || !matched))) process.exitCode = 1;
} finally {
  rmdirSync(cwd);
}
