import { env } from '../config/env.js';
import { ApiError } from '../middleware/errors.js';
import { logger } from '../config/logger.js';

export type ChatTurn = {
  role: 'user' | 'model';
  content: string;
};

export type GeminiFunctionDeclaration = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
};

export type GeminiResponseFormat = {
  type: 'text';
  mime_type: 'application/json';
  schema: Record<string, unknown>;
};

export type GeminiFunctionCall = {
  id: string;
  name: string;
  args: Record<string, unknown>;
};

type FunctionResult = {
  name: string;
  callId: string;
  result: unknown;
};

type InteractionStep = {
  type?: string;
  id?: string;
  name?: string;
  call_id?: string;
  arguments?: Record<string, unknown> | string;
  content?: Array<{ type?: string; text?: string }>;
};
type InteractionPayload = { id?: string; model?: string; status?: string; steps?: InteractionStep[]; output_text?: string };
type StreamResult = {
  text: string;
  functionCalls: GeminiFunctionCall[];
  interactionId: string | null;
  status: string | null;
  model: string;
};

type GeminiCredential = { apiKey: string; model: string; label: string };
export type GeminiModelProfile = 'general' | 'student' | 'code';
export type GeminiThinkingLevel = 'low' | 'medium' | 'high';

function geminiCredentials(profile: GeminiModelProfile = 'general'): GeminiCredential[] {
  const configured: Array<GeminiCredential | null> = profile === 'general' ? [
    env.GEMINI_API_KEY ? { apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL, label: 'general-primary' } : null,
    env.GEMINI_GENERAL_SECONDARY_API_KEY && env.GEMINI_GENERAL_SECONDARY_MODEL ? { apiKey: env.GEMINI_GENERAL_SECONDARY_API_KEY, model: env.GEMINI_GENERAL_SECONDARY_MODEL, label: 'general-secondary' } : null,
    env.GEMINI_GENERAL_TERTIARY_API_KEY && env.GEMINI_GENERAL_TERTIARY_MODEL ? { apiKey: env.GEMINI_GENERAL_TERTIARY_API_KEY, model: env.GEMINI_GENERAL_TERTIARY_MODEL, label: 'general-tertiary' } : null
  ] : profile === 'student' ? [
    env.GEMINI_FALLBACK_API_KEY ? { apiKey: env.GEMINI_FALLBACK_API_KEY, model: env.GEMINI_FALLBACK_MODEL, label: 'student' } : null,
    env.GEMINI_API_KEY ? { apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL, label: 'student-general-fallback' } : null
  ] : [
    // MAX Code uses its one dedicated key first. If it is unavailable, use
    // configured Code-specific backups, then the shared General credentials.
    // GEMINI_FALLBACK_* belongs exclusively to MAX Student and must never be
    // included in the MAX Code provider chain.
    env.GEMINI_TERTIARY_API_KEY ? { apiKey: env.GEMINI_TERTIARY_API_KEY, model: env.GEMINI_TERTIARY_MODEL, label: 'code-primary' } : null,
    env.GEMINI_CODE_SECONDARY_API_KEY && env.GEMINI_CODE_SECONDARY_MODEL
      ? { apiKey: env.GEMINI_CODE_SECONDARY_API_KEY, model: env.GEMINI_CODE_SECONDARY_MODEL, label: 'code-secondary' } : null,
    env.GEMINI_CODE_TERTIARY_API_KEY && env.GEMINI_CODE_TERTIARY_MODEL
      ? { apiKey: env.GEMINI_CODE_TERTIARY_API_KEY, model: env.GEMINI_CODE_TERTIARY_MODEL, label: 'code-tertiary' } : null,
    env.GEMINI_API_KEY ? { apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL, label: 'code-general-fallback' } : null,
    env.GEMINI_GENERAL_SECONDARY_API_KEY && env.GEMINI_GENERAL_SECONDARY_MODEL
      ? { apiKey: env.GEMINI_GENERAL_SECONDARY_API_KEY, model: env.GEMINI_GENERAL_SECONDARY_MODEL, label: 'code-general-secondary-fallback' } : null,
    env.GEMINI_GENERAL_TERTIARY_API_KEY && env.GEMINI_GENERAL_TERTIARY_MODEL
      ? { apiKey: env.GEMINI_GENERAL_TERTIARY_API_KEY, model: env.GEMINI_GENERAL_TERTIARY_MODEL, label: 'code-general-tertiary-fallback' } : null
  ];
  const seen = new Set<string>();
  return configured.filter((item): item is GeminiCredential => {
    if (!item || seen.has(item.apiKey)) return false;
    seen.add(item.apiKey);
    return true;
  });
}

