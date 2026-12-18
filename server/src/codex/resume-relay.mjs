// Private stdio ↔ Unix socket transport. No tool implementation lives here.
// The host injects these settings into this MCP process only, never its argv.
import { connect } from 'node:net';
const socket = connect(process.env.BOTMELD_PIPE);
socket.on('error', () => process.exit(1));
socket.on('close', () => process.exit());
socket.write(JSON.stringify({ pid: process.pid, nonce: process.env.BOTMELD_ONCE }) + '\n');
delete process.env.BOTMELD_ONCE;
delete process.env.BOTMELD_PIPE;
process.stdin.pipe(socket).pipe(process.stdout);
