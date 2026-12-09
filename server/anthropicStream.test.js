// The streamed reader: a tool call cut off by max_tokens is flagged, keeps
// its unfinished JSON for rescue, and the stop reason comes back — so no
// caller ever runs a tool on an empty input by mistake.
const test = require('node:test');
const assert = require('node:assert');

process.env.AIQS_DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'aiqs-stream-'));
process.env.ANTHROPIC_API_KEY = 'test-key';
const client = require('./anthropicClient');

function sse(events) {
  const body = events.map((e) => 'event: ' + e.type + '\ndata: ' + JSON.stringify(e) + '\n\n').join('');
  return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(body)); c.close(); } }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}
const realFetch = global.fetch;
test.after(() => { global.fetch = realFetch; });

const start = { type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 1 } } };
const toolStart = (idx) => ({ type: 'content_block_start', index: idx, content_block: { type: 'tool_use', id: 'tu_1', name: 'price_small_job', input: {} } });
const json = (idx, s) => ({ type: 'content_block_delta', index: idx, delta: { type: 'input_json_delta', partial_json: s } });

test('a tool call cut off by max_tokens is flagged with its unfinished JSON and the stop reason', async () => {
  global.fetch = async () => sse([
    start,
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Pricing it.' } },
    { type: 'content_block_stop', index: 0 },
    toolStart(1), json(1, '{"description": "New build house, 110 m2, ASHP, MV'),
    { type: 'content_block_stop', index: 1 },
    { type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 4000 } },
    { type: 'message_stop' },
  ]);
  const r = await client.callModel({ messages: [{ role: 'user', content: 'x' }], tools: [{ name: 'price_small_job', input_schema: { type: 'object' } }], stream: true, maxTokens: 4000 });
  assert.equal(r.ok, true);
  assert.equal(r.stopReason, 'max_tokens');
  const tu = r.toolUse[0];
  assert.equal(tu.truncated, true);
  assert.deepEqual(tu.input, {});
  assert.ok(tu.partialJson.startsWith('{"description": "New build'));
  assert.equal(r.text, 'Pricing it.');
});

test('a finished tool call is not flagged and reports tool_use', async () => {
  global.fetch = async () => sse([
    start, toolStart(0), json(0, '{"description": "Patio, '), json(0, '20 m2"}'),
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 30 } },
    { type: 'message_stop' },
  ]);
  const r = await client.callModel({ messages: [{ role: 'user', content: 'x' }], tools: [{ name: 'price_small_job', input_schema: { type: 'object' } }], stream: true });
  assert.equal(r.stopReason, 'tool_use');
  assert.equal(r.toolUse[0].truncated, undefined);
  assert.deepEqual(r.toolUse[0].input, { description: 'Patio, 20 m2' });
  assert.deepEqual(r.json, { description: 'Patio, 20 m2' });
});
