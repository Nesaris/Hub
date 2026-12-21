import test from 'node:test';
import assert from 'node:assert/strict';
import { IaServices } from '../server/ia-services.js';

const tool = { type: 'function', function: { name: 'montrer_trafic' } };
const call = { function: { name: tool.function.name, arguments: { suspects: true } } };
const body = { messages: [{ role: 'user', content: 'Show traffic' }], tools: [tool], tool_protocol: 'json-v1' };
function service(chat, kind = 'openai') {
  const instance = Object.create(IaServices.prototype);
  instance.ai = { chat };
  instance.resoudre = async () => ({ connexion: { kind, id: 'test', name: 'test' }, modele: 'test' });
  return b => instance.appel({ name: 'test' }, b, { outils: true });
}

test('text provider receives tools and results on successive turns', async () => {
  const ask = service(async req => {
    assert.match(req.system, /montrer_trafic/);
    if (req.messages.length === 1) return { text: JSON.stringify({ tool_calls: [call] }) };
    assert.deepEqual(JSON.parse(req.messages[1].content).tool_calls, [call]);
    assert.equal(JSON.parse(req.messages[2].content).data, '1 destination');
    return { text: 'Done' };
  });
  const r = await ask(body);
  assert.deepEqual(r.toolCalls, [call]);
  const answer = await ask({ ...body, messages: [...body.messages, { role: 'assistant', tool_calls: r.toolCalls }, { role: 'tool', tool_name: tool.function.name, content: '1 destination' }] });
  assert.equal(answer.text, 'Done');
});

test('text protocol requires opt-in and rejects unlisted tools', async () => {
  const ask = service(async () => ({ text: '{"tool_calls":[{"function":{"name":"other","arguments":{}}}]}' }));
  await assert.rejects(ask(body), /Invalid tool/);
  assert.equal((await ask({ ...body, tool_protocol: undefined })).toolCalls, undefined);
});

test('retry only when Ollama explicitly rejects tools', async () => {
  const ask = service(async req => {
    if (req.tools) throw new Error('model does not support tools');
    return { text: JSON.stringify({ tool_calls: [call] }) };
  }, 'ollama');
  assert.deepEqual((await ask(body)).toolCalls, [call]);
  await assert.rejects(service(async () => { throw new Error('timeout'); }, 'ollama')(body), /timeout/);
});
