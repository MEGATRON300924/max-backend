import 'dotenv/config';
import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'staging', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  API_PREFIX: z.string().startsWith('/').default('/api/v1'),
  CORS_ORIGINS: z.string().default('http://localhost:3000'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  DATABASE_URL: z.string().optional(),
  GEMINI_API_KEY: z.string().optional(),
  TAVILY_API_KEY: z.string().optional(),
  EXA_API_KEY: z.string().optional(),
  WEB_SEARCH_TIMEOUT_MS: z.coerce.number().int().positive().max(30000).default(9000),
  GOOGLE_KNOWLEDGE_GRAPH_API_KEY: z.string().optional(),
  API_FOOTBALL_KEY: z.string().optional(),
  PITCHAPI_API_KEY: z.string().optional(),
  PITCH_API_KEY: z.string().optional(),
  FOOTBALL_DATA_PROVIDER: z.enum(['pitchapi', 'api-football']).optional(),
  GEMINI_MODEL: z.string().default('gemini-3.5-flash-lite'),
  GEMINI_GENERAL_SECONDARY_API_KEY: z.string().optional(),
  GEMINI_GENERAL_SECONDARY_MODEL: z.string().default(''),
  GEMINI_GENERAL_TERTIARY_API_KEY: z.string().optional(),
  GEMINI_GENERAL_TERTIARY_MODEL: z.string().default(''),
  GEMINI_FALLBACK_API_KEY: z.string().optional(),
  GEMINI_FALLBACK_MODEL: z.string().default('gemini-flash-latest'),
  GEMINI_TERTIARY_API_KEY: z.string().optional(),
  GEMINI_TERTIARY_MODEL: z.string().default('gemini-3.8-flash'),
  GEMINI_CODE_SECONDARY_API_KEY: z.string().optional(),
  GEMINI_CODE_SECONDARY_MODEL: z.string().default(''),
  GEMINI_CODE_TERTIARY_API_KEY: z.string().optional(),
  GEMINI_CODE_TERTIARY_MODEL: z.string().default(''),
  AI_PROVIDER_TIMEOUT_MS: z.coerce.number().int().positive().max(180000).default(120000),
  GEMINI_IMAGE_API_KEY: z.string().optional(),
  GEMINI_IMAGE_MODEL: z.string().default('gemini-3.1-flash-image'),
  OPENAI_API_KEY: z.string().optional(),
  MAX_HOME_API_URL: z.string().url().default('https://max-home-backend.onrender.com/api/v1'),
  MAX_HOTELS_API_URL: z.string().url().default('https://max-hotels-api.onrender.com/api/v1'),
  MAX_AUTH_API_URL: z.string().url().default('https://auth.max-ai.name.ng/api/v1'),
  MAX_AUTH_INTERNAL_URL: z.string().url().default('https://auth.max-ai.name.ng/api/v1/internal'),
  MAX_AUTH_SERVICE_TOKEN: z.string().optional(),
  VYRANIUM_INTEGRATION_TOKEN: z.string().min(32).optional(),
  DISCORD_APPLICATION_ID: z.string().optional(),
  DISCORD_BOT_TOKEN: z.string().optional(),
  DISCORD_PUBLIC_KEY: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
  DISCORD_STAFF_CHANNEL_ID: z.string().regex(/^\d{15,22}$/).default('1358871225119539303'),
  DISCORD_GATEWAY_ENABLED: z.enum(['true', 'false']).default('true').transform((value) => value === 'true'),
  // Private self-hosted Kokoro engine. Leave URL empty until the service is deployed.
  MAX_VOICE_ENGINE_URL: z.union([z.string().url(), z.literal('')]).default(''),
  MAX_VOICE_ENGINE_TOKEN: z.string().optional(),
  MAX_VOICE_ENGINE_VOICE: z.string().min(2).max(80).default('am_eric'),
  MAX_VOICE_ENGINE_TIMEOUT_MS: z.coerce.number().int().positive().max(120000).default(45000),
  ELEVENLABS_API_KEY: z.string().optional(),
  ELEVENLABS_VOICE_ID: z.string().optional(),
  ELEVENLABS_VOICE_1_ID: z.string().optional(),
  ELEVENLABS_VOICE_2_ID: z.string().optional(),
  ELEVENLABS_TTS_MODEL: z.string().default('eleven_multilingual_v2'),
  ELEVENLABS_TTS_OUTPUT_FORMAT: z.string().default('mp3_44100_128'),
  ELEVENLABS_STT_MODEL: z.string().default('scribe_v2'),
  ELEVENLABS_STT_LANGUAGE: z.string().optional(),
  ELEVENLABS_MAX_AUDIO_BYTES: z.coerce.number().int().positive().default(25 * 1024 * 1024),
  MAX_CLOUD_PROVIDER: z.enum(['local', 'mediafire', 'google']).default('mediafire'),
  MAX_CLOUD_LEGACY_PROVIDER: z.enum(['local', 'mediafire']).default('mediafire'),
  MAX_CLOUD_ADMIN_QUOTA_BYTES: z.coerce.number().int().positive().default(300 * 1000 ** 3),
  CLOUDINARY_CLOUD_NAME: z.string().optional(),
  CLOUDINARY_API_KEY: z.string().optional(),
  CLOUDINARY_API_SECRET: z.string().optional(),
  MAX_CLOUD_STORAGE_PATH: z.string().default('./storage/max-cloud'),
  MAX_CLOUD_FILE_BYTES: z.coerce.number().int().positive().default(25 * 1024 * 1024),
  MEDIAFIRE_API_URL: z.string().url().default('https://www.mediafire.com/api/1.5'),
  MEDIAFIRE_SESSION_TOKEN: z.string().optional(),
  MEDIAFIRE_ROOT_FOLDER_KEY: z.string().optional(),
  GITHUB_APP_ID: z.string().optional(),
  GITHUB_APP_PRIVATE_KEY: z.string().optional(),
  GITHUB_APP_INSTALLATION_ID: z.string().optional(),
  GITHUB_ALLOWED_OWNERS: z.string().default(''),
  GITHUB_ALLOWED_AUTH_SUBJECTS: z.string().default(''),
  MAX_PLATFORM_ADMIN_USERNAMES: z.string().default('zionopaaje'),
  MAX_CODE_BUILD_WORKER_TOKEN: z.string().min(32).optional().or(z.literal('')),
  MAX_CODE_EXECUTION_WORKER_TOKEN: z.string().min(32).optional().or(z.literal('')),
  MAX_CODE_EXECUTION_ENABLED: z.enum(['true', 'false']).default('false').transform(value => value === 'true'),
  MAX_CODE_EXECUTION_EGRESS_RESTRICTED: z.enum(['true', 'false']).default('false').transform(value => value === 'true'),
  MAX_CODE_BUILD_LEASE_SECONDS: z.coerce.number().int().positive().max(900).default(900),
  MAX_CODE_BUILD_TIMEOUT_SECONDS: z.coerce.number().int().positive().max(24 * 60 * 60).default(60 * 60),
  MAX_CODE_BUILD_MAX_ACTIVE_PER_USER: z.coerce.number().int().positive().max(5).default(1),
  MAX_CODE_BUILD_MAX_SOURCE_BYTES: z.coerce.number().int().positive().max(20 * 1024 * 1024).default(5 * 1024 * 1024),
  MAX_CODE_BUILD_ARTIFACT_MAX_BYTES: z.coerce.number().int().positive().max(200 * 1024 * 1024).default(150 * 1024 * 1024)
});

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid environment configuration', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

const config = parsed.data;

if (config.NODE_ENV === 'production' && !config.MAX_AUTH_SERVICE_TOKEN) {
  console.error('Invalid production authentication configuration', { missing: ['MAX_AUTH_SERVICE_TOKEN'] });
  process.exit(1);
}

export const env = config;
export const corsOrigins = [...new Set([...env.CORS_ORIGINS.split(',').map((origin) => origin.trim()).filter(Boolean), 'https://chat.max-ai.name.ng', 'https://teachers.max-ai.name.ng', 'https://schools.max-ai.name.ng'])];

const MAX_CHAT_VERCEL_ORIGIN = /^max-chat(?:-[a-z0-9]+(?:-[a-z0-9]+)*)?-megatron300924s-projects\.vercel\.app$/i;

export function isAllowedCorsOrigin(origin: string | undefined): boolean {
  if (!origin) return false;
  if (corsOrigins.includes(origin)) return true;
  try {
    const parsed = new URL(origin);
    return parsed.protocol === 'https:' &&
      parsed.origin === origin &&
      !parsed.username &&
      !parsed.password &&
      MAX_CHAT_VERCEL_ORIGIN.test(parsed.hostname);
  } catch {
    return false;
  }
}
