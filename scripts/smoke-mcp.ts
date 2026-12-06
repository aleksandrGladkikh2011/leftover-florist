import 'dotenv/config';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const url = process.env.YOOKASSA_MCP_URL ?? 'https://mcp.yookassa.ru/hackathon';
const token = process.env.YOOKASSA_MCP_TOKEN;
if (!token) throw new Error('Нет YOOKASSA_MCP_TOKEN в .env');

const client = new Client({ name: 'leftover-florist-smoke', version: '0.1.0' });
const transport = new StreamableHTTPClientTransport(new URL(url), {
  requestInit: { headers: { Authorization: `Bearer ${token}` } },
});
await client.connect(transport);

const { tools } = await client.listTools();
console.log('Инструменты:', tools.map((t) => t.name).join(', '));
for (const name of ['get_payments', 'get_payment']) {
  console.log(name, 'schema:', JSON.stringify(tools.find((t) => t.name === name)?.inputSchema));
}

if (process.argv.includes('--pay')) {
  const res = await client.callTool({
    name: 'create_payment',
    arguments: { amount: { value: '10.00', currency: 'RUB' }, description: 'Проверка MCP · leftover-florist' },
  });
  console.log('create_payment:', JSON.stringify(res, null, 2));
}

const list = await client.callTool({ name: 'get_payments', arguments: { limit: 3 } });
console.log('get_payments_list:', JSON.stringify(list, null, 2).slice(0, 2000));
await client.close();
