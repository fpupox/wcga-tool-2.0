const RETRYABLE_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504]);
const DEFAULT_PUBLIC_URL = 'https://wcag-daxsoft.vercel.app';

function truncateText(value, max = 300) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function isOpenRouterUrl(baseUrl) {
  const raw = String(baseUrl || '').trim();
  if (!raw) return false;
  try {
    const host = new URL(raw).hostname.toLowerCase();
    return host === 'openrouter.ai' || host.endsWith('.openrouter.ai');
  } catch {
    return /(?:^|[/.])openrouter\.ai(?:[/:]|$)/i.test(raw);
  }
}

export function isFreeOpenRouterModel(model) {
  const value = String(model || '').trim().toLowerCase();
  return value === 'openrouter/free' || value.endsWith(':free');
}

export function openRouterAttributionHeaders() {
  return {
    'HTTP-Referer': String(process.env.WCGA_PUBLIC_URL || DEFAULT_PUBLIC_URL).replace(/\/+$/, ''),
    'X-Title': 'WCAG Tool',
  };
}

export function buildChatPayload({
  model,
  messages,
  temperature = 0.15,
  maxTokens = 4000,
  jsonMode = true,
  includeJsonFormat = true,
  disableReasoning = false,
}) {
  const payload = {
    model,
    messages,
    temperature,
    max_tokens: maxTokens,
  };
  if (jsonMode && includeJsonFormat) payload.response_format = { type: 'json_object' };
  if (disableReasoning) payload.reasoning = { enabled: false };
  return payload;
}

export function messageContentText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => {
      if (typeof part === 'string') return part;
      if (typeof part?.text === 'string') return part.text;
      if (typeof part?.content === 'string') return part.content;
      return '';
    }).join('');
  }
  if (content && typeof content === 'object' && typeof content.text === 'string') return content.text;
  return '';
}

function retryAfterMs(headers) {
  const raw = typeof headers?.get === 'function' ? headers.get('retry-after') : null;
  if (!raw) return 0;
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const timestamp = Date.parse(raw);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - Date.now()) : 0;
}

function endpointError(status, bodyText, headers) {
  let detail = '';
  try {
    const parsed = JSON.parse(bodyText);
    const error = parsed?.error;
    if (typeof error === 'string') detail = error;
    else if (error && typeof error.message === 'string') detail = error.message;
    else if (typeof parsed?.message === 'string') detail = parsed.message;
  } catch { /* use raw body */ }
  if (!detail) detail = String(bodyText || '').replace(/\s+/g, ' ').trim();
  const suffix = detail ? `: ${truncateText(detail)}` : '';
  const error = new Error(`Agent endpoint returned ${status}${suffix}`);
  error.status = status;
  error.retryAfterMs = retryAfterMs(headers);
  return error;
}

/**
 * Send an OpenAI-compatible chat completion request. OpenRouter requests add
 * attribution headers, free-router requests disable hidden reasoning so the
 * output budget is spent on content, and transient failures are retried with
 * conservative fallbacks for endpoints that reject response_format/reasoning.
 */
export async function requestChatCompletion({
  baseUrl,
  apiKey = '',
  model,
  messages,
  temperature = 0.15,
  maxTokens = 4000,
  jsonMode = true,
  fetchImpl = fetch,
  sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  timeoutMs = 90_000,
}) {
  const cleanedBase = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!cleanedBase) throw new Error('Configure an OpenAI-compatible endpoint first.');
  if (!model) throw new Error('Configure a model first.');
  const url = /\/chat\/completions$/i.test(cleanedBase) ? cleanedBase : `${cleanedBase}/chat/completions`;
  const openRouter = isOpenRouterUrl(cleanedBase);
  const freeRouter = openRouter && isFreeOpenRouterModel(model);
  const headers = { 'content-type': 'application/json' };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  if (openRouter) Object.assign(headers, openRouterAttributionHeaders());

  const run = async (payload) => {
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (cause) {
      if (cause?.name === 'TimeoutError' || cause?.name === 'AbortError') {
        const error = new Error(`The agent endpoint timed out after ${Math.round(timeoutMs / 1000)} seconds.`);
        error.status = 504;
        throw error;
      }
      const error = new Error(`Could not reach the agent endpoint: ${truncateText(cause?.message || cause)}`);
      error.retryable = openRouter;
      throw error;
    }

    const text = await response.text();
    if (!response.ok) {
      const error = endpointError(response.status, text, response.headers);
      error.retryable = openRouter && RETRYABLE_STATUS.has(response.status);
      throw error;
    }

    let json;
    try {
      json = JSON.parse(text);
    } catch {
      const error = new Error('The agent endpoint returned invalid JSON.');
      error.status = response.status;
      error.retryable = openRouter;
      throw error;
    }

    if (json?.error && !json.choices?.length) {
      const status = Number.isInteger(json.error.code) && json.error.code >= 400 ? json.error.code : 502;
      const message = typeof json.error === 'string' ? json.error : json.error.message;
      const error = new Error(`Agent endpoint returned ${status}: ${truncateText(message || 'Provider error')}`);
      error.status = status;
      error.retryable = openRouter && RETRYABLE_STATUS.has(status);
      throw error;
    }

    const choice = json?.choices?.[0];
    const content = messageContentText(choice?.message?.content);
    if (!content) {
      const finish = choice?.finish_reason;
      const error = new Error(finish === 'length'
        ? 'The model used its output budget before returning text (hidden reasoning can cause this).'
        : 'The agent returned an empty response.');
      error.code = finish === 'length' ? 'EMPTY_LENGTH' : 'EMPTY_RESPONSE';
      error.status = 502;
      error.retryable = freeRouter;
      throw error;
    }
    return content;
  };

  const maxTransientRetries = freeRouter ? 2 : openRouter ? 1 : 0;
  let includeJsonFormat = Boolean(jsonMode);
  let disableReasoning = freeRouter;
  let transientFailures = 0;
  let lastError = null;

  for (let attempt = 0; attempt < 6; attempt += 1) {
    const payload = buildChatPayload({
      model,
      messages,
      temperature,
      maxTokens,
      jsonMode,
      includeJsonFormat,
      disableReasoning,
    });
    try {
      return await run(payload);
    } catch (error) {
      lastError = error;
      if (jsonMode && includeJsonFormat && [400, 404, 422].includes(error.status)) {
        includeJsonFormat = false;
        continue;
      }
      if (disableReasoning && [400, 422].includes(error.status)) {
        disableReasoning = false;
        continue;
      }
      if (error.retryable && transientFailures < maxTransientRetries) {
        const waitMs = Math.min(3500, Math.max(Number(error.retryAfterMs) || 0, 500 * 2 ** transientFailures));
        await sleepImpl(waitMs);
        transientFailures += 1;
        continue;
      }
      throw error;
    }
  }
  throw lastError || new Error('The agent endpoint did not return a response.');
}
