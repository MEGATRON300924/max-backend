import { app } from './app.js';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { prisma } from './lib/prisma.js';
import { flushDiagnosticsTelemetry } from './services/diagnostics-telemetry.service.js';
import { registerDiscordCommands } from './routes/discord.js';
import { removeExpiredCloudFiles } from './services/cloud.service.js';
import { startDiscordGateway, stopDiscordGateway } from './services/discord.gateway.js';
import { startProjectGenerationWorker, stopProjectGenerationWorker } from './services/project-generation-jobs.service.js';

const PROJECT_WORKSPACE_CLEANUP_INTERVAL_MS = 15 * 60 * 1000;
const SIMULATOR_CONVERSATION_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
const CLOUD_FILE_CLEANUP_INTERVAL_MS = 15 * 60 * 1000;

async function removeExpiredProjectWorkspaces() {
  try {
    const result = await prisma.projectWorkspace.deleteMany({ where: { expiresAt: { lte: new Date() } } });
    if (result.count) logger.info({ deletedWorkspaces: result.count }, 'Expired MAX project workspaces removed');
  } catch (error) {
    logger.warn({ errorType: error instanceof Error ? error.name : typeof error }, 'Expired project workspace cleanup failed');
  }
}

async function removeExpiredCloudFilesFromStorage() {
  try {
    const deleted = await removeExpiredCloudFiles();
    if (deleted) logger.info({ deletedCloudFiles: deleted }, 'Expired MAX Cloud files removed');
  } catch (error) {
    logger.warn({ errorType: error instanceof Error ? error.name : typeof error }, 'Expired MAX Cloud file cleanup failed');
  }
}

async function removeExpiredSimulatorConversations() {
  try {
    const result = await prisma.conversation.deleteMany({ where: { expiresAt: { lte: new Date() } } });
    if (result.count) logger.info({ deletedConversations: result.count }, 'Expired MAX simulator conversations removed');
  } catch (error) {
    logger.warn({ errorType: error instanceof Error ? error.name : typeof error }, 'Expired simulator conversation cleanup failed');
  }
}

void removeExpiredProjectWorkspaces();
void removeExpiredSimulatorConversations();
void removeExpiredCloudFilesFromStorage();
const projectWorkspaceCleanup = setInterval(() => void removeExpiredProjectWorkspaces(), PROJECT_WORKSPACE_CLEANUP_INTERVAL_MS);
projectWorkspaceCleanup.unref();
const simulatorConversationCleanup = setInterval(() => void removeExpiredSimulatorConversations(), SIMULATOR_CONVERSATION_CLEANUP_INTERVAL_MS);
simulatorConversationCleanup.unref();
const cloudFileCleanup = setInterval(() => void removeExpiredCloudFilesFromStorage(), CLOUD_FILE_CLEANUP_INTERVAL_MS);
cloudFileCleanup.unref();

const server = app.listen(env.PORT, () => {
  logger.info({ port: env.PORT, environment: env.NODE_ENV }, 'MAX backend started');
  startProjectGenerationWorker();
  startDiscordGateway();
  void registerDiscordCommands().catch((error) => {
    logger.error({ errorType: error instanceof Error ? error.name : typeof error, errorMessage: error instanceof Error ? error.message.slice(0, 700) : 'Unknown error' }, 'Discord command registration failed');
  });
});

// Log fatal process-level failures so they are visible in Render Live Tail.
// uncaughtExceptionMonitor preserves Node's default crash behavior.
process.on('uncaughtExceptionMonitor', (error, origin) => {
  logger.fatal({ err: error, origin }, 'Uncaught exception; process will terminate');
});

process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'Unhandled promise rejection; terminating process');
  // A process with an unhandled rejection is not considered safe to keep serving.
  setImmediate(() => process.exit(1));
});

const shutdown = async (signal: string) => {
  logger.info({ signal }, 'Shutdown requested');
  stopProjectGenerationWorker();
  clearInterval(projectWorkspaceCleanup);
  clearInterval(simulatorConversationCleanup);
  clearInterval(cloudFileCleanup);
  server.close(async () => {
    await stopDiscordGateway();
    await flushDiagnosticsTelemetry();
    await prisma.$disconnect();
    logger.info('MAX backend stopped');
    process.exit(0);
  });
};

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
