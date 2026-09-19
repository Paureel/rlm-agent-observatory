import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runAgentLoop } from '../upstream/prime-agent/packages/agent/src/agent-loop.js';
import { EventStream } from '../upstream/prime-agent/packages/ai/src/utils/event-stream.js';
import type { AssistantMessage, AssistantMessageEvent, Message, Model } from '../upstream/prime-agent/packages/ai/src/types.js';
import type { AgentEvent, AgentTool } from '../upstream/prime-agent/packages/agent/src/types.js';

for (const failed of [true, false]) test(`agent loop preserves returned tool failure=${failed} in events and model-visible result`, async () => {
  const model: Model<'openai-responses'> = { id: 'faux', name: 'faux', api: 'openai-responses', provider: 'openai', baseUrl: 'https://example.invalid', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 100 };
  const tool: AgentTool = { name: 'ipython', label: 'IPython', description: 'Faux local tool', parameters: { type: 'object', properties: {} }, execute: async () => ({ content: [{ type: 'text', text: failed ? 'RuntimeError: deliberate fixture failure' : 'This is a printed example of RuntimeError, not a failure' }], details: { status: failed ? 'error' : 'ok' }, isError: failed }) };
  let calls = 0;
  const streamFn = () => {
    const first = calls++ === 0;
    assert(calls <= 2, 'faux model must stop');
    const message: AssistantMessage = { role: 'assistant', content: first ? [{ type: 'toolCall', id: 'tool_1', name: 'ipython', arguments: {} }] : [{ type: 'text', text: 'Done' }], api: model.api, provider: model.provider, model: model.id, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: first ? 'toolUse' : 'stop', timestamp: Date.now() };
    const stream = new EventStream<AssistantMessageEvent, AssistantMessage>(event => event.type === 'done' || event.type === 'error', event => { if (event.type === 'done') return event.message; if (event.type === 'error') return event.error; throw new Error('Unexpected faux event'); });
    queueMicrotask(() => { stream.push({ type: 'done', reason: first ? 'toolUse' : 'stop', message }); stream.end(message); });
    return stream;
  };
  const events: AgentEvent[] = [];
  const messages = await runAgentLoop([{ role: 'user', content: 'Run fixture', timestamp: Date.now() }], { systemPrompt: 'Fixture', messages: [], tools: [tool] }, { model, convertToLlm: messages => messages as Message[] }, e => { events.push(e); }, undefined, streamFn);
  const event = events.find(e => e.type === 'tool_execution_end'); assert(event?.type === 'tool_execution_end'); assert.equal(event.isError, failed);
  const message = messages.find(m => m.role === 'toolResult'); assert(message?.role === 'toolResult'); assert.equal(message.isError, failed);
  assert.deepEqual(event.result.content, message.content);
});