function shouldFailover(status: number, providerMessage: string) {
  if ([408, 425, 429, 500, 502, 503, 504].includes(status)) return true;
  return /RESOURCE_EXHAUSTED|QUOTA_EXCEEDED|rate.?limit|too many requests/i.test(providerMessage);
}

function providerErrorMessage(status: number, providerMessage: string, fallback: string) {
  return providerMessage.slice(0, 500) || `${fallback} (HTTP ${status})`;
}

function withModel(body: Record<string, unknown>, model: string) {
  return { ...body, model };
}

function extractGemini(payload: InteractionPayload) {
  const steps = payload.steps ?? [];
  const text = payload.output_text?.trim() || steps
    .filter((step) => step.type === 'model_output')
    .flatMap((step) => step.content ?? [])
    .filter((part) => part.type === 'text')
    .map((part) => part.text ?? '')
    .join('')
    .trim();
  const functionCalls = steps.flatMap((step): GeminiFunctionCall[] => {
    if (step.type !== 'function_call' || !step.name) return [];
    let args: Record<string, unknown> = {};
    if (typeof step.arguments === 'string') {
      try {
        const parsed: unknown = JSON.parse(step.arguments);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
      } catch { args = {}; }
    } else if (step.arguments && typeof step.arguments === 'object') args = step.arguments;
    return [{ id: step.call_id ?? step.id ?? crypto.randomUUID(), name: step.name, args }];
  });
  return { text, functionCalls };
}

function interactionInput(turns: ChatTurn[]) {
  return turns.map((turn) => ({
    type: turn.role === 'user' ? 'user_input' : 'model_output',
    content: [{ type: 'text', text: turn.content }]
  }));
}

function functionTools(functions: GeminiFunctionDeclaration[]) {
  return functions.map((item) => ({ type: 'function', ...item }));
}

function geminiRequestBody(
  turns: ChatTurn[],
  functions: GeminiFunctionDeclaration[],
  systemInstruction?: string,
  responseFormat?: GeminiResponseFormat,
  profile: GeminiModelProfile = 'general',
  thinkingLevel?: GeminiThinkingLevel
) {
  return {
    model: geminiCredentials(profile)[0]?.model ?? env.GEMINI_MODEL,
    input: interactionInput(turns),
    ...(profile === 'code' && thinkingLevel ? { generation_config: { thinking_level: thinkingLevel } } : {}),
    ...(systemInstruction ? { system_instruction: systemInstruction } : {}),
    ...(functions.length ? { tools: functionTools(functions) } : {}),
    ...(responseFormat ? { response_format: responseFormat } : {})
  };
}

