import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import { env } from '../config/env.js';
import { ApiError } from '../middleware/errors.js';

const router = Router();
router.use(requireAuth);

const aspectRatios: Record<string, string> = {
  '1024x1024': '1:1',
  '1536x1024': '3:2',
  '1024x1536': '2:3',
  auto: '1:1'
};

router.post('/generate', async (req, res, next) => {
  try {
    const input = z.object({
      prompt: z.string().trim().min(1).max(8000),
      size: z.enum(['1024x1024', '1536x1024', '1024x1536', 'auto']).default('1024x1024')
    }).parse(req.body);

    if (!env.GEMINI_IMAGE_API_KEY) {
      throw new ApiError(
        503,
        'IMAGE_PROVIDER_NOT_CONFIGURED',
        'MAX image generation is not configured. Add the dedicated GEMINI_IMAGE_API_KEY to the MAX backend service.'
      );
    }

    const response = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
      method: 'POST',
      headers: {
        'x-goog-api-key': env.GEMINI_IMAGE_API_KEY,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      signal: AbortSignal.timeout(90000),
      body: JSON.stringify({
        model: env.GEMINI_IMAGE_MODEL,
        input: [{ type: 'text', text: input.prompt }],
        response_format: {
          type: 'image',
          mime_type: 'image/png',
          aspect_ratio: aspectRatios[input.size],
          image_size: '1K'
        }
      })
    });

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const providerMessage = String(payload?.error?.message || 'Google image generation failed.');
      throw new ApiError(
        response.status === 429 ? 429 : 502,
        response.status === 429 ? 'IMAGE_PROVIDER_RATE_LIMITED' : 'IMAGE_PROVIDER_ERROR',
        providerMessage
      );
    }

    const outputImage = payload?.output_image;
    const stepImage = Array.isArray(payload?.steps)
      ? payload.steps
          .filter((step: any) => step?.type === 'model_output')
          .flatMap((step: any) => Array.isArray(step?.content) ? step.content : [])
          .find((content: any) => content?.type === 'image' && typeof content?.data === 'string')
      : undefined;
    const image = outputImage?.data ? outputImage : stepImage;

    if (typeof image?.data !== 'string' || !image.data) {
      throw new ApiError(502, 'IMAGE_EMPTY_RESPONSE', 'Google returned no image data. Please try again.');
    }

    res.json({
      data: {
        base64: image.data,
        mimeType: image.mime_type || 'image/png',
        revisedPrompt: null,
        provider: 'google'
      }
    });
  } catch (error) { next(error); }
});

export const imagesRouter = router;
