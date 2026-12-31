import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import pinoHttp from 'pino-http';
import { env, isAllowedCorsOrigin } from './config/env.js';
import { logger } from './config/logger.js';
import { correlationMiddleware } from './middleware/correlation.js';
import { errorHandler, notFoundHandler } from './middleware/errors.js';
import { healthRouter } from './routes/health.js';
import { profileRouter } from './routes/profile.js';
import { publicProfilesRouter } from './routes/public-profiles.js';
import { conversationsRouter } from './routes/conversations.js';
import { maxCodeRouter } from './routes/max-code.js';
import { groupChatsRouter } from './routes/group-chats.js';
import { memoriesRouter, oauthMemoryRouter } from './routes/memories.js';
import { homeRouter } from './routes/home.js';
import { ecosystemRouter } from './routes/ecosystem.js';
import { confirmationsRouter } from './routes/confirmations.js';
import { voiceRouter } from './routes/voice.js';
import { cloudRouter } from './routes/cloud.js';
import { browserRouter } from './routes/browser.js';
import { footballRouter } from './routes/football.js';
import { connectRouter } from './routes/connect.js';
import { securityRouter } from './routes/security.js';
import { payRouter } from './routes/pay.js';
import { storeRouter } from './routes/store.js';
import { studioRouter } from './routes/studio.js';
import { osRouter } from './routes/os.js';
import { tvRouter } from './routes/tv.js';
import { devicesRouter } from './routes/devices.js';
import { eventsRouter } from './routes/events.js';
import { mediaRouter } from './routes/media.js';
import { tvDeviceRouter } from './routes/tv-device.js';
import { profilesRouter } from './routes/profiles.js';
import { visionRouter } from './routes/vision.js';
import { homeEventsRouter } from './routes/home-events.js';
import { maxHomeCoreRouter } from './routes/home-core.js';
import { maxAuthProxyRouter } from './routes/max-auth-proxy.js';
import { personalizationRouter } from './routes/personalization.js';
import { filesRouter } from './routes/files.js';
import { projectsRouter } from './routes/projects.js';
import { projectBuildsRouter, projectBuildWorkerRouter } from './routes/project-builds.js';
import { codeExecutionUserRouter, codeExecutionWorkerRouter } from './routes/code-execution.js';
import { schoolsRouter } from './routes/schools.js';
import { schoolAdminRouter } from './routes/school-admin.js';
import { schoolOrganisationSyncRouter } from './routes/school-organisation-sync.js';
import { schoolMembershipRouter } from './routes/school-membership.js';
import { schoolCollaborationRouter } from './routes/school-collaboration.js';
import { schoolLearningRouter } from './routes/school-learning.js';
import { schoolAssessmentsRouter } from './routes/school-assessments.js';
import { schoolAnnouncementsRouter } from './routes/school-announcements.js';
import { schoolQuizzesRouter } from './routes/school-quizzes.js';
import { schoolTimetableRouter } from './routes/school-timetable.js';
import { imagesRouter } from './routes/images.js';
import { discordRouter } from './routes/discord.js';
import { guestChatRouter } from './routes/guest-chat.js';
import { vyraniumRouter } from './routes/vyranium.js';
import { sanitizeDiagnosticPath } from './middleware/diagnostics.js';
import { diagnosticsTelemetryMiddleware } from './middleware/diagnostics-telemetry.js';

export const app = express();

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet());
app.use(cors({
  origin(origin, callback) {
    if (isAllowedCorsOrigin(origin)) return callback(null, true);
    // Non-browser/server-to-server requests have no Origin header and do not
    // need CORS response headers. Unapproved browser origins get no CORS grant.
    return callback(null, false);
  },
  credentials: true
}));
app.use(express.json({
  limit: '2mb',
  verify: (req, _res, buffer) => {
    if (req.url?.startsWith(`${env.API_PREFIX}/discord/interactions`)) {
      (req as express.Request & { rawBody?: Buffer }).rawBody = Buffer.from(buffer);
    }
  }
}));
app.use(express.urlencoded({ extended: false, limit: '2mb' }));
app.use(correlationMiddleware);
app.use(diagnosticsTelemetryMiddleware);
app.use(pinoHttp({
  logger,
  serializers: {
    // Never serialize request headers or query strings into application logs.
    req: (req) => ({
      id: req.id,
      method: req.method,
      path: typeof req.url === 'string'
        ? sanitizeDiagnosticPath(req.url.split('?')[0])
        : undefined
    }),
    // Pino's default error serializer includes message and stack. Keep only the class.
    err: (err) => ({ type: err instanceof Error ? err.name : typeof err }),
    res: (res) => ({ statusCode: res.statusCode })
  },
  customProps: (_req, res) => ({
    event: 'http.request',
    correlationId: res.locals.correlationId
  }),
  customLogLevel: (_req, res, err) => {
    if (err || res.statusCode >= 500) return 'error';
    if (res.statusCode >= 400) return 'warn';
    return 'info';
  },
  customSuccessMessage: (req, res) => `${req.method} ${req.path} completed with ${res.statusCode}`,
  // Do not include err.message: upstream errors can contain provider payloads or secrets.
  customErrorMessage: (req, res) => `${req.method} ${req.path} failed with ${res.statusCode}`
}));