async function postGeminiInteraction(body: Record<string, unknown>, profile: GeminiModelProfile = 'general', preferredModel?: string) {
  const requestStartedAt = Date.now();
  const available = geminiCredentials(profile);
  const preferredIndex = preferredModel ? available.findIndex((credential) => credential.model === preferredModel) : -1;
  const credentials = preferredIndex >= 0 ? available.slice(preferredIndex) : available;
  if (!credentials.length) {
    if (preferredModel) throw new ApiError(503, 'AI_MODEL_SESSION_UNAVAILABLE', 'The model that started this response is no longer configured. Please start a new message.');
    throw new ApiError(503, 'AI_MODEL_NOT_CONFIGURED', `The MAX ${profile} model is not configured.`);
  }

  let lastFailure: { status: number; message: string } | null = null;
  for (let index = 0; index < credentials.length; index += 1) {
    const credential = credentials[index]!;
    let response: Response;
    try {
      response = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': credential.apiKey },
        signal: AbortSignal.timeout(env.AI_PROVIDER_TIMEOUT_MS),
        body: JSON.stringify(withModel(body, credential.model))
      });
    } catch (error) {
      lastFailure = { status: 503, message: error instanceof Error ? error.message : 'Gemini request failed before receiving a response' };
      logger.warn({ event: 'ai.provider.attempt_failed', profile, provider: 'gemini', credentialSlot: credential.label, model: credential.model, providerHttpStatus: 503, elapsedMs: Date.now() - requestStartedAt, fallbackAvailable: index < credentials.length - 1 }, 'AI provider transport attempt failed');
      if (index < credentials.length - 1) continue;
      break;
    }
    if (response.ok) {
      const payload = await response.json() as InteractionPayload;
      logger.info({ event: 'ai.provider.request_succeeded', profile, provider: 'gemini', credentialSlot: credential.label, model: credential.model, elapsedMs: Date.now() - requestStartedAt, fallbackUsed: index > 0 }, 'AI provider request completed');
      return { ...payload, model: credential.model };
    }

    const providerMessage = await response.text().catch(() => '');
    lastFailure = { status: response.status, message: providerMessage };
    logger.warn({ event: 'ai.provider.attempt_failed', profile, provider: 'gemini', credentialSlot: credential.label, model: credential.model, providerHttpStatus: response.status, elapsedMs: Date.now() - requestStartedAt, fallbackAvailable: index < credentials.length - 1 }, 'AI provider request failed');
    const hasNextCredential = index < credentials.length - 1;
    if (!hasNextCredential || !shouldFailover(response.status, providerMessage)) break;
  }

  const failure = lastFailure ?? { status: 502, message: '' };
  logger.error({ event: 'ai.provider.request_exhausted', profile, provider: 'gemini', providerHttpStatus: failure.status, elapsedMs: Date.now() - requestStartedAt, credentialSlotsTried: credentials.length }, 'All configured AI provider attempts failed');
  throw new ApiError(502, 'AI_PROVIDER_ERROR', providerErrorMessage(failure.status, failure.message, 'Gemini could not complete the request'));
}

export async function generateGeminiDocumentContent(
  prompt: string,
  systemInstruction: string,
  maxOutputTokens = 16000,
  profile: GeminiModelProfile = 'general'
) {
  const credentials = geminiCredentials(profile);
  if (!credentials.length) throw new ApiError(503, 'DOCUMENT_PROVIDER_NOT_CONFIGURED', `MAX ${profile} models are not configured for file generation.`);

  let lastFailure: { status: number; message: string } | null = null;
  for (let index = 0; index < credentials.length; index += 1) {
    const credential = credentials[index]!;
    let response: Response;
    try {
      response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(credential.model)}:generateContent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': credential.apiKey },
          signal: AbortSignal.timeout(env.AI_PROVIDER_TIMEOUT_MS),
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemInstruction }] },
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: {
              responseMimeType: 'application/json',
              temperature: 0.2,
              maxOutputTokens
            }
          })
        }
      );
    } catch (error) {
      lastFailure = { status: 503, message: error instanceof Error ? error.message : 'Document generation request failed before receiving a response' };
      if (index < credentials.length - 1) continue;
      break;
    }

    const payload = await response.json().catch(() => ({})) as {
      error?: { message?: string };
      candidates?: Array<{ finishReason?: string; content?: { parts?: Array<{ text?: string }> } }>;
    };
    if (!response.ok) {
      const message = payload.error?.message || 'The Gemini document writer could not prepare the content.';
      lastFailure = { status: response.status, message };
      if (index < credentials.length - 1 && shouldFailover(response.status, message)) continue;
      break;
    }

    const candidate = payload.candidates?.[0];
    if (candidate?.finishReason === 'MAX_TOKENS') {
      lastFailure = { status: 502, message: 'The document model reached its output token limit.' };
      if (index < credentials.length - 1) continue;
      throw new ApiError(502, 'DOCUMENT_OUTPUT_TRUNCATED', 'The generated file exceeded the available model output limit. Ask MAX to split the document or project into smaller parts.');
    }
    const content = candidate?.content?.parts?.map((part) => part.text ?? '').join('').trim();
    if (content) return { content, provider: 'gemini', model: credential.model };
    lastFailure = { status: 502, message: 'The Gemini document writer returned an empty response.' };
    if (index < credentials.length - 1) continue;
  }

  const failure = lastFailure ?? { status: 502, message: '' };
  throw new ApiError(failure.status === 429 ? 429 : 502, 'DOCUMENT_PROVIDER_ERROR', providerErrorMessage(failure.status, failure.message, 'MAX could not generate the requested file content.'));
}

