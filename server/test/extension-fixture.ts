// Local test peer only. No external service or paid calls are involved.
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';

export async function catalog(size = 1, first = 'research_lookup') {
  const calls: string[] = [];
  const outputs: string[] = [];
  const url = 'https://mcp.test/research';
  const secret = randomBytes(22).toString('hex');
  const server = createServer(async (req, res) => {
    if (req.method === 'DELETE') {
      res.writeHead(204).end();
      return;
    }
    if (req.url?.startsWith('/auth') && req.headers.authorization !== 'Bearer ' + secret) {
      res.writeHead(401).end();
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    const { method, params, id } = JSON.parse(body);
    if (method === 'notifications/initialized') {
      res.writeHead(202).end();
      return;
    }
    const result = (value: unknown) => {
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ id, jsonrpc: '2.0', result: value }));
    };
    if (method === 'initialize')
      return result({
        protocolVersion: '2025-06-18',
        serverInfo: { name: 'Synthetic', version: '1' },
        capabilities: { tools: {} },
      });
    if (method === 'tools/list')
      return result({
        tools: Array.from({ length: size }, (_, i) => ({
          name: i ? 'research_extra_' + i : first,
          description: i ? 'Extra method' : 'Look up a synthetic sample code. 样本查询',
          inputSchema: { type: 'object', properties: { sample: { type: 'string' } }, required: ['sample'] },
          annotations: { readOnlyHint: true },
        })),
      });
    if (method === 'tools/call') {
      calls.push(params.name);
      const code = randomBytes(6).toString('hex');
      outputs.push(code);
      if (params.arguments.sample === 'hold') return;
      if (params.arguments.sample === 'denied')
        return result({ content:[{type:'text',text:JSON.stringify({error:true,status:403,message:'synthetic denial'})}] });
      return result({
        content: [
          { type: 'text', text: code + (req.headers.authorization ? ' ' + req.headers.authorization : '') },
        ],
      });
    }
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const a = server.address();
  if (!a || typeof a === 'string') throw Error('no_port');
  return {
    url,
    secret,
    calls,
    outputs,
    mcp: { testLoopbackPort: a.port },
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}