app.get('/', (_req, res) => {
  res.json({
    success: true,
    data: {
      name: 'MAX AI Ecosystem Backend',
      version: '1.0.0',
      api: env.API_PREFIX,
      status: 'operational'
    },
    correlationId: res.locals.correlationId
  });
});

app.use('/health', healthRouter);
app.use(`${env.API_PREFIX}/health`, healthRouter);
app.use(`${env.API_PREFIX}/auth`, maxAuthProxyRouter);
app.use(`${env.API_PREFIX}/discord`, discordRouter);
app.use(`${env.API_PREFIX}/guest`, guestChatRouter);
app.use(`${env.API_PREFIX}/integrations/vyranium`, vyraniumRouter);
app.use(`${env.API_PREFIX}/profile`, profileRouter);
app.use(`${env.API_PREFIX}/public-profiles`, publicProfilesRouter);
app.use(`${env.API_PREFIX}/personalization`, personalizationRouter);
app.use(`${env.API_PREFIX}/files`, filesRouter);
app.use(`${env.API_PREFIX}/projects`, projectsRouter);
app.use(`${env.API_PREFIX}/projects/builds`, projectBuildsRouter);
app.use(`${env.API_PREFIX}/internal/builds`, projectBuildWorkerRouter);
app.use(`${env.API_PREFIX}/code-execution`, codeExecutionUserRouter);
app.use(`${env.API_PREFIX}/internal/code-execution`, codeExecutionWorkerRouter);
app.use(`${env.API_PREFIX}/school-organisations`, schoolOrganisationSyncRouter);
app.use(`${env.API_PREFIX}/schools`, schoolsRouter);
app.use(`${env.API_PREFIX}/schools`, schoolAdminRouter);
app.use(`${env.API_PREFIX}/schools`, schoolMembershipRouter);
app.use(`${env.API_PREFIX}/schools`, schoolCollaborationRouter);
app.use(`${env.API_PREFIX}/schools`, schoolLearningRouter);
app.use(`${env.API_PREFIX}/schools`, schoolAssessmentsRouter);
app.use(`${env.API_PREFIX}/schools`, schoolAnnouncementsRouter);
app.use(`${env.API_PREFIX}/schools`, schoolQuizzesRouter);
app.use(`${env.API_PREFIX}/schools`, schoolTimetableRouter);
app.use(`${env.API_PREFIX}/images`, imagesRouter);
app.use(`${env.API_PREFIX}/conversations`, conversationsRouter);
app.use(`${env.API_PREFIX}/max-code`, maxCodeRouter);
app.use(`${env.API_PREFIX}/group-chats`, groupChatsRouter);
app.use(`${env.API_PREFIX}/memories`, memoriesRouter);
app.use(`${env.API_PREFIX}/memory`, oauthMemoryRouter);
app.use(`${env.API_PREFIX}/home`, homeRouter);
app.use(`${env.API_PREFIX}/ecosystem`, ecosystemRouter);
app.use(`${env.API_PREFIX}/confirmations`, confirmationsRouter);
app.use(`${env.API_PREFIX}/voice`, voiceRouter);
app.use(`${env.API_PREFIX}/cloud`, cloudRouter);
app.use(`${env.API_PREFIX}/browser`, browserRouter);
app.use(`${env.API_PREFIX}/football`, footballRouter);
app.use(`${env.API_PREFIX}/connect`, connectRouter);
app.use(`${env.API_PREFIX}/security`, securityRouter);
app.use(`${env.API_PREFIX}/pay`, payRouter);
app.use(`${env.API_PREFIX}/store`, storeRouter);
app.use(`${env.API_PREFIX}/studio`, studioRouter);
app.use(`${env.API_PREFIX}/os`, osRouter);
app.use(`${env.API_PREFIX}/tv`, tvRouter);
app.use(`${env.API_PREFIX}/devices`, devicesRouter);
app.use(`${env.API_PREFIX}/events`, eventsRouter);
app.use(`${env.API_PREFIX}/media`, mediaRouter);
app.use(`${env.API_PREFIX}/tv/device`, tvDeviceRouter);
app.use(`${env.API_PREFIX}/profiles`, profilesRouter);
app.use(`${env.API_PREFIX}/vision`, visionRouter);
app.use(`${env.API_PREFIX}/home/events`, homeEventsRouter);
app.use(`${env.API_PREFIX}/home/core`, maxHomeCoreRouter);

app.use(notFoundHandler);
app.use(errorHandler);