export async function generateGeminiMultimodalContent(
  prompt: string,
  image: { mimeType: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif'; dataBase64: string },
  systemInstruction: string,
  maxOutputTokens = 4096,
  profile: GeminiModelProfile = 'general'
) {
  const credentials = geminiCredentials(profile);
  if (!credentials.length) throw new ApiError(503, 'AI_MODEL_NOT_CONFIGURED', `The MAX ${profile} model is not configured.`);

  let lastFailure: { status: number; message: string } | null = null;
  for (let index = 0; index < credentials.length; index += 1) {
    const credential = credentials[index]!;
    let response: Response;
    try {
      response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(credential.model)}:generateContent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': credential.apiKey },
          signal: AbortSignal.timeout(env.AI_PROVIDER_TIMEOUT_MS),
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemInstruction }] },
            contents: [{ role: 'user', parts: [
              { text: prompt },
              { inline_data: { mime_type: image.mimeType, data: image.dataBase64 } }
            ] }],
            generationConfig: { temperature: 0.2, maxOutputTokens }
          })
        }
      );
    } catch (error) {
      lastFailure = { status: 503, message: error instanceof Error ? error.message : 'Multimodal request failed before receiving a response' };
      if (index < credentials.length - 1) continue;
      break;
    }

    const payload = await response.json().catch(() => ({})) as {
      error?: { message?: string };
      candidates?: Array<{ finishReason?: string; content?: { parts?: Array<{ text?: string }> } }>;
    };
    if (!response.ok) {
      const message = payload.error?.message || 'The multimodal provider request failed.';
      lastFailure = { status: response.status, message };
      if (index < credentials.length - 1 && shouldFailover(response.status, message)) continue;
      break;
    }
    const candidate = payload.candidates?.[0];
    if (candidate?.finishReason === 'MAX_TOKENS') {
      lastFailure = { status: 502, message: 'The multimodal response reached its output token limit.' };
      if (index < credentials.length - 1) continue;
      throw new ApiError(502, 'MULTIMODAL_OUTPUT_TRUNCATED', 'MAX could not complete the image analysis within the available response limit.');
    }
    const content = candidate?.content?.parts?.map(part => part.text ?? '').join('').trim();
    if (content) return { content, provider: 'gemini', model: credential.model };
    lastFailure = { status: 502, message: 'The multimodal provider returned an empty response.' };
    if (index < credentials.length - 1) continue;
  }

  const failure = lastFailure ?? { status: 502, message: '' };
  throw new ApiError(failure.status === 429 ? 429 : 502, 'MULTIMODAL_PROVIDER_ERROR',
    providerErrorMessage(failure.status, failure.message, 'MAX could not analyse the image.'));
}

export async function generateGeminiResponse(turns: ChatTurn[]) {
  const result = await generateGeminiResponseWithTools(turns);
  if (!result.text) throw new ApiError(502, 'AI_EMPTY_RESPONSE', 'The AI provider returned no response');
  return { text: result.text, provider: result.provider, model: result.model, interactionId: result.interactionId };
}

