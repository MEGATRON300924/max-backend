import { prisma } from '../lib/prisma.js';
import { ApiError } from '../middleware/errors.js';
import { executeTool } from './tools.service.js';
import { recordAuditEvent } from './audit.service.js';

const DEFAULT_TTL_MS = 5 * 60 * 1000;

function confirmationTime(value: unknown, timeZone?: string) {
  if (typeof value !== 'string') return null;
  const hasOffset = /[zZ]|[+-]\\d{2}:?\\d{2}$/.test(value);
  if (!hasOffset) return value.replace('T', ' ') + (timeZone ? ` (${timeZone})` : '');
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(date);
}

const actionSelect = {
  id: true,
  userId: true,
  conversationId: true,
  interactionId: true,
  callId: true,
  toolName: true,
  arguments: true,
  status: true,
  expiresAt: true,
  createdAt: true,
  confirmedAt: true
} as const;

type PendingActionContext = {
  conversationId: string;
  interactionId: string;
  callId: string;
  modelProfile?: 'general' | 'student' | 'code';
  model?: string;
};

const MODEL_PROFILE_KEY = '__maxModelProfile';
const MODEL_NAME_KEY = '__maxModel';

function unpackPendingAction<T extends { arguments: unknown }>(action: T) {
  const stored = action.arguments && typeof action.arguments === 'object' && !Array.isArray(action.arguments)
    ? { ...(action.arguments as Record<string, unknown>) }
    : {};
  const profile = stored[MODEL_PROFILE_KEY];
  const model = stored[MODEL_NAME_KEY];
  delete stored[MODEL_PROFILE_KEY];
  delete stored[MODEL_NAME_KEY];
  return {
    ...action,
    arguments: stored,
    modelProfile: (profile === 'student' || profile === 'code' ? profile : 'general') as 'general' | 'student' | 'code',
    model: typeof model === 'string' && model ? model : undefined
  };
}

function formatDateTime(value: unknown) {
  if (typeof value !== 'string') return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('en', {
    dateStyle: 'medium',
    timeStyle: 'short'
  }).format(date);
}

