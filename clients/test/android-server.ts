// Private pipe to the JVM fixture. No credentials go into arguments or test reports.
import { test } from 'node:test';
import { createServer } from 'node:tls';
import { connect } from 'node:net';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { connected, request } from '../../server/test/connected.ts';

test('Android loopback TLS endpoint', async t => {
  const s = await connected(t);
  t.after(() => s.server.close());
  s.w.register('alice','Alice');
  const cert = process.argv[2];
  const key = execFileSync('openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1','-keyout','-','-out',cert],
    {stdio:['ignore','pipe','ignore']});
  const sockets = new Set<import('node:tls').TLSSocket>();
  const tls = createServer({key, cert:readFileSync(cert)}, socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    const upstream = connect(s.server.port,'127.0.0.1');
    socket.on('error', () => upstream.destroy());
    upstream.on('error', () => socket.destroy());
    socket.pipe(upstream).pipe(socket);
  });
  tls.listen(0,'127.0.0.1');
  await once(tls,'listening');
  t.after(() => { tls.close(); });
  const address = tls.address();
  if (!address || typeof address === 'string') throw Error('expected loopback');
  const input = createInterface({input:process.stdin});
  process.stdout.write(JSON.stringify({...await s.invite(), name:'Android', origin:'https://127.0.0.1:'+address.port})+'\n');
  for await (const kind of input) {
    const device = s.app.devices.list().find(d => d.platform === 'android');
    if (!device) throw Error('expected Android pairing');
    if (kind === 'drop') for (const socket of sockets) socket.destroy();
    else if (kind === 'permission') await request(s.admin,'/devices',{kind,deviceId:device.id,level:'manager',revision:0});
    else if (kind === 'revoke') await request(s.admin,'/devices',{kind,deviceId:device.id});
    else throw Error('unexpected command');
  }
});
