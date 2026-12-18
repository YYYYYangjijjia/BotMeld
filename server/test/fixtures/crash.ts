// End only this throwaway server process, bypassing the normal shutdown path.
import { Store } from '../../src/store.ts';
import { Runtime, workspaceKey } from '../../src/runtime.ts';
import { fixture, until } from '../util.ts';

const opts = { launch: fixture };
const store = new Store(process.argv[2]!, workspaceKey(opts));
const app = new Runtime(store, opts);
await app.command({ kind: 'send', id: 'first', sessionId: 'a', text: 'ask' });
await until(() => app.snapshot().sessions[0]?.active?.questions.length);
await app.command({ kind: 'queue', id: 'queued', sessionId: 'a', text: 'next' });
process.exit(31);