export function formatConfirmationSummary(toolName: string, args: Record<string, unknown>) {
  if (toolName === 'hosting.plugins.install') {
    const plugin = String(args.pluginName || "the selected plugin");
    const version = typeof args.version === "string" && args.version ? " " + args.version : "";
    return `Install ${plugin}${version} on server ${String(args.resourceId || "the selected server")}`;
  }
  if (toolName === 'hosting.config.write') {
    return `Update ${String(args.filePath || "the selected configuration file")} on server ${String(args.resourceId || "the selected server")} with a backup`;
  }
  if (toolName === 'hosting.server.control') {
    return `${String(args.action || "Control")} server ${String(args.resourceId || "the selected server")}`;
  }
  if (toolName === 'linear.issue.create') {
    const title = String(args.title || 'the requested issue');
    const teamId = String(args.teamId || 'the selected team');
    return 'Create Linear issue “' + title + '” in team ' + teamId;
  }
  if (toolName === 'linear.issue.update') {
    const issueId = String(args.issueId || 'the selected issue');
    const fields = Object.keys(args).filter((key) => key !== 'issueId').join(', ');
    return 'Update Linear issue ' + issueId + (fields ? ': ' + fields : '');
  }
  if (toolName === 'linear.comment.create') {
    const issueId = String(args.issueId || 'the selected issue');
    const body = String(args.body || '').trim();
    const excerpt = body.length > 100 ? body.slice(0, 97) + '…' : body;
    return 'Comment on Linear issue ' + issueId + (excerpt ? ': “' + excerpt + '”' : '');
  }
  if (toolName === 'notion.blocks.append') {
    const count = Array.isArray(args.children) ? args.children.length : 0;
    return 'Append ' + count + ' content block' + (count === 1 ? '' : 's') + ' to Notion block ' + String(args.blockId || 'the selected page');
  }
  if (toolName === 'notion.block.update') {
    const patch = typeof args.patch === 'object' && args.patch !== null ? Object.keys(args.patch as Record<string, unknown>).join(', ') : 'the selected fields';
    return 'Update Notion block ' + String(args.blockId || 'the selected block') + ': ' + patch;
  }
  if (toolName === 'notion.page.create') {
    const properties = typeof args.properties === 'object' && args.properties !== null ? args.properties as Record<string, unknown> : {};
    const titleProperty = Object.values(properties).find((value) => value && typeof value === 'object' && Array.isArray((value as Record<string, unknown>).title)) as Record<string, unknown> | undefined;
    const titleParts = Array.isArray(titleProperty?.title) ? titleProperty.title as Array<Record<string, unknown>> : [];
    const title = titleParts.map((part) => {
      const text = part.text && typeof part.text === 'object' ? (part.text as Record<string, unknown>).content : undefined;
      return typeof text === 'string' ? text : '';
    }).join('').trim();
    return title ? 'Create Notion page “' + title + '” in the selected location' : 'Create a Notion page in the selected location';
  }
  if (toolName === 'notion.page.update') {
    const pageId = String(args.pageId || 'the selected page');
    const fields = Object.keys(args).filter((key) => key !== 'pageId').join(', ');
    return 'Update Notion page ' + pageId + (fields ? ': ' + fields : '');
  }
  if (toolName === 'home.execute') {
    const parameters = typeof args.parameters === 'object' && args.parameters !== null ? args.parameters as Record<string, unknown> : {};
    const action = String(args.action || '').toLowerCase();
    const device = String(parameters.deviceName || parameters.currentName || args.targetId || 'the selected device');
    const newName = String(parameters.newName || parameters.new_name || parameters.nameToSet || '');
    if (/rename|set_device_name|change_device_name/.test(action)) return newName ? `Rename ${device} to “${newName}”` : `Rename ${device}`;
    if (/power_off|turn_off|switch_off|device_off/.test(action)) return `Turn off ${device}`;
    if (/power_on|turn_on|switch_on|device_on/.test(action)) return `Turn on ${device}`;
    return `Run the requested MAX Home action on ${device}`;
  }
  if (!toolName.startsWith('calendar.')) return null;
  const event = typeof args.event === 'object' && args.event !== null ? args.event as Record<string, unknown> : {};
  const context = typeof args.confirmationContext === 'object' && args.confirmationContext !== null ? args.confirmationContext as Record<string, unknown> : {};
  const summary = typeof context.summary === 'string' ? context.summary : typeof event.summary === 'string' ? event.summary : 'this event';
  const contextStart = typeof context.start === 'object' && context.start !== null ? context.start as Record<string, unknown> : null;
  const contextEnd = typeof context.end === 'object' && context.end !== null ? context.end as Record<string, unknown> : null;
  const eventTimeZone = typeof contextStart?.timeZone === 'string' ? contextStart.timeZone : typeof (event.start as any)?.timeZone === 'string' ? (event.start as any).timeZone : undefined;
  if (toolName === 'calendar.create') {
    const start = contextStart?.dateTime ?? (typeof event.start === 'object' && event.start !== null ? (event.start as Record<string, unknown>).dateTime : null);
    const end = contextEnd?.dateTime ?? (typeof event.end === 'object' && event.end !== null ? (event.end as Record<string, unknown>).dateTime : null);
    const when = start ? ` on ${confirmationTime(start, eventTimeZone)}${end ? `–${confirmationTime(end, eventTimeZone)}` : ''}` : '';
    return `Create “${summary}”${when}`;
  }
  if (toolName === 'calendar.update') {
    const changes = Object.keys(event).filter((key) => key !== 'id').join(', ');
    const start = contextStart?.dateTime ?? null;
    const end = contextEnd?.dateTime ?? null;
    const when = start ? ` (${confirmationTime(start, eventTimeZone)}${end ? `–${confirmationTime(end, eventTimeZone)}` : ''})` : '';
    return `Update “${summary}”${when}${changes ? `: ${changes}` : ''}`;
  }
  if (toolName === 'calendar.delete') return `Delete “${summary}”`;
  return null;
}

export async function createPendingAction(
  userId: string,
  toolName: string,
  argumentsValue: Record<string, unknown>,
  context: PendingActionContext
) {
  const expiresAt = new Date(Date.now() + DEFAULT_TTL_MS);
  const action = await prisma.pendingAction.create({
    data: {
      userId,
      conversationId: context.conversationId,
      interactionId: context.interactionId,
      callId: context.callId,
      toolName,
      arguments: JSON.parse(JSON.stringify({ ...argumentsValue, [MODEL_PROFILE_KEY]: context.modelProfile ?? 'general', [MODEL_NAME_KEY]: context.model ?? null })),
      expiresAt
    },
    select: actionSelect
  });

  await recordAuditEvent({
    userId,
    eventType: 'confirmation',
    action: 'created',
    resourceType: 'pending_action',
    resourceId: action.id,
    status: 'PENDING',
    metadata: { toolName, conversationId: context.conversationId }
  });

  return { ...unpackPendingAction(action), confirmationSummary: formatConfirmationSummary(toolName, argumentsValue) };
}

export async function getPendingAction(userId: string, actionId: string) {
  const action = await prisma.pendingAction.findFirst({
    where: { id: actionId, userId },
    select: actionSelect
  });

  if (!action) throw new ApiError(404, 'CONFIRMATION_NOT_FOUND', 'Confirmation request was not found');

  if (action.status === 'PENDING' && action.expiresAt.getTime() <= Date.now()) {
    await prisma.pendingAction.update({ where: { id: action.id }, data: { status: 'EXPIRED' } });
    await recordAuditEvent({
      userId,
      eventType: 'confirmation',
      action: 'expired',
      resourceType: 'pending_action',
      resourceId: action.id,
      status: 'EXPIRED',
      metadata: { toolName: action.toolName }
    });
    throw new ApiError(410, 'CONFIRMATION_EXPIRED', 'Confirmation request has expired');
  }

  const unpacked = unpackPendingAction(action);
  return {
    ...unpacked,
    confirmationSummary: formatConfirmationSummary(action.toolName, unpacked.arguments as Record<string, unknown>)
  };
}

