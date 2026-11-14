import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { AgentConnection } from '../src/connection';

test('acknowledges failed events and stops before a running event', async () => {
  const entries = new Map<string, unknown>([
    ['sequence:agent', 4],
    ['queue:agent:000000000001', { cursor: 1, envelope: { id: 'failed', kind: 'event' } }],
    ['queue:agent:000000000002', { cursor: 2, envelope: { id: 'running', kind: 'event' } }],
    ['queue:agent:000000000003', { cursor: 3, envelope: { id: 'completed', kind: 'event' } }],
    ['queue:agent:000000000004', { cursor: 4, envelope: { id: 'receipt', kind: 'receipt' } }],
    ['event:failed', { id: 'failed', status: 'failed' }],
    ['event:running', { id: 'running', status: 'running' }],
    ['event:completed', { id: 'completed', status: 'completed' }],
  ]);
  const storage = {
    get: async (key: string) => entries.get(key),
    put: async (key: string, value: unknown) => entries.set(key, value),
    delete: async (key: string) => entries.delete(key),
    list: async ({ prefix }: { prefix: string }) => new Map([...entries].filter(([key]) => key.startsWith(prefix))),
  };
  const notices: unknown[] = [];
  const broker = new AgentConnection({
    storage: { ...storage, transaction: (run: (tx: typeof storage) => unknown) => run(storage) },
    getWebSockets: () => [{
      deserializeAttachment: () => ({ kind: 'agent' }),
      send: (message: string) => notices.push(JSON.parse(message)),
    }],
  } as unknown as DurableObjectState);
  const request = (operation: string, body: Record<string, unknown>) => broker.fetch(new Request('https://local/', {
    method: 'POST', headers: { 'x-operation': operation }, body: JSON.stringify(body),
  }));
  const ack = async () => (await request('ack', { direction: 'agent', cursor: 4, deferBlocked: true })).json();

  assert.deepEqual(await ack(), {
    ok: true, acknowledgedCursor: 1, blockedBy: { eventId: 'running', cursor: 2, status: 'running' },
  });
  assert.equal((await (await request('event-start', { id: 'failed' })).json() as { status: string }).status, 'failed');
  await ack();
  assert.deepEqual(notices, [{ type: 'inbox-acked', cursor: 1 }]);
  assert.equal(entries.has('queue:agent:000000000004'), true);

  entries.set('event:running', { id: 'running', status: 'failed' });
  assert.deepEqual(await ack(), { ok: true, acknowledgedCursor: 4 });
  assert.deepEqual([...entries.keys()].filter((key) => key.startsWith('queue:')), []);
});
