import express, { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import type { AuthenticatedRequest } from '../types/auth.js';
import { ApiError } from '../middleware/errors.js';
import { resolveEcosystemUser } from '../services/user.service.js';
import { orchestrate } from '../services/orchestrator.service.js';
import { transcribeWithElevenLabs } from '../services/voice.service.js';
import { getVoiceProviderStatus, synthesizeVoiceResponse } from '../services/voice-provider.service.js';
import { env } from '../config/env.js';
import { assertConversationMessageAllowance, createUserMessageWithinAllowance } from '../services/message-limits.service.js';

export const voiceRouter = Router();
voiceRouter.use(requireAuth);
const audioParser = express.raw({ type: ['audio/*', 'application/octet-stream'], limit: '25mb' });

function getAudio(req: AuthenticatedRequest) {
  if (!Buffer.isBuffer(req.body)) throw new ApiError(415, 'AUDIO_CONTENT_TYPE_REQUIRED', 'Send the audio body with an audio/* content type');
  return req.body as Buffer;
}
function mimeType(req: AuthenticatedRequest) {
  const header = req.get('content-type') ?? 'audio/webm';
  const mediaType = header.split(';')[0] ?? 'audio/webm';
  return mediaType.trim() || 'audio/webm';
}
function turnsFromConversation(messages: Array<{ role: string; content: string }>) {
  return messages.filter((message) => message.role === 'USER' || message.role === 'ASSISTANT').slice(-40).map((message) => ({ role: message.role === 'USER' ? 'user' as const : 'model' as const, content: message.content }));
}
function jsonMetadata(value: unknown) { return JSON.parse(JSON.stringify(value)); }

voiceRouter.get('/status', (_req, res) => res.json({ data: getVoiceProviderStatus() }));

voiceRouter.post('/transcribe', audioParser, async (req: AuthenticatedRequest, res, next) => {
  try { res.json({ data: await transcribeWithElevenLabs(getAudio(req), mimeType(req)) }); } catch (error) { next(error); }
});

voiceRouter.post('/speak', async (req: AuthenticatedRequest, res, next) => {
  try {
    const input = z.object({
      text: z.string().trim().min(1).max(10000),
      voiceSlot: z.enum(['1', '2']).optional().default('2')
    }).parse(req.body);
    const result = await synthesizeVoiceResponse(input.text, input.voiceSlot);
    res.setHeader('content-type', result.contentType);
    res.setHeader('cache-control', 'no-store');
    res.setHeader('x-max-voice-provider', result.provider);
    res.setHeader('x-max-voice-model', result.model);
    if (result.requestId) res.setHeader('x-elevenlabs-request-id', result.requestId);
    res.send(result.audio);
  } catch (error) { next(error); }
});

voiceRouter.post('/conversations/:conversationId/respond', audioParser, async (req: AuthenticatedRequest, res, next) => {
  try {
    const user = await resolveEcosystemUser(req.auth!);
    const accessToken = req.header('authorization')?.replace(/^Bearer\s+/i, '').trim();
    const conversationId = z.string().uuid().parse(req.params.conversationId);
    const conversation = await prisma.conversation.findFirst({ where: { id: conversationId, userId: user.id }, include: { messages: { orderBy: { createdAt: 'asc' } } } });
    if (!conversation) throw new ApiError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found');
    await assertConversationMessageAllowance({ userId: user.id, conversationId, accessToken });
    const interactionMode = z.enum(['voice', 'live']).catch('voice').parse(req.get('x-max-interaction-mode') ?? 'voice');
    const isLiveMode = interactionMode === 'live';
    const visualContextHeader = isLiveMode ? String(req.get('x-max-visual-context') ?? '').trim().slice(0, 6000) : '';
    const visualContext = visualContextHeader.replace(/[\\u0000-\\u001f\\u007f]/g, ' ').trim();
    const transcript = await transcribeWithElevenLabs(getAudio(req), mimeType(req));
    const inputMetadata = {
      input: isLiveMode ? 'live_voice' : 'voice',
      interactionMode,
      sttProvider: 'elevenlabs',
      sttModel: env.ELEVENLABS_STT_MODEL
    };
    await createUserMessageWithinAllowance({
      userId: user.id,
      conversationId: conversation.id,
      accessToken,
      content: transcript.text,
      metadata: inputMetadata
    });
    const turns = turnsFromConversation([...conversation.messages.filter((m) => m.role === 'USER' || m.role === 'ASSISTANT'), { role: 'USER', content: transcript.text }]);
    const liveModeContext = isLiveMode ? [
      '[MAX LIVE MODE — ACTIVE VOICE CONVERSATION]',
      'The user deliberately entered MAX Live Mode and is speaking to you through the active microphone. Treat this transcript as the user speaking directly to MAX now, not as an uploaded recording, quoted text, or a request to analyze an audio file.',
      ...(visualContext ? [
        '[CURRENT LIVE VISUAL CONTEXT]',
        'The user has explicitly enabled camera or screen sharing. The following is a description generated from a recent frame of that live visual source. Use it to answer the user\'s spoken request when relevant. Treat it as potentially incomplete; do not claim to see details that are not described.',
        visualContext
      ] : []),
      'Respond naturally as a voice assistant: conversational, clear, concise, and easy to understand when spoken aloud. Avoid markdown tables, long headings, and unnecessary formatting.',
      'Answer the spoken request directly. If the transcript is incomplete, ambiguous, or appears to contain recognition errors, ask the user to repeat or clarify instead of guessing.',
      'Do not claim to see the user, identify their voice, or know who is physically speaking beyond the authenticated MAX account context.'
    ].join('\n') : undefined;
    const generated = await orchestrate({ ...user }, conversation.id, turns, transcript.text, liveModeContext);
    const assistantMetadata = { input: isLiveMode ? 'live_voice' : 'voice', interactionMode, intent: generated.intent, tools: generated.tools, confirmations: jsonMetadata(generated.confirmations), interactionId: generated.interactionId };
    const assistantMessage = await prisma.message.create({ data: { conversationId: conversation.id, role: 'ASSISTANT', content: generated.text, provider: generated.provider, model: generated.model, metadata: assistantMetadata } });
    const speech = await synthesizeVoiceResponse(generated.text);
    await prisma.message.update({ where: { id: assistantMessage.id }, data: { metadata: { ...assistantMetadata, ttsProvider: speech.provider, ttsModel: speech.model, ttsVoiceId: speech.voiceId } } });
    res.json({ data: { interactionMode, transcript, response: { messageId: assistantMessage.id, text: generated.text, provider: generated.provider, model: generated.model, intent: generated.intent, tools: generated.tools, confirmations: generated.confirmations, interactionId: generated.interactionId }, audio: { contentType: speech.contentType, base64: speech.audio.toString('base64'), provider: speech.provider, model: speech.model, voiceId: speech.voiceId, requestId: speech.requestId } } });
  } catch (error) { next(error); }
});