export async function generateGeminiResponseWithTools(
  turns: ChatTurn[],
  functions: GeminiFunctionDeclaration[] = [],
  systemInstruction?: string,
  responseFormat?: GeminiResponseFormat,
  profile: GeminiModelProfile = 'general',
  thinkingLevel?: GeminiThinkingLevel
) {
  const payload = await postGeminiInteraction(geminiRequestBody(turns, functions, systemInstruction, responseFormat, profile, thinkingLevel), profile);
  const extracted = extractGemini(payload);
  return { ...extracted, provider: 'gemini', model: payload.model ?? env.GEMINI_MODEL, interactionId: payload.id ?? null };
}

export async function continueGeminiInteraction(
  interactionId: string,
  functionResults: FunctionResult[],
  functions: GeminiFunctionDeclaration[] = [],
  systemInstruction?: string,
  profile: GeminiModelProfile = 'general',
  preferredModel?: string,
  thinkingLevel?: GeminiThinkingLevel
) {
  const payload = await postGeminiInteraction({
    model: env.GEMINI_MODEL,
    previous_interaction_id: interactionId,
    input: functionResults.map((item) => ({
      type: 'function_result',
      name: item.name,
      call_id: item.callId,
      result: [{ type: 'text', text: JSON.stringify(item.result) }]
    })),
    ...(systemInstruction ? { system_instruction: systemInstruction } : {}),
    ...(functions.length ? { tools: functionTools(functions) } : {}),
    ...(profile === 'code' && thinkingLevel ? { generation_config: { thinking_level: thinkingLevel } } : {})
  }, profile, preferredModel);
  const extracted = extractGemini(payload);
  return { ...extracted, provider: 'gemini', model: payload.model ?? env.GEMINI_MODEL, interactionId: payload.id ?? interactionId };
}

