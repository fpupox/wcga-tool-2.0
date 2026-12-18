import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildChatPayload,
  isFreeOpenRouterModel,
  isOpenRouterUrl,
  messageContentText,
  requestChatCompletion,
} from '../src/llm-http.js';

function jsonResponse(status, body, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    async text() { return JSON.stringify(body); },
  };
}

function textResponse(status, text, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    async text() { return text; },
  };
}

test('OpenRouter URL and free-model detection', () => {
  assert.equal(isOpenRouterUrl('https://openrouter.ai/api/v1'), true);
  assert.equal(isOpenRouterUrl('https://openrouter.ai/api/v1/chat/completions'), true);
  assert.equal(isOpenRouterUrl('https://api.openai.com/v1'), false);
  assert.equal(isOpenRouterUrl(''), false);
  assert.equal(isFreeOpenRouterModel('openrouter/free'), true);
  assert.equal(isFreeOpenRouterModel('nvidia/nemotron-3.5-super-vl:free'), true);
  assert.equal(isFreeOpenRouterModel('anthropic/claude-sonnet-4'), false);
});

test('buildChatPayload disables reasoning only when requested', () => {
  const payload = buildChatPayload({
    model: 'openrouter/free',
    messages: [{ role: 'user', content: 'hi' }],
    maxTokens: 123,
    jsonMode: true,
    disableReasoning: true,
  });
  assert.equal(payload.max_tokens, 123);
  assert.deepEqual(payload.response_format, { type: 'json_object' });
  assert.deepEqual(payload.reasoning, { enabled: false });
});

test('OpenRouter free requests add headers and reasoning disabled', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options, body: JSON.parse(options.body) });
    return jsonResponse(200, {
      choices: [{ message: { content: '{"summary":"ok","patches":[]}' }, finish_reason: 'stop' }],
    });
  };
  const result = await requestChatCompletion({
    baseUrl: 'https://openrouter.ai/api/v1',
    apiKey: 'sk-or-test',
    model: 'openrouter/free',
    messages: [{ role: 'user', content: 'Return JSON.' }],
    fetchImpl,
    sleepImpl: async () => {},
  });
  assert.equal(result, '{"summary":"ok","patches":[]}');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(calls[0].options.headers.authorization, 'Bearer sk-or-test');
  assert.ok(calls[0].options.headers['HTTP-Referer']);
  assert.equal(calls[0].options.headers['X-Title'], 'WCAG Tool');
  assert.deepEqual(calls[0].body.reasoning, { enabled: false });
  assert.deepEqual(calls[0].body.response_format, { type: 'json_object' });
});

test('OpenRouter free retries 429 and empty-content responses', async () => {
  const calls = [];
  const waits = [];
  const responses = [
    () => textResponse(429, '{"error":{"message":"rate limited"}}', { 'retry-after': '1' }),
    () => jsonResponse(200, { choices: [{ message: { content: '' }, finish_reason: 'length' }] }),
    () => jsonResponse(200, { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }),
  ];
  const result = await requestChatCompletion({
    baseUrl: 'https://openrouter.ai/api/v1',
    apiKey: 'sk-or-test',
    model: 'openrouter/free',
    messages: [{ role: 'user', content: 'Reply OK' }],
    jsonMode: false,
    fetchImpl: async (url, options) => {
      calls.push(JSON.parse(options.body));
      return responses[calls.length - 1]();
    },
    sleepImpl: async (ms) => { waits.push(ms); },
  });
  assert.equal(result, 'ok');
  assert.equal(calls.length, 3);
  assert.ok(calls.every((body) => body.reasoning?.enabled === false));
  assert.deepEqual(waits, [1000, 1000]);
});

test('endpoint that rejects response_format is retried without it', async () => {
  const calls = [];
  const result = await requestChatCompletion({
    baseUrl: 'https://example.test/v1',
    model: 'custom-model',
    messages: [{ role: 'user', content: 'Return JSON.' }],
    fetchImpl: async (url, options) => {
      calls.push(JSON.parse(options.body));
      if (calls.length === 1) return jsonResponse(400, { error: { message: 'response_format not supported' } });
      return jsonResponse(200, { choices: [{ message: { content: '{"ok":true}' } }] });
    },
    sleepImpl: async () => {},
  });
  assert.equal(result, '{"ok":true}');
  assert.equal(calls.length, 2);
  assert.ok(calls[0].response_format);
  assert.equal(calls[1].response_format, undefined);
});

test('free model retries once without reasoning when the provider rejects it', async () => {
  const calls = [];
  const result = await requestChatCompletion({
    baseUrl: 'https://openrouter.ai/api/v1',
    apiKey: 'sk-or-test',
    model: 'openrouter/free',
    messages: [{ role: 'user', content: 'Reply OK' }],
    jsonMode: false,
    fetchImpl: async (url, options) => {
      calls.push(JSON.parse(options.body));
      if (calls.length === 1) return jsonResponse(422, { error: { message: 'reasoning unsupported' } });
      return jsonResponse(200, { choices: [{ message: { content: 'OK' } }] });
    },
    sleepImpl: async () => {},
  });
  assert.equal(result, 'OK');
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].reasoning, { enabled: false });
  assert.equal(calls[1].reasoning, undefined);
});

test('messageContentText handles string and content parts', () => {
  assert.equal(messageContentText('hello'), 'hello');
  assert.equal(messageContentText([{ text: 'a' }, 'b', { content: 'c' }]), 'abc');
  assert.equal(messageContentText(null), '');
});