export async function confirmPendingAction(userId: string, actionId: string) {
  const action = await getPendingAction(userId, actionId);

  if (action.status !== 'PENDING') {
    throw new ApiError(409, 'CONFIRMATION_NOT_PENDING', 'Confirmation request is no longer pending');
  }

  const confirmed = await prisma.pendingAction.updateMany({
    where: { id: action.id, userId, status: 'PENDING' },
    data: { status: 'CONFIRMED', confirmedAt: new Date() }
  });

  if (confirmed.count !== 1) {
    throw new ApiError(409, 'CONFIRMATION_NOT_PENDING', 'Confirmation request is no longer pending');
  }

  const result = await prisma.pendingAction.findUniqueOrThrow({ where: { id: action.id }, select: actionSelect });
  await recordAuditEvent({
    userId,
    eventType: 'confirmation',
    action: 'confirmed',
    resourceType: 'pending_action',
    resourceId: action.id,
    status: 'CONFIRMED',
    metadata: { toolName: action.toolName }
  });
  return {
    ...unpackPendingAction(result),
    confirmationSummary: formatConfirmationSummary(result.toolName, action.arguments as Record<string, unknown>)
  };
}

export async function executeConfirmedAction(userId: string, authSubject: string, actionId: string, authAccessToken?: string, timezone?: string | null) {
  const action = await getPendingAction(userId, actionId);

  if (action.status !== 'CONFIRMED') {
    throw new ApiError(409, 'CONFIRMATION_NOT_EXECUTABLE', 'Confirmation request must be confirmed before execution');
  }

  const claimed = await prisma.pendingAction.updateMany({
    where: { id: action.id, userId, status: 'CONFIRMED' },
    data: { status: 'EXECUTING' }
  });

  if (claimed.count !== 1) {
    throw new ApiError(409, 'CONFIRMATION_ALREADY_EXECUTING', 'Confirmation request is already being executed');
  }

  await recordAuditEvent({
    userId,
    eventType: 'confirmation',
    action: 'execution_started',
    resourceType: 'pending_action',
    resourceId: action.id,
    status: 'EXECUTING',
    metadata: { toolName: action.toolName }
  });

  try {
    const startedAt = Date.now();
    const result = await executeTool(action.toolName, {
      userId,
      conversationId: action.conversationId,
      authSubject,
      authAccessToken,
      timezone,
      confirmed: true
    }, action.arguments);

    const completed = await prisma.pendingAction.update({
      where: { id: action.id },
      data: { status: 'COMPLETED' },
      select: actionSelect
    });

    await recordAuditEvent({
      userId,
      eventType: 'confirmation',
      action: 'execution_completed',
      resourceType: 'pending_action',
      resourceId: action.id,
      status: 'COMPLETED',
      metadata: { toolName: action.toolName, durationMs: Date.now() - startedAt }
    });

    return { action: { ...unpackPendingAction(completed), modelProfile: action.modelProfile, model: action.model, arguments: action.arguments }, result };
  } catch (error) {
    await prisma.pendingAction.update({
      where: { id: action.id },
      data: { status: 'FAILED' }
    });
    await recordAuditEvent({
      userId,
      eventType: 'confirmation',
      action: 'execution_failed',
      resourceType: 'pending_action',
      resourceId: action.id,
      status: 'FAILED',
      metadata: { toolName: action.toolName, errorType: error instanceof Error ? error.name : 'unknown' }
    });
    throw error;
  }
}

export async function cancelPendingAction(userId: string, actionId: string) {
  const action = await getPendingAction(userId, actionId);

  if (action.status !== 'PENDING') {
    throw new ApiError(409, 'CONFIRMATION_NOT_PENDING', 'Confirmation request is no longer pending');
  }

  const cancelled = await prisma.pendingAction.updateMany({
    where: { id: action.id, userId, status: 'PENDING' },
    data: { status: 'CANCELLED' }
  });

  if (cancelled.count !== 1) {
    throw new ApiError(409, 'CONFIRMATION_NOT_PENDING', 'Confirmation request is no longer pending');
  }

  await recordAuditEvent({
    userId,
    eventType: 'confirmation',
    action: 'cancelled',
    resourceType: 'pending_action',
    resourceId: action.id,
    status: 'CANCELLED',
    metadata: { toolName: action.toolName }
  });

  return { id: action.id, status: 'CANCELLED' as const };
}