async function streamGemini(
  body: Record<string, unknown>,
  onText: (text: string) => void,
  profile: GeminiModelProfile = 'general',
  preferredModel?: string
): Promise<StreamResult> {
  const requestStartedAt = Date.now();
  const available = geminiCredentials(profile);
  const preferredIndex = preferredModel ? available.findIndex((credential) => credential.model === preferredModel) : -1;
  const credentials = preferredIndex >= 0 ? available.slice(preferredIndex) : available;
  if (!credentials.length) {
    if (preferredModel) throw new ApiError(503, 'AI_MODEL_SESSION_UNAVAILABLE', 'The model that started this response is no longer configured. Please start a new message.');
    throw new ApiError(503, 'AI_MODEL_NOT_CONFIGURED', `The MAX ${profile} model is not configured.`);
  }

  let response: Response | null = null;
  let selectedModel = credentials[0]!.model;
  let lastFailure: { status: number; message: string } | null = null;
  for (let index = 0; index < credentials.length; index += 1) {
    const credential = credentials[index]!;
    let candidate: Response;
    try {
      candidate = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'text/event-stream', 'x-goog-api-key': credential.apiKey },
        signal: AbortSignal.timeout(env.AI_PROVIDER_TIMEOUT_MS),
        body: JSON.stringify({ ...withModel(body, credential.model), stream: true })
      });
    } catch (error) {
      lastFailure = { status: 503, message: error instanceof Error ? error.message : 'Gemini stream failed before receiving a response' };
      logger.warn({ event: 'ai.provider.stream_attempt_failed', profile, provider: 'gemini', credentialSlot: credential.label, model: credential.model, providerHttpStatus: 503, elapsedMs: Date.now() - requestStartedAt, fallbackAvailable: index < credentials.length - 1 }, 'AI stream provider transport attempt failed');
      if (index < credentials.length - 1) continue;
      break;
    }
    if (candidate.ok && candidate.body) {
      response = candidate;
      selectedModel = credential.model;
      break;
    }
    const providerMessage = await candidate.text().catch(() => '');
    lastFailure = { status: candidate.ok ? 502 : candidate.status, message: providerMessage || (candidate.ok ? 'Gemini returned no stream body' : '') };
    logger.warn({ event: 'ai.provider.stream_attempt_failed', profile, provider: 'gemini', credentialSlot: credential.label, model: credential.model, providerHttpStatus: lastFailure.status, elapsedMs: Date.now() - requestStartedAt, fallbackAvailable: index < credentials.length - 1 }, 'AI stream provider request failed');
    const hasNextCredential = index < credentials.length - 1;
    if (!hasNextCredential || !shouldFailover(lastFailure.status, providerMessage)) break;
  }
  if (!response?.body) {
    const failure = lastFailure ?? { status: 502, message: '' };
    const status = failure.status === 429 ? 429
      : failure.status === 503 ? 503
        : failure.status === 408 ? 408
          : failure.status === 504 ? 504 : 502;
    const code = status === 429 ? 'AI_PROVIDER_OVERLOADED'
      : status === 503 ? 'AI_PROVIDER_UNAVAILABLE'
        : status === 408 || status === 504 ? 'AI_RESPONSE_TIMEOUT' : 'AI_PROVIDER_ERROR';
    const message = status === 429
      ? 'MAX is receiving more requests than usual right now. Please try again shortly.'
      : status === 503
        ? 'MAX is temporarily unavailable. Please try again shortly.'
        : status === 408 || status === 504
          ? 'This is taking longer than expected. Please try again.'
          : "MAX couldn't complete that response. Please try again.";
    throw new ApiError(status, code, message);
  }
  logger.info({ event: 'ai.provider.stream_started', profile, provider: 'gemini', model: selectedModel, elapsedMs: Date.now() - requestStartedAt, fallbackUsed: credentials.findIndex(item => item.model === selectedModel) > 0 }, 'AI provider stream started');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const calls = new Map<number, { id: string; name: string; arguments: string }>();
  let buffer = '';
  let fullText = '';
  let interactionId: string | null = null;
  let status: string | null = null;
  const consume = (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const raw = line.slice(5).trim();
      if (!raw || raw === '[DONE]') continue;
      let event: any;
      try { event = JSON.parse(raw); } catch { continue; }
      const eventType = event.event_type ?? event.type;
      // Some stream events carry the interaction directly rather than nested.
      if (typeof event.interaction_id === 'string') interactionId = event.interaction_id;
      if (event.interaction && typeof event.interaction.id === 'string') {
        interactionId = event.interaction.id;
        status = event.interaction.status ?? status;
      }
      if (eventType === 'interaction.created' && event.interaction?.id) {
        interactionId = event.interaction.id;
        status = event.interaction.status ?? status;
      } else if (['interaction.completed', 'interaction.requires_action', 'interaction.status_update'].includes(eventType) && event.interaction) {
        interactionId = event.interaction.id ?? interactionId;
        status = event.interaction.status ?? status;
      } else if (eventType === 'step.start' && event.step?.type === 'function_call' && typeof event.index === 'number' && event.step.name) {
        // Interactions API starts streamed function calls with arguments: {}.
        // That is a placeholder, not a JSON prefix: appending argument deltas
        // to the literal "{}" corrupts an otherwise valid function call.
        let args = '';
        if (typeof event.step.arguments === 'string') args = event.step.arguments;
        else if (event.step.arguments && typeof event.step.arguments === 'object' && Object.keys(event.step.arguments).length > 0) {
          args = JSON.stringify(event.step.arguments);
        }
        calls.set(event.index, { id: event.step.call_id ?? event.step.id ?? crypto.randomUUID(), name: event.step.name, arguments: args });
      } else if (eventType === 'step.delta' && typeof event.index === 'number' && event.delta) {
        if (event.delta.type === 'text') {
          const text = event.delta.text ?? '';
          if (text) { fullText += text; onText(text); }
        } else if (event.delta.type === 'arguments_delta' || event.delta.type === 'arguments') {
          const call = calls.get(event.index);
          // The API has used both arguments_delta/arguments and
          // arguments/partial_arguments event shapes across its examples.
          const fragment = typeof event.delta.arguments === 'string'
            ? event.delta.arguments
            : typeof event.delta.partial_arguments === 'string'
              ? event.delta.partial_arguments
              : '';
          if (call) call.arguments += fragment;
        }
      }
    }
  };
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      consume(decoder.decode(value, { stream: true }));
    }
    // Flush a final unterminated SSE data line after the reader closes.
    consume(`${decoder.decode()}\n`);
  } catch {
    logger.warn({ event: 'ai.provider.stream_interrupted', profile, provider: 'gemini', model: selectedModel, elapsedMs: Date.now() - requestStartedAt, emittedTextCharacters: fullText.length, emittedToolCalls: calls.size }, 'AI provider stream interrupted after stream start; request was not replayed');
    throw new ApiError(502, 'AI_STREAM_INTERRUPTED', 'The AI response stream was interrupted. Please retry your message.');
  }
  const functionCalls = [...calls.values()].map((call) => {
    let args: Record<string, unknown> = {};
    if (call.arguments.trim()) {
      try {
        const parsed: unknown = JSON.parse(call.arguments);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
      } catch { throw new ApiError(502, 'AI_INVALID_TOOL_ARGUMENTS', 'Gemini returned invalid tool arguments'); }
    }
    return { id: call.id, name: call.name, args };
  });
  // Text-only responses can finish without an ID. Tool calls require one
  // for continuation and confirmation; never execute them without it.
  if (!interactionId && functionCalls.length) throw new ApiError(502, 'AI_MISSING_INTERACTION_ID', 'Gemini returned a tool call without an interaction identifier. Please retry.');
  if (!fullText.trim() && !functionCalls.length) throw new ApiError(502, 'AI_EMPTY_RESPONSE', 'Gemini returned no response');
  logger.info({ event: 'ai.provider.stream_completed', profile, provider: 'gemini', model: selectedModel, elapsedMs: Date.now() - requestStartedAt, emittedTextCharacters: fullText.length, emittedToolCalls: functionCalls.length }, 'AI provider stream completed');
  return { text: fullText, functionCalls, interactionId, status, model: selectedModel };
}

export async function streamGeminiResponseWithTools(
  turns: ChatTurn[],
  functions: GeminiFunctionDeclaration[] = [],
  systemInstruction: string | undefined,
  onText: (text: string) => void,
  profile: GeminiModelProfile = 'general',
  thinkingLevel?: GeminiThinkingLevel
) {
  const result = await streamGemini(geminiRequestBody(turns, functions, systemInstruction, undefined, profile, thinkingLevel), onText, profile);
  return { ...result, provider: 'gemini', model: result.model };
}

export async function streamGeminiInteraction(
  interactionId: string,
  functionResults: FunctionResult[],
  functions: GeminiFunctionDeclaration[] = [],
  systemInstruction: string | undefined,
  onText: (text: string) => void,
  profile: GeminiModelProfile = 'general',
  preferredModel?: string,
  thinkingLevel?: GeminiThinkingLevel
) {
  const result = await streamGemini({
    model: env.GEMINI_MODEL,
    previous_interaction_id: interactionId,
    input: functionResults.map((item) => ({
      type: 'function_result',
      name: item.name,
      call_id: item.callId,
      result: [{ type: 'text', text: JSON.stringify(item.result) }]
    })),
    ...(systemInstruction ? { system_instruction: systemInstruction } : {}),
    ...(functions.length ? { tools: functionTools(functions) } : {}),
    ...(profile === 'code' && thinkingLevel ? { generation_config: { thinking_level: thinkingLevel } } : {})
  }, onText, profile, preferredModel);
  return { ...result, provider: 'gemini', model: result.model };
}

export async function streamGeminiResponse(turns: ChatTurn[], onText: (text: string) => void) {
  return streamGeminiResponseWithTools(turns, [], undefined, onText, 'general');
}
