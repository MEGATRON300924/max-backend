import { z } from 'zod';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { prisma } from '../lib/prisma.js';
import { ApiError } from '../middleware/errors.js';
import { listHomes, listHomeResource, listHomeDevices, executeHomeAction, listFamilyMembers, sendFamilyMessage } from './home.service.js';
import type { GeminiFunctionDeclaration } from './ai.service.js';
import { recordAuditEvent } from './audit.service.js';
import { env } from '../config/env.js';
import { maxAuthGoogleRequest, resolveMaxAuthGoogleUserId } from './max-auth-google.service.js';
import { maxAuthSpotifyRequest, maxAuthSpotifySavedTracks, maxAuthSpotifyPlaylists } from './max-auth-spotify.service.js';
import { searchWeb, openWeb } from './browser.service.js';
import { cloudUsage, listCloudFiles, saveCloudFile, deleteCloudFile } from './cloud.service.js';
import { storeService } from './store.service.js';
import { generateStudioAsset } from './studio.service.js';
import { tvSearch, tvAssistant } from './tv.service.js';
import { getGithubFile, inspectGithubRepository, createGithubPullRequest } from './github.service.js';
import { getHotelOverview, listHotelGuests, listHotelRegistrations, listHotelRequests } from './hotels.service.js';
import { maxAuthService } from './max-auth.service.js';
import { discoverMaxConnectServices, provisionMaxConnectAccount } from './max-connect.service.js';

async function maxAuthUserGet(accessToken: string | undefined, path: string) {
  if (!accessToken) throw new ApiError(401, 'MAX_AUTH_REQUIRED', 'Sign in with your MAX Auth account to use this connected service.');
  const authBase = env.MAX_AUTH_API_URL.endsWith('/') ? env.MAX_AUTH_API_URL.slice(0, -1) : env.MAX_AUTH_API_URL;
  const response = await fetch(authBase + path, {
    method: 'GET',
    headers: { Authorization: 'Bearer ' + accessToken, Accept: 'application/json' },
    cache: 'no-store',
    signal: AbortSignal.timeout(12000)
  });
  const payload = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, payload };
}

type ToolContext = {
  userId: string;
  conversationId?: string;
  authSubject?: string;
  displayName?: string | null;
  confirmed?: boolean;
  authAccessToken?: string;
  scopes?: string[];
  timezone?: string | null;
  tier?: string | null;
  simulation?: Record<string, unknown>;
};

type PartnerLink = {
  id: string;
  partnerCustomerId: string;
  externalAccountId?: string | null;
  consentedScopes: string[];
  partner: {
    applicationId: string;
    name: string;
    connectorBaseUrl: string | null;
    approvedScopes: string[];
    businessId: string;
    businessName: string;
  };
};

function isPrivateIpv4(address: string) {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const [a = 0, b = 0, c = 0] = parts;
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 0 || b === 2 || b === 168)) ||
    (a === 198 && (b === 18 || b === 19 || b === 51)) ||
    (a === 203 && b === 0 && c === 113) ||
    (a === 100 && b >= 64 && b <= 127);
}

function isPrivateIpv6(address: string) {
  const value = address.toLowerCase();
  return value === "::" || value === "::1" || value.startsWith("::ffff:") || value.startsWith("fc") ||
    value.startsWith("fd") || value.startsWith("fe8") || value.startsWith("fe9") ||
    value.startsWith("fea") || value.startsWith("feb") || value.startsWith("fec") || value.startsWith("ff") ||
    value.startsWith("2001:db8:");
}

async function assertPublicPartnerConnectorUrl(raw: string) {
  let url: URL;
  try { url = new URL(raw); } catch { throw new ApiError(400, "PARTNER_CONNECTOR_URL_INVALID", "The approved partner connector URL is invalid."); }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new ApiError(403, "PARTNER_CONNECTOR_URL_REJECTED", "Partner connectors must use a public HTTPS URL without embedded credentials, query strings or fragments.");
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!hostname || hostname === "localhost" || hostname.endsWith(".localhost") ||
      hostname.endsWith(".local") || hostname.endsWith(".internal") || isIP(hostname)) {
    throw new ApiError(403, "PARTNER_CONNECTOR_HOST_REJECTED", "Private, local and IP-literal partner connector hosts are not allowed.");
  }
  let addresses: Array<{ address: string; family: number }>;
  try { addresses = await lookup(hostname, { all: true, verbatim: true }); }
  catch { throw new ApiError(502, "PARTNER_CONNECTOR_DNS_FAILED", "MAX could not resolve the approved partner connector host."); }
  if (!addresses.length || addresses.some((item) => item.family === 4 ? isPrivateIpv4(item.address) : isPrivateIpv6(item.address))) {
    throw new ApiError(403, "PARTNER_CONNECTOR_HOST_REJECTED", "The partner connector host resolves to a private or reserved network address.");
  }
  return url.toString().replace(/\/+$/, "");
}

function assertSafePartnerFilePath(value: string) {
  const normalized = value.replace(/\\/g, "/").trim();
  const segments = normalized.split("/").filter(Boolean);
  if (!normalized || normalized.includes("\0") || segments.includes("..") ||
      /(?:^|\/)(?:\.env(?:\..*)?|\.ssh|id_rsa|id_ed25519|[^/]*\.(?:pem|key|p12|pfx)|credentials?|secrets?)(?:\/|$)/i.test(normalized)) {
    throw new ApiError(403, "HOSTING_FILE_PATH_REJECTED", "This path is not permitted for MAX to access.");
  }
  return normalized;
}

async function getPartnerLink(context: ToolContext, linkId: string) {
  const userId = context.authSubject || context.userId;
  const response = await maxAuthService.partnerLinks<{ links: PartnerLink[] }>(userId);
  const link = response.links?.find((item) => item.id === linkId);
  if (!link) throw new ApiError(403, "HOSTING_ACCOUNT_NOT_LINKED", "This hosting account is not linked to the signed-in MAX user.");
  if (!link.partner.connectorBaseUrl) throw new ApiError(503, "PARTNER_CONNECTOR_NOT_CONFIGURED", "This partner has not configured its connector endpoint.");
  return link;
}

async function callPartnerConnector(
  context: ToolContext,
  link: PartnerLink,
  operation: string,
  resourceId: string | undefined,
  method: "GET" | "POST" | "PUT",
  path: string,
  body?: Record<string, unknown>,
  query?: Record<string, string | number | undefined>
) {
  if (!context.conversationId) throw new ApiError(400, "CONVERSATION_CONTEXT_REQUIRED", "A conversation context is required for hosting operations.");
  const userId = context.authSubject || context.userId;
  const tokenContext = await maxAuthService.partnerConnectorToken<{ connectorBaseUrl: string; token: string; expiresIn: number }>(userId, {
    applicationId: link.partner.applicationId,
    linkId: link.id,
    ...(resourceId ? { resourceId } : {}),
    operation,
    conversationId: context.conversationId,
    confirmed: Boolean(context.confirmed)
  });
  const baseUrl = await assertPublicPartnerConnectorUrl(tokenContext.connectorBaseUrl);
  const target = new URL(baseUrl + path);
  for (const [key, value] of Object.entries(query ?? {})) if (value !== undefined) target.searchParams.set(key, String(value));
  const response = await fetch(target, {
    method,
    headers: { Accept: "application/json", Authorization: "Bearer " + tokenContext.token, ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(15000)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const code = typeof payload?.error?.code === "string" && /^[A-Z0-9_]{1,80}$/.test(payload.error.code) ? payload.error.code : "PARTNER_CONNECTOR_FAILED";
    throw new ApiError(response.status, code, "The hosting provider could not complete this operation.");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new ApiError(502, "PARTNER_CONNECTOR_RESPONSE_INVALID", "The hosting provider returned an invalid response.");
  const data = payload.data ?? payload;
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new ApiError(502, "PARTNER_CONNECTOR_RESPONSE_INVALID", "The hosting provider returned an invalid response.");
  return data;
}

const hostingLinkListInput = z.object({}).strict();
const hostingLinkInput = z.object({ linkId: z.string().uuid() }).strict();
const hostingServerInput = z.object({ linkId: z.string().uuid(), resourceId: z.string().trim().min(1).max(180) }).strict();
const hostingConsoleInput = z.object({ linkId: z.string().uuid(), resourceId: z.string().trim().min(1).max(180), limit: z.number().int().min(1).max(200).default(100) }).strict();
const hostingFilesInput = z.object({ linkId: z.string().uuid(), resourceId: z.string().trim().min(1).max(180), path: z.string().trim().min(1).max(1000).default("/") }).strict();
const hostingPluginInput = z.object({ linkId: z.string().uuid(), resourceId: z.string().trim().min(1).max(180), pluginName: z.string().trim().min(1).max(120), version: z.string().trim().max(80).optional() }).strict();
const hostingConfigInput = z.object({ linkId: z.string().uuid(), resourceId: z.string().trim().min(1).max(180), filePath: z.string().trim().min(1).max(1000), content: z.string().max(50000), backup: z.boolean().default(true) }).strict();
const hostingControlInput = z.object({ linkId: z.string().uuid(), resourceId: z.string().trim().min(1).max(180), action: z.enum(["start", "stop", "restart"]) }).strict();

async function ensureGithubRepositoryLinked(context: ToolContext, owner: string, repo: string) {
  if (!context.authSubject) throw new ApiError(401, 'GITHUB_MAX_ACCOUNT_REQUIRED', 'Sign in to MAX Auth before using GitHub.');
  const response = await maxAuthUserGet(context.authAccessToken, '/connected-accounts/github/repos');
  if (!response.ok) {
    const code = String(response.payload?.error?.code || response.payload?.code || 'GITHUB_ACCOUNT_REQUEST_FAILED');
    const message = String(response.payload?.error?.message || response.payload?.message || 'MAX Auth could not verify the connected GitHub account.');
    throw new ApiError(response.status, code, message);
  }
  const data = response.payload?.data ?? response.payload;
  const repositories = data?.repos ?? data?.repositories ?? data;
  if (!Array.isArray(repositories)) throw new ApiError(502, 'GITHUB_REPOSITORY_LIST_INVALID', 'MAX Auth returned an invalid GitHub repository list.');
  const fullName = owner + '/' + repo;
  const linked = repositories.some((item: any) => {
    const candidate = typeof item?.full_name === 'string' ? item.full_name
      : typeof item?.fullName === 'string' ? item.fullName
      : typeof item?.name === 'string' && typeof item?.owner?.login === 'string' ? item.owner.login + '/' + item.name
      : '';
    return candidate.toLowerCase() === fullName.toLowerCase();
  });
  if (!linked) throw new ApiError(403, 'GITHUB_REPOSITORY_NOT_LINKED', 'This repository is not visible to the GitHub account connected to this MAX Auth user.');
}

export type MaxTool = {
  name: string;
  capability: string;
  description: string;
  enabled: boolean;
  requiresConfirmation: boolean;
  declaration: GeminiFunctionDeclaration;
};

const githubFileInput = z.object({ owner: z.string().trim().min(1).max(100), repo: z.string().trim().min(1).max(100), path: z.string().trim().min(1).max(400), ref: z.string().trim().max(200).optional() });
const githubRepositoryInput = z.object({ owner: z.string().trim().min(1).max(100), repo: z.string().trim().min(1).max(100) });
const integrationConnectInput = z.object({ provider: z.enum(['google', 'youtube_music', 'spotify', 'discord', 'microsoft', 'github', 'notion', 'linear', 'slack', 'trello', 'zoom']) });

const trelloId = z.string().trim().min(6).max(64).regex(/^[A-Za-z0-9_-]+$/);
const trelloBoardsInput = z.object({ limit: z.number().int().min(1).max(100).optional() }).strict();
const trelloBoardInput = z.object({ boardId: trelloId, limit: z.number().int().min(1).max(100).optional() }).strict();
const trelloCardInput = z.object({ cardId: trelloId }).strict();
const trelloSearchInput = z.object({ query: z.string().trim().min(2).max(200), limit: z.number().int().min(1).max(100).optional() }).strict();
const trelloCreateCardInput = z.object({ listId: trelloId, name: z.string().trim().min(1).max(500), description: z.string().max(10000).optional(), due: z.string().datetime().optional() }).strict();
const trelloUpdateCardInput = z.object({ cardId: trelloId, name: z.string().trim().min(1).max(500).optional(), description: z.string().max(10000).optional(), listId: trelloId.optional(), due: z.string().datetime().nullable().optional(), dueComplete: z.boolean().optional() }).strict().refine(v => Object.keys(v).some(k => k !== 'cardId'));
const trelloCommentInput = z.object({ cardId: trelloId, text: z.string().trim().min(1).max(10000) }).strict();

const zoomMeetingId = z.string().trim().min(1).max(128);
const zoomMeetingsListInput = z.object({ type: z.enum(['upcoming', 'scheduled', 'live', 'previous_meetings']).optional(), page_size: z.number().int().min(1).max(100).optional(), next_page_token: z.string().max(512).optional() }).strict();
const zoomMeetingInput = z.object({ meetingId: zoomMeetingId }).strict();
const zoomParticipantsInput = z.object({ meetingId: zoomMeetingId, page_size: z.number().int().min(1).max(100).optional(), next_page_token: z.string().max(512).optional() }).strict();
const zoomMeetingCreateInput = z.object({
  topic: z.string().trim().min(1).max(200),
  startTime: z.string().datetime({ offset: true }).optional(),
  duration: z.number().int().min(1).max(1440).default(30),
  timezone: z.string().trim().min(1).max(80).optional(),
  agenda: z.string().max(2000).optional(),
  waitingRoom: z.boolean().optional(),
  passcode: z.string().min(1).max(10).optional(),
  authentication: z.boolean().optional(),
  muteUponEntry: z.boolean().optional(),
  joinBeforeHost: z.boolean().optional(),
  hostVideo: z.boolean().optional(),
  participantVideo: z.boolean().optional(),
  autoRecording: z.enum(['none', 'local', 'cloud']).optional()
}).strict();
const zoomMeetingUpdateInput = z.object({
  meetingId: zoomMeetingId,
  topic: z.string().trim().min(1).max(200).optional(),
  startTime: z.string().datetime({ offset: true }).optional(),
  duration: z.number().int().min(1).max(1440).optional(),
  timezone: z.string().trim().min(1).max(80).optional(),
  agenda: z.string().max(2000).optional(),
  waitingRoom: z.boolean().optional(),
  passcode: z.string().min(1).max(10).optional(),
  authentication: z.boolean().optional(),
  muteUponEntry: z.boolean().optional(),
  joinBeforeHost: z.boolean().optional(),
  hostVideo: z.boolean().optional(),
  participantVideo: z.boolean().optional(),
  autoRecording: z.enum(['none', 'local', 'cloud']).optional()
}).strict().refine(v => Object.keys(v).some(k => k !== 'meetingId'));
const zoomRecordingsInput = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), page_size: z.number().int().min(1).max(100).optional() }).strict().refine(v => Date.parse(v.from) <= Date.parse(v.to));

const maxConnectSearchInput = z.object({ query: z.string().trim().min(1).max(100) }).strict();
const maxConnectProvisionInput = z.object({
  applicationId: z.string().uuid()
}).strict();
const githubPullRequestInput = z.object({ owner: z.string().trim().min(1).max(100), repo: z.string().trim().min(1).max(100), baseBranch: z.string().trim().min(1).max(200), branchName: z.string().trim().min(1).max(200), title: z.string().trim().min(1).max(250), body: z.string().max(10000).default(''), files: z.array(z.object({ path: z.string().min(1).max(400), content: z.string().max(100000) })).min(1).max(30) });

const memoryInput = z.object({
  type: z.enum(['PREFERENCE', 'FACT', 'INTEREST', 'ROUTINE', 'INSTRUCTION']),
  key: z.string().trim().min(1).max(120),
  value: z.string().trim().min(1).max(4000),
  confidence: z.number().min(0).max(1).optional()
});

const homeInput = z.object({
  action: z.string().trim().min(1).max(100),
  targetId: z.string().trim().min(1).max(200).optional(),
  parameters: z.record(z.unknown()).optional()
});

const homeResourceInput = z.object({
  resource: z.enum(['devices', 'rooms', 'routines', 'modes', 'announcements', 'security_events', 'integrations', 'members']),
  homeId: z.string().uuid().optional(),
  homeName: z.string().trim().min(1).max(100).optional()
}).strict();


const calendarInput = z.object({
  calendarId: z.string().trim().min(1).max(500).optional(),
  timeMin: z.string().trim().max(100).optional(),
  timeMax: z.string().trim().max(100).optional(),
  range: z.enum(['today', 'tomorrow', 'yesterday', 'this_week', 'next_week']).optional(),
  maxResults: z.number().int().min(1).max(250).optional(),
  pageToken: z.string().trim().max(2000).optional()
}).refine((data) => !data.timeMin || !data.timeMax || data.timeMin <= data.timeMax, {
  message: 'timeMin must be earlier than or equal to timeMax'
}).refine((data) => !data.range || (!data.timeMin && !data.timeMax), {
  message: 'Use range instead of timeMin/timeMax'
});

const calendarDateTime = z.object({
  dateTime: z.string().trim().min(1).max(100),
  timeZone: z.string().trim().min(1).max(100).optional()
}).superRefine((value, ctx) => {
  const iso = /^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(?::\\d{2}(?:\\.\\d{1,3})?)?(?:Z|[+-]\\d{2}:?\\d{2})?$/;
  if (!iso.test(value.dateTime)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'dateTime must be an ISO-8601 date/time' });
  }
  if (!/[zZ]|[+-]\\d{2}:?\\d{2}$/.test(value.dateTime) && !value.timeZone) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'A local dateTime must include an IANA timeZone' });
  }
});

const calendarAttendee = z.object({
  email: z.string().trim().email().max(320),
  displayName: z.string().trim().max(200).optional(),
  optional: z.boolean().optional()
});

const calendarEventResource = z.object({
  summary: z.string().trim().min(1).max(500),
  description: z.string().trim().max(10000).optional(),
  location: z.string().trim().max(1000).optional(),
  start: calendarDateTime,
  end: calendarDateTime,
  attendees: z.array(calendarAttendee).max(100).optional(),
  recurrence: z.array(z.string().trim().min(1).max(1000)).max(20).optional(),
  reminders: z.object({
    useDefault: z.boolean().optional(),
    overrides: z.array(z.object({
      method: z.enum(['email', 'popup']),
      minutes: z.number().int().min(0).max(40320)
    })).max(10).optional()
  }).optional(),
  colorId: z.string().trim().max(50).optional(),
  visibility: z.enum(['default', 'public', 'private', 'confidential']).optional(),
  status: z.enum(['confirmed', 'tentative']).optional()
});

const calendarCreateInput = z.object({
  calendarId: z.string().trim().min(1).max(500).optional(),
  event: calendarEventResource
}).superRefine((value, ctx) => {
  const start = parseCalendarDateTime(value.event.start);
  const end = parseCalendarDateTime(value.event.end);
  if (start !== null && end !== null && end <= start) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['event', 'end', 'dateTime'], message: 'Event end must be after event start' });
  }
});

const calendarUpdateInput = z.object({
  calendarId: z.string().trim().min(1).max(500).optional(),
  eventId: z.string().trim().min(1).max(500),
  event: calendarEventResource.partial().refine((event) => Object.keys(event).length > 0, {
    message: 'At least one event field must be supplied'
  })
});


const linearIssuesInput = z.object({ first: z.number().int().min(1).max(50).optional(), after: z.string().max(500).optional() }).strict();
const linearCreateIssueInput = z.object({ teamId: z.string().trim().min(1).max(128), title: z.string().trim().min(1).max(300), description: z.string().max(20000).optional(), assigneeId: z.string().trim().min(1).max(128).optional(), priority: z.number().int().min(0).max(4).optional(), projectId: z.string().trim().min(1).max(128).optional() }).strict();
const linearUpdateIssueInput = z.object({ issueId: z.string().trim().min(1).max(128), title: z.string().trim().min(1).max(300).optional(), description: z.string().max(20000).optional(), assigneeId: z.string().trim().min(1).max(128).nullable().optional(), priority: z.number().int().min(0).max(4).optional(), stateId: z.string().trim().min(1).max(128).optional(), projectId: z.string().trim().min(1).max(128).nullable().optional(), dueDate: z.string().trim().max(40).optional() }).strict().refine(value => Object.keys(value).some(key => key !== 'issueId'), { message: 'Provide at least one field to update.' });
const linearCommentInput = z.object({ issueId: z.string().trim().min(1).max(128), body: z.string().trim().min(1).max(10000) }).strict();

const slackChannelInput = z.object({ cursor: z.string().max(500).optional(), limit: z.number().int().min(1).max(200).optional() }).strict();
const slackHistoryInput = z.object({ channelId: z.string().trim().min(1).max(120), cursor: z.string().max(500).optional(), limit: z.number().int().min(1).max(100).optional() }).strict();
const slackThreadInput = z.object({ channelId: z.string().trim().min(1).max(120), threadTs: z.string().regex(/^\d{10}\.\d{6}$/), cursor: z.string().max(500).optional(), limit: z.number().int().min(1).max(100).optional() }).strict();
const slackSearchInput = z.object({ query: z.string().trim().min(2).max(200), limit: z.number().int().min(1).max(50).optional() }).strict();
const slackSendInput = z.object({ channel: z.string().trim().min(1).max(120), text: z.string().trim().min(1).max(40000), threadTs: z.string().regex(/^\d{10}\.\d{6}$/).optional() }).strict();

const notionSearchInput = z.object({
  query: z.string().trim().max(200).optional(),
  pageSize: z.number().int().min(1).max(50).optional(),
  startCursor: z.string().trim().max(500).optional(),
  allPages: z.boolean().optional()
}).strict();
const notionPageInput = z.object({ pageId: z.string().trim().min(1).max(200) }).strict();
const notionBlocksInput = z.object({
  blockId: z.string().trim().min(1).max(200),
  pageSize: z.number().int().min(1).max(50).optional(),
  startCursor: z.string().trim().max(500).optional()
}).strict();
const notionDataSourceInput = z.object({
  dataSourceId: z.string().trim().min(1).max(200),
  pageSize: z.number().int().min(1).max(50).optional(),
  startCursor: z.string().trim().max(500).optional(),
  filter: z.record(z.unknown()).optional(),
  sorts: z.array(z.record(z.unknown())).max(10).optional()
}).strict();
const notionBlockAppendInput = z.object({
  blockId: z.string().trim().min(1).max(200),
  children: z.array(z.record(z.string(), z.unknown())).min(1).max(100)
}).strict();
const notionBlockUpdateInput = z.object({
  blockId: z.string().trim().min(1).max(200),
  patch: z.record(z.string(), z.unknown())
}).strict().refine((value) => Object.keys(value.patch).length > 0, { message: 'At least one Notion block field must be updated' });
const notionPageCreateInput = z.object({
  parent: z.record(z.unknown()),
  properties: z.record(z.unknown()),
  children: z.array(z.record(z.unknown())).max(100).optional()
}).strict();
const notionPageUpdateInput = z.object({
  pageId: z.string().trim().min(1).max(200),
  properties: z.record(z.unknown()).optional(),
  archived: z.boolean().optional(),
  icon: z.record(z.unknown()).optional(),
  cover: z.record(z.unknown()).optional()
}).strict().refine((value) => Boolean(value.properties || value.archived !== undefined || value.icon || value.cover), {
  message: 'At least one Notion page field must be updated'
});

const googleIdInput = z.object({ id: z.string().trim().min(1).max(500) });
const googleDocCreateInput = z.object({ title: z.string().trim().min(1).max(200) });
const googleDriveListInput = z.object({ q: z.string().max(2000).optional(), pageSize: z.number().int().min(1).max(100).optional(), pageToken: z.string().max(2000).optional(), orderBy: z.string().max(500).optional() });
const googleGmailListInput = z.object({ q: z.string().max(2000).optional(), maxResults: z.number().int().min(1).max(100).optional(), pageToken: z.string().max(2000).optional() });
const googleTasksInput = z.object({ taskListId: z.string().max(500).optional() });
const youtubeMusicSearchInput = z.object({ q: z.string().trim().min(1).max(500), maxResults: z.number().int().min(1).max(50).optional(), pageToken: z.string().max(2000).optional() });
const youtubeMusicPageInput = z.object({ maxResults: z.number().int().min(1).max(50).optional(), pageToken: z.string().max(2000).optional() });
const googleYouTubeVideosInput = z.object({ videoIds: z.string().trim().min(1).max(5000) });
const googleYouTubeSearchInput = z.object({ q: z.string().trim().min(1).max(500), type: z.enum(['video','channel','playlist']).optional(), maxResults: z.number().int().min(1).max(50).optional(), pageToken: z.string().max(2000).optional() });
const googleContactsInput = z.object({ pageSize: z.number().int().min(1).max(1000).optional(), pageToken: z.string().max(2000).optional() });
const googleContactsSearchInput = z.object({ query: z.string().trim().min(1).max(200), pageSize: z.number().int().min(1).max(30).optional() });
const googleContactResourceInput = z.object({ resourceName: z.string().trim().regex(/^people\/[A-Za-z0-9_-]+$/).max(500) });
const googleContactCreateInput = z.object({ contact: z.record(z.unknown()) });
const googleContactUpdateInput = z.object({ resourceName: z.string().trim().regex(/^people\/[A-Za-z0-9_-]+$/).max(500), contact: z.record(z.unknown()), updatePersonFields: z.string().trim().min(1).max(200) });
const googleSheetInput = z.object({ spreadsheetId: z.string().trim().min(1).max(500), range: z.string().max(1000).optional() });
const googleWriteInput = z.record(z.unknown());
const googleGmailDraftListInput = z.object({ q: z.string().max(2000).optional(), maxResults: z.number().int().min(1).max(100).optional(), pageToken: z.string().max(2000).optional() });
const googleGmailDraftInput = z.object({ id: z.string().trim().min(1).max(500) });
const googleGmailDraftCreateInput = z.object({ raw: z.string().min(1).max(1000000), threadId: z.string().trim().min(1).max(500).optional() });
const googleGmailDraftUpdateInput = z.object({ id: z.string().trim().min(1).max(500), raw: z.string().min(1).max(1000000), threadId: z.string().trim().min(1).max(500).optional() });
const googleGmailSendInput = z.object({ raw: z.string().min(1).max(1000000) });
const googleGmailModifyInput = z.object({ messageId: z.string().trim().min(1).max(500), addLabelIds: z.array(z.string().max(100)).max(50).optional(), removeLabelIds: z.array(z.string().max(100)).max(50).optional() });
const googleSheetWriteInput = z.object({ spreadsheetId: z.string().trim().min(1).max(500), range: z.string().trim().min(1).max(1000), values: z.array(z.array(z.unknown())).max(10000), valueInputOption: z.string().max(100).optional() });
const spotifyTimeRange = z.enum(['short_term', 'medium_term', 'long_term']).optional();
const spotifyTopInput = z.object({ timeRange: spotifyTimeRange, limit: z.number().int().min(1).max(50).optional(), offset: z.number().int().min(0).max(1000).optional() });
const spotifySearchInput = z.object({ q: z.string().trim().min(1).max(300), limit: z.number().int().min(1).max(50).optional() });
const spotifyRecentlyPlayedInput = z.object({ limit: z.number().int().min(1).max(50).optional() });
const spotifyPageInput = z.object({ limit: z.number().int().min(1).max(50).optional(), offset: z.number().int().min(0).max(10000).optional() });
const browserSearchInput = z.object({ query: z.string().trim().min(1).max(1000), maxResults: z.number().int().min(1).max(10).optional() });
const browserOpenInput = z.object({ url: z.string().url(), prompt: z.string().trim().max(4000).optional() });
const cloudUploadInput = z.object({ filename: z.string().min(1).max(255), mimeType: z.string().max(255).default('application/octet-stream'), contentBase64: z.string().min(1).max(40_000_000) });
const cloudFileInput = z.object({ id: z.string().uuid() });
const storeSearchInput = z.object({ q: z.string().max(300).optional(), category: z.string().max(100).optional(), page: z.number().int().min(1).max(1000).optional(), limit: z.number().int().min(1).max(100).optional() });
const tvSearchInput = z.object({ query: z.string().trim().min(1).max(1000) });
const tvAssistantInput = z.object({ request: z.string().trim().min(1).max(10000), context: z.record(z.unknown()).optional() });
const hotelWorkspaceInput = z.object({ workspaceId: z.string().uuid().optional() });
const hotelRequestsInput = z.object({ workspaceId: z.string().uuid().optional(), status: z.enum(['pending', 'accepted', 'in_progress', 'completed', 'cancelled']).optional(), limit: z.number().int().min(1).max(100).optional() });
const hotelGuestsInput = z.object({ workspaceId: z.string().uuid().optional(), limit: z.number().int().min(1).max(200).optional() });
const hotelRegistrationsInput = z.object({ limit: z.number().int().min(1).max(100).optional() });
const studioInput = z.object({ prompt: z.string().trim().min(1).max(20000), type: z.enum(['text','code','prompt']).default('text'), context: z.string().max(20000).optional() });
const storeProductInput = z.object({ slug: z.string().min(1).max(300) });
const spotifyPlayInput = z.object({ context_uri: z.string().trim().max(500).optional(), uris: z.array(z.string().trim().min(1).max(500)).max(50).optional(), device_id: z.string().trim().max(200).optional(), offset: z.record(z.unknown()).optional(), position_ms: z.number().int().min(0).optional() });
const calendarDeleteInput = z.object({
  calendarId: z.string().trim().min(1).max(500).optional(),
  eventId: z.string().trim().min(1).max(500)
});

function getTimezoneParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(date);
  return Object.fromEntries(parts.filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));
}

function timezoneOffsetMs(date: Date, timeZone: string) {
  const parts = getTimezoneParts(date, timeZone);
  const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  return asUtc - date.getTime();
}

function parseCalendarDateTime(value: { dateTime: string; timeZone?: string }) {
  if (/[zZ]|[+-]\\d{2}:?\\d{2}$/.test(value.dateTime)) {
    const timestamp = Date.parse(value.dateTime);
    return Number.isFinite(timestamp) ? timestamp : null;
  }
  if (!value.timeZone) return null;
  const match = value.dateTime.match(/^(\\d{4})-(\\d{2})-(\\d{2})T(\\d{2}):(\\d{2})(?::(\\d{2})(?:\\.(\\d{1,3}))?)?$/);
  if (!match) return null;
  const [, year, month, day, hour, minute, second = '00', fraction = '0'] = match;
  const localAsUtc = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second), Number(fraction.padEnd(3, '0')));
  const firstGuess = new Date(localAsUtc);
  const offset = timezoneOffsetMs(firstGuess, value.timeZone);
  const adjusted = new Date(localAsUtc - offset);
  const secondOffset = timezoneOffsetMs(adjusted, value.timeZone);
  return localAsUtc - secondOffset;
}

function isValidTimeZone(timeZone: string) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format();
    return true;
  } catch {
    return false;
  }
}

function normalizeCalendarEvent(event: Record<string, any>, timezone?: string | null) {
  const fallback = timezone || 'UTC';
  if (!isValidTimeZone(fallback)) throw new ApiError(400, 'INVALID_TIMEZONE', 'The user timezone is invalid');
  const normalized = { ...event };
  for (const key of ['start', 'end']) {
    if (normalized[key] && typeof normalized[key] === 'object') {
      normalized[key] = {
        ...normalized[key],
        ...(normalized[key].timeZone ? {} : { timeZone: fallback })
      };
    }
  }
  const start = normalized.start;
  const end = normalized.end;
  const startMs = start ? parseCalendarDateTime(start) : null;
  const endMs = end ? parseCalendarDateTime(end) : null;
  if (startMs !== null && endMs !== null && endMs <= startMs) {
    throw new ApiError(400, 'CALENDAR_TIME_ORDER_INVALID', 'Event end must be after event start');
  }
  return normalized;
}

function getLocalDateParts(timeZone: string, date = new Date()) {
  const parts = getTimezoneParts(date, timeZone);
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day) };
}

function shiftDate(date: { year: number; month: number; day: number }, days: number) {
  const shifted = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate() };
}

function localBoundaryIso(date: { year: number; month: number; day: number }, timeZone: string, endOfDay = false) {
  const local = `${date.year.toString().padStart(4, '0')}-${date.month.toString().padStart(2, '0')}-${date.day.toString().padStart(2, '0')}T${endOfDay ? '23:59:59' : '00:00:00'}`;
  const timestamp = parseCalendarDateTime({ dateTime: local, timeZone });
  if (timestamp === null) throw new ApiError(400, 'INVALID_TIMEZONE', 'Unable to resolve the calendar timezone');
  return new Date(timestamp).toISOString();
}

function resolveCalendarRange(range: z.infer<typeof calendarInput>['range'], timezone?: string | null) {
  if (!range) return null;
  const timeZone = timezone || 'UTC';
  if (!isValidTimeZone(timeZone)) throw new ApiError(400, 'INVALID_TIMEZONE', 'The user timezone is invalid');
  const today = getLocalDateParts(timeZone);
  const startOffset = range === 'tomorrow' ? 1 : range === 'yesterday' ? -1 : range === 'next_week' ? 7 - ((new Date(Date.UTC(today.year, today.month - 1, today.day)).getUTCDay() + 6) % 7) : range === 'this_week' ? -((new Date(Date.UTC(today.year, today.month - 1, today.day)).getUTCDay() + 6) % 7) : 0;
  const start = shiftDate(today, startOffset);
  const days = range === 'next_week' || range === 'this_week' ? 6 : 0;
  const end = shiftDate(start, days);
  return { timeMin: localBoundaryIso(start, timeZone), timeMax: localBoundaryIso(end, timeZone, true) };
}

async function maxAuthCalendarRequest(path: string, context: ToolContext, init: RequestInit = {}) {
  return maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/calendar' + path, {
    method: init.method,
    body: init.body ? JSON.parse(String(init.body)) : undefined,
    query: undefined
  });
}

export async function getGoogleCalendarEventForConfirmation(context: ToolContext, eventId: string, calendarId?: string) {
  return maxAuthCalendarRequest('/events/' + encodeURIComponent(eventId) + (calendarId ? '?calendarId=' + encodeURIComponent(calendarId) : ''), context);
}


async function maxAuthLinearRequest(path: string, context: ToolContext, init: { method?: string; body?: unknown; query?: Record<string, string | number | boolean | undefined> } = {}) {
  const accessToken = context.authAccessToken?.trim();
  if (!accessToken) throw new ApiError(401, 'MAX_AUTH_REQUIRED', 'Sign in to MAX Auth before using Linear.');
  const url = new URL(env.MAX_AUTH_API_URL.replace(/\/$/, '') + '/integrations/linear' + path);
  for (const [key, value] of Object.entries(init.query || {})) if (value !== undefined) url.searchParams.set(key, String(value));
  const response = await fetch(url, { method: init.method || 'GET', headers: { Authorization: 'Bearer ' + accessToken, Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}) }, ...(init.body ? { body: JSON.stringify(init.body) } : {}), cache: 'no-store', signal: AbortSignal.timeout(15000) });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(response.status, String(payload?.error?.code || 'LINEAR_REQUEST_FAILED'), String(payload?.error?.message || 'MAX Auth could not complete the Linear request.'));
  return payload?.data ?? payload;
}

async function maxAuthSlackRequest(path: string, context: ToolContext, init: { method?: string; body?: unknown; query?: Record<string, string | number | boolean | undefined> } = {}) {
  const userId = context.authSubject?.trim();
  if (!userId) throw new ApiError(401, 'MAX_AUTH_SUBJECT_REQUIRED', 'Sign in to MAX Auth before using Slack.');
  return maxAuthService.provider(userId, 'slack', path, init);
}

async function maxAuthTrelloRequest(path: string, context: ToolContext, init: { method?: string; body?: unknown; query?: Record<string, string | number | boolean | undefined> } = {}) {
  const userId = context.authSubject?.trim();
  if (!userId) throw new ApiError(401, 'MAX_AUTH_SUBJECT_REQUIRED', 'Sign in to MAX Auth before using Trello.');
  return maxAuthService.provider(userId, 'trello', path, init);
}

async function maxAuthZoomRequest(path: string, context: ToolContext, init: { method?: string; body?: unknown; query?: Record<string, string | number | boolean | undefined> } = {}) {
  const userId = context.authSubject?.trim();
  if (!userId) throw new ApiError(401, 'MAX_AUTH_SUBJECT_REQUIRED', 'Sign in to MAX Auth before using Zoom.');
  return maxAuthService.provider(userId, 'zoom', path, init);
}

async function maxAuthNotionRequest(path: string, context: ToolContext, init: { method?: string; body?: unknown; query?: Record<string, string | number | boolean | undefined> } = {}) {
  const userId = context.authSubject?.trim();
  if (!userId) throw new ApiError(401, 'MAX_AUTH_SUBJECT_REQUIRED', 'Sign in to MAX Auth before using Notion.');
  return maxAuthService.provider(userId, 'notion', path, init);
}

const githubEnabled = Boolean(env.GITHUB_APP_ID && env.GITHUB_APP_PRIVATE_KEY && env.GITHUB_APP_INSTALLATION_ID && env.GITHUB_ALLOWED_OWNERS.trim() && env.GITHUB_ALLOWED_AUTH_SUBJECTS.trim());

const tools: MaxTool[] = [
  {
    name: 'media.continue',
    capability: 'media',
    description: 'Read playback progress saved by MAX players. Use this to check whether the user has already watched or partially watched a video inside MAX.',
    enabled: true,
    requiresConfirmation: false,
    declaration: {
      name: 'media_continue',
      description: 'Read the user\'s recent MAX media playback history, including saved position and duration. This only reflects playback tracked by MAX; it is not the user\'s complete YouTube watch history.',
      parameters: { type: 'object', properties: { contentId: { type: 'string' }, limit: { type: 'number' } } }
    }
  },

  {
    name: 'max_auth.devices',
    capability: 'account',
    description: 'List devices registered to the authenticated MAX Auth account. Use this for account devices and login/session questions, never for MAX Home devices.',
    enabled: true,
    requiresConfirmation: false,
    declaration: {
      name: 'max_auth_devices',
      description: 'List devices registered to the user\'s MAX Auth account. This is not a MAX Home smart-device inventory.',
      parameters: { type: 'object', properties: {} }
    }
  },
  {
    name: 'integrations.list', capability: 'connect', description: 'List the authenticated user’s connected MAX Auth integrations.',
    enabled: Boolean(env.MAX_AUTH_SERVICE_TOKEN && env.MAX_AUTH_INTERNAL_URL), requiresConfirmation: false,
    declaration: { name: 'integrations_list', description: 'List and count connected accounts on the current MAX Auth account. Use for questions about which integrations are connected or how many are connected. Count accounts separately from distinct providers; do not confuse available integrations with connected accounts.', parameters: { type: 'object', properties: {} } }
  },
  { name: 'integrations.connect', capability: 'connect', description: 'Create a MAX Auth OAuth authorization session for a supported connected account when the user asks to connect or link an integration.', enabled: true, requiresConfirmation: false, declaration: { name: 'integrations_connect', description: 'Start a secure MAX Auth connection flow for Google, Spotify, Discord, Microsoft, GitHub, Notion, Linear, Slack, Trello or Zoom. Call this when the user asks to connect or link one of these accounts. Do not tell the user to visit settings; the frontend will show a Continue card.', parameters: { type: 'object', properties: { provider: { type: 'string', enum: ['google', 'spotify', 'discord', 'microsoft', 'github', 'notion', 'linear', 'slack', 'trello', 'zoom'] } }, required: ['provider'] } } },
  { name: 'hotels.overview', capability: 'hotels', description: 'Read live hotel properties, room/device counts, current guest sessions and guest service requests for the authenticated MAX Auth business.', enabled: Boolean(env.MAX_HOTELS_API_URL), requiresConfirmation: false, declaration: { name: 'hotels_overview', description: 'Get a live operational overview of the currently connected MAX Hotels business. Use this for current guest counts, occupancy, rooms, active devices and open guest requests. Optionally scope to one workspaceId returned by MAX Hotels.', parameters: { type: 'object', properties: { workspaceId: { type: 'string', description: 'Optional property workspace ID from the authenticated business.' } } } } },
  { name: 'hotels.requests.list', capability: 'hotels', description: 'Read current guest service requests across the authenticated hotel business.', enabled: Boolean(env.MAX_HOTELS_API_URL), requiresConfirmation: false, declaration: { name: 'hotels_requests_list', description: 'List live guest service requests (room service, housekeeping, towels, maintenance, information and other requests). Filter by property workspaceId and/or status. Use returned request records only.', parameters: { type: 'object', properties: { workspaceId: { type: 'string' }, status: { type: 'string', enum: ['pending', 'accepted', 'in_progress', 'completed', 'cancelled'] }, limit: { type: 'number' } } } } },
  { name: 'hotels.guests.list', capability: 'hotels', description: 'Read current checked-in guest sessions for the authenticated hotel business.', enabled: Boolean(env.MAX_HOTELS_API_URL), requiresConfirmation: false, declaration: { name: 'hotels_guests_list', description: 'List current active guest sessions with guest name, property, room, language and stay timestamps. This is not a historical customer CRM. Optionally scope to one property workspaceId.', parameters: { type: 'object', properties: { workspaceId: { type: 'string' }, limit: { type: 'number' } } } } },
  { name: 'hotels.registrations.list', capability: 'hotels', description: 'Read platform hotel sign-up requests for MAX Hotels admin accounts explicitly allowlisted by the platform.', enabled: Boolean(env.MAX_HOTELS_API_URL), requiresConfirmation: false, declaration: { name: 'hotels_registrations_list', description: 'List the latest MAX Hotels property sign-up requests, including contact details, property, room count, setup mode and status. This is restricted by the MAX Hotels platform admin allowlist; ordinary hotel business users must not access other properties’ leads.', parameters: { type: 'object', properties: { limit: { type: 'number' } } } } },
  { name: 'github.repositories', capability: 'github', description: 'List repositories from the authenticated user\'s GitHub account linked through MAX Auth. Resolve a repository name mentioned by the user against this exact list; use its fullName/owner/name, never guess an owner or substitute another repository. If multiple matches are plausible, ask which one. Do not use repository size as evidence that a repository has no commits. GitHub repository tasks must stay in GitHub and must never be redirected to the MAX Project Workspace.', enabled: true, requiresConfirmation: false, declaration: { name: 'github_repositories', description: 'List repositories accessible to the connected GitHub account. Use this first to resolve the exact repository when the user names or describes one. Match names case-insensitively and preserve the exact full repository name. Do not confuse a GitHub repository with a MAX Project Workspace.', parameters: { type: 'object', properties: {} } } },
  { name: 'github.repository.inspect', capability: 'github', description: 'Inspect a repository before coding: read its README, default branch, commit SHA, language, and file tree. Use the exact repository selected from github.repositories. Treat initialized=true plus a commit SHA as proof that the repository has a commit, even if its reported size is 0 or files are empty. Treat initialized=false as uninitialized only when inspection explicitly reports no default branch. If inspection fails with an authentication, permission, rate-limit, or 404 error, report that failure and NEVER claim the repository is empty or has no commits.', enabled: githubEnabled, requiresConfirmation: false, declaration: { name: 'github_repository_inspect', description: 'Inspect a GitHub repository before making changes. Returns repository metadata, initialization state, commit SHA, README text, default branch and a bounded file tree. A repository size of 0 does not mean it has no commits. If this tool returns an error, do not infer that the repository is empty; report the exact access/authentication/rate-limit failure.', parameters: { type: 'object', properties: { owner: { type: 'string' }, repo: { type: 'string' } }, required: ['owner','repo'] } } },
  { name: 'github.file.get', capability: 'github', description: 'Read a file from the exact selected GitHub repository.', enabled: githubEnabled, requiresConfirmation: false, declaration: { name: 'github_file_get', description: 'Read a repository file before editing it. Use the exact owner/repo selected from the connected repository list and a path found in the repository tree. Provide owner, repo, path, and optional branch/ref.', parameters: { type: 'object', properties: { owner: { type: 'string' }, repo: { type: 'string' }, path: { type: 'string' }, ref: { type: 'string' } }, required: ['owner','repo','path'] } } },
  { name: 'github.create_pull_request', capability: 'github', description: 'Create a branch, commit code changes, and open a pull request.', enabled: githubEnabled, requiresConfirmation: true, declaration: { name: 'github_create_pull_request', description: 'After explicit user confirmation, create a new branch and one commit with proposed files, then open a pull request. Never commit directly to the base branch. Read relevant files first, keep changes minimal, and do not modify GitHub Actions workflows.', parameters: { type: 'object', properties: { owner: { type: 'string' }, repo: { type: 'string' }, baseBranch: { type: 'string' }, branchName: { type: 'string' }, title: { type: 'string' }, body: { type: 'string' }, files: { type: 'array', items: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path','content'] } } }, required: ['owner','repo','baseBranch','branchName','title','body','files'] } } },


  { name: 'trello.me', capability: 'trello', description: 'Identify the Trello account connected to this MAX Account.', enabled: Boolean(env.MAX_AUTH_INTERNAL_URL && env.MAX_AUTH_SERVICE_TOKEN), requiresConfirmation: false, declaration: { name: 'trello_me', description: 'Identify the Trello member connected to the current MAX Account.', parameters: { type: 'object', properties: {} } } },
  { name: 'trello.boards.list', capability: 'trello', description: 'List open boards in the connected Trello account.', enabled: Boolean(env.MAX_AUTH_INTERNAL_URL && env.MAX_AUTH_SERVICE_TOKEN), requiresConfirmation: false, declaration: { name: 'trello_boards_list', description: 'List the user’s open Trello boards. Use this first to resolve the exact board before listing lists or cards.', parameters: { type: 'object', properties: { limit: { type: 'integer' } } } } },
  { name: 'trello.lists.list', capability: 'trello', description: 'List open lists on a Trello board.', enabled: Boolean(env.MAX_AUTH_INTERNAL_URL && env.MAX_AUTH_SERVICE_TOKEN), requiresConfirmation: false, declaration: { name: 'trello_lists_list', description: 'List the open lists for an exact boardId returned by trello_boards_list.', parameters: { type: 'object', properties: { boardId: { type: 'string' } }, required: ['boardId'] } } },
  { name: 'trello.cards.list', capability: 'trello', description: 'List open cards on a Trello board.', enabled: Boolean(env.MAX_AUTH_INTERNAL_URL && env.MAX_AUTH_SERVICE_TOKEN), requiresConfirmation: false, declaration: { name: 'trello_cards_list', description: 'List open cards for an exact boardId returned by trello_boards_list. Use this to locate the exact card before reading or changing it.', parameters: { type: 'object', properties: { boardId: { type: 'string' }, limit: { type: 'integer' } }, required: ['boardId'] } } },
  { name: 'trello.cards.search', capability: 'trello', description: 'Search cards across accessible Trello boards.', enabled: Boolean(env.MAX_AUTH_INTERNAL_URL && env.MAX_AUTH_SERVICE_TOKEN), requiresConfirmation: false, declaration: { name: 'trello_cards_search', description: 'Search cards across the connected Trello account. Use this to find cards when the board is unknown; provide at least two characters.', parameters: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer' } }, required: ['query'] } } },
  { name: 'trello.card.get', capability: 'trello', description: 'Read a Trello card by its exact ID.', enabled: Boolean(env.MAX_AUTH_INTERNAL_URL && env.MAX_AUTH_SERVICE_TOKEN), requiresConfirmation: false, declaration: { name: 'trello_card_get', description: 'Read a Trello card by the exact cardId returned from a board card list.', parameters: { type: 'object', properties: { cardId: { type: 'string' } }, required: ['cardId'] } } },
  { name: 'trello.card.create', capability: 'trello', description: 'Create a Trello card after explicit user confirmation.', enabled: Boolean(env.MAX_AUTH_INTERNAL_URL && env.MAX_AUTH_SERVICE_TOKEN), requiresConfirmation: true, declaration: { name: 'trello_card_create', description: 'Create a card only after the user confirms the exact destination list, card title, description and due date.', parameters: { type: 'object', properties: { listId: { type: 'string' }, name: { type: 'string' }, description: { type: 'string' }, due: { type: 'string' } }, required: ['listId','name'] } } },
  { name: 'trello.card.update', capability: 'trello', description: 'Update a Trello card after explicit user confirmation.', enabled: Boolean(env.MAX_AUTH_INTERNAL_URL && env.MAX_AUTH_SERVICE_TOKEN), requiresConfirmation: true, declaration: { name: 'trello_card_update', description: 'Update the exact Trello card only after the user confirms the card and requested field changes.', parameters: { type: 'object', properties: { cardId: { type: 'string' }, name: { type: 'string' }, description: { type: 'string' }, listId: { type: 'string' }, due: { type: 'string' }, dueComplete: { type: 'boolean' } }, required: ['cardId'] } } },
  { name: 'trello.card.comment', capability: 'trello', description: 'Add a comment to a Trello card after explicit user confirmation.', enabled: Boolean(env.MAX_AUTH_INTERNAL_URL && env.MAX_AUTH_SERVICE_TOKEN), requiresConfirmation: true, declaration: { name: 'trello_card_comment', description: 'Post the exact comment to the exact Trello card only after the user confirms both.', parameters: { type: 'object', properties: { cardId: { type: 'string' }, text: { type: 'string' } }, required: ['cardId','text'] } } },
  { name: 'trello.card.archive', capability: 'trello', description: 'Archive a Trello card after explicit user confirmation.', enabled: Boolean(env.MAX_AUTH_INTERNAL_URL && env.MAX_AUTH_SERVICE_TOKEN), requiresConfirmation: true, declaration: { name: 'trello_card_archive', description: 'Archive the exact Trello card only after explicitly telling the user which card will be archived and receiving confirmation.', parameters: { type: 'object', properties: { cardId: { type: 'string' } }, required: ['cardId'] } } },

  { name: 'zoom.me', capability: 'zoom', description: 'Identify the Zoom account connected to this MAX Account.', enabled: Boolean(env.MAX_AUTH_API_URL), requiresConfirmation: false, declaration: { name: 'zoom_me', description: 'Identify the Zoom user connected to the current MAX Account.', parameters: { type: 'object', properties: {} } } },
  { name: 'zoom.meetings.list', capability: 'zoom', description: 'List upcoming, scheduled, live or previous Zoom meetings.', enabled: Boolean(env.MAX_AUTH_API_URL), requiresConfirmation: false, declaration: { name: 'zoom_meetings_list', description: 'List the connected Zoom account meetings. Use this to locate the exact meeting before modifying or cancelling it. Supports upcoming, scheduled, live and previous_meetings.', parameters: { type: 'object', properties: { type: { type: 'string', enum: ['upcoming','scheduled','live','previous_meetings'] }, page_size: { type: 'integer' }, next_page_token: { type: 'string' } } } } },
  { name: 'zoom.meeting.get', capability: 'zoom', description: 'Read details for one exact Zoom meeting.', enabled: Boolean(env.MAX_AUTH_API_URL), requiresConfirmation: false, declaration: { name: 'zoom_meeting_get', description: 'Retrieve details for the exact Zoom meeting ID or UUID. Use a meeting ID returned by zoom_meetings_list or supplied by the user.', parameters: { type: 'object', properties: { meetingId: { type: 'string' } }, required: ['meetingId'] } } },
  { name: 'zoom.meeting.participants', capability: 'zoom', description: 'List attendees from a past Zoom meeting.', enabled: Boolean(env.MAX_AUTH_API_URL), requiresConfirmation: false, declaration: { name: 'zoom_meeting_participants', description: 'List participants from a completed Zoom meeting. This is a past-meeting attendance report, not a live participant monitor. Zoom requires a Pro or higher plan and only exposes meetings from the last 15 months. Use a meeting ID or UUID and paginate with next_page_token when present.', parameters: { type: 'object', properties: { meetingId: { type: 'string' }, page_size: { type: 'integer' }, next_page_token: { type: 'string' } }, required: ['meetingId'] } } },
  { name: 'zoom.meeting.create', capability: 'zoom', description: 'Schedule or start a Zoom meeting after explicit user confirmation.', enabled: Boolean(env.MAX_AUTH_API_URL), requiresConfirmation: true, declaration: { name: 'zoom_meeting_create', description: 'Create a Zoom meeting only after confirming its topic, date, start time, duration, timezone and access settings. Do not assume Zoom has a simple public/private switch: explain and configure waiting room, passcode and authentication requirements. For an instant meeting omit startTime. Use ISO 8601 startTime with an explicit offset.', parameters: { type: 'object', properties: { topic: { type: 'string' }, startTime: { type: 'string', description: 'ISO 8601 date-time including timezone offset.' }, duration: { type: 'integer' }, timezone: { type: 'string', description: 'IANA timezone, e.g. Africa/Lagos.' }, agenda: { type: 'string' }, waitingRoom: { type: 'boolean' }, passcode: { type: 'string' }, authentication: { type: 'boolean' }, muteUponEntry: { type: 'boolean' }, joinBeforeHost: { type: 'boolean' }, hostVideo: { type: 'boolean' }, participantVideo: { type: 'boolean' }, autoRecording: { type: 'string', enum: ['none','local','cloud'] } }, required: ['topic'] } } },
  { name: 'zoom.meeting.update', capability: 'zoom', description: 'Update a Zoom meeting after explicit user confirmation.', enabled: Boolean(env.MAX_AUTH_API_URL), requiresConfirmation: true, declaration: { name: 'zoom_meeting_update', description: 'Update the exact Zoom meeting only after confirming its ID and the requested changes. Never change unrelated settings.', parameters: { type: 'object', properties: { meetingId: { type: 'string' }, topic: { type: 'string' }, startTime: { type: 'string' }, duration: { type: 'integer' }, timezone: { type: 'string' }, agenda: { type: 'string' }, waitingRoom: { type: 'boolean' }, passcode: { type: 'string' }, authentication: { type: 'boolean' }, muteUponEntry: { type: 'boolean' }, joinBeforeHost: { type: 'boolean' }, hostVideo: { type: 'boolean' }, participantVideo: { type: 'boolean' }, autoRecording: { type: 'string', enum: ['none','local','cloud'] } }, required: ['meetingId'] } } },
  { name: 'zoom.meeting.cancel', capability: 'zoom', description: 'Cancel a Zoom meeting after explicit user confirmation.', enabled: Boolean(env.MAX_AUTH_API_URL), requiresConfirmation: true, declaration: { name: 'zoom_meeting_cancel', description: 'Cancel the exact Zoom meeting only after explicitly telling the user which meeting will be cancelled and receiving confirmation.', parameters: { type: 'object', properties: { meetingId: { type: 'string' } }, required: ['meetingId'] } } },
  { name: 'zoom.recordings.list', capability: 'zoom', description: 'List cloud recordings for an authorised Zoom account.', enabled: Boolean(env.MAX_AUTH_API_URL), requiresConfirmation: false, declaration: { name: 'zoom_recordings_list', description: 'List cloud recordings in a bounded date range. This requires a Zoom Pro or higher plan and cloud recording enabled on the account; report permission or plan limitations honestly.', parameters: { type: 'object', properties: { from: { type: 'string', description: 'YYYY-MM-DD' }, to: { type: 'string', description: 'YYYY-MM-DD' }, page_size: { type: 'integer' } }, required: ['from','to'] } } },
  { name: 'zoom.transcript.get', capability: 'zoom', description: 'Retrieve an available cloud recording transcript for a Zoom meeting.', enabled: Boolean(env.MAX_AUTH_API_URL), requiresConfirmation: false, declaration: { name: 'zoom_transcript_get', description: 'Retrieve a transcript for the exact meeting ID or UUID. Only works when the account has eligible cloud recording/transcription enabled and Zoom has finished processing the transcript.', parameters: { type: 'object', properties: { meetingId: { type: 'string' } }, required: ['meetingId'] } } },

  {
    name: 'linear.projects.list', capability: 'linear', description: 'List projects in the connected Linear workspace.', enabled: Boolean(env.MAX_AUTH_API_URL), requiresConfirmation: false,
    declaration: { name: 'linear_projects_list', description: 'List Linear projects with their names, states and URLs.', parameters: { type: 'object', properties: {} } }
  },
  {
    name: 'linear.cycles.list', capability: 'linear', description: 'List cycles in the connected Linear workspace.', enabled: Boolean(env.MAX_AUTH_API_URL), requiresConfirmation: false,
    declaration: { name: 'linear_cycles_list', description: 'List Linear cycles and their date ranges and team associations.', parameters: { type: 'object', properties: {} } }
  },
  {
    name: 'linear.issues.list', capability: 'linear', description: 'List issues from the Linear workspace connected to this MAX account.', enabled: Boolean(env.MAX_AUTH_API_URL), requiresConfirmation: false,
    declaration: { name: 'linear_issues_list', description: 'List recent issues in the connected Linear workspace. Use this to find bugs, tasks and engineering work. Results are paginated.', parameters: { type: 'object', properties: { first: { type: 'number' }, after: { type: 'string' } } } }
  },
  {
    name: 'linear.teams.list', capability: 'linear', description: 'List teams in the connected Linear workspace.', enabled: Boolean(env.MAX_AUTH_API_URL), requiresConfirmation: false,
    declaration: { name: 'linear_teams_list', description: 'List Linear teams and their IDs/keys. Retrieve a team before creating an issue if its teamId is not already known.', parameters: { type: 'object', properties: {} } }
  },
  {
    name: 'linear.issue.create', capability: 'linear', description: 'Create a Linear issue after explicit user confirmation.', enabled: Boolean(env.MAX_AUTH_API_URL), requiresConfirmation: true,
    declaration: { name: 'linear_issue_create', description: 'Create an issue in the connected Linear workspace after the user confirms the team, title and details. Obtain a teamId from linear_teams_list when needed.', parameters: { type: 'object', properties: { teamId: { type: 'string' }, title: { type: 'string' }, description: { type: 'string' }, assigneeId: { type: 'string' }, priority: { type: 'number' }, projectId: { type: 'string' } }, required: ['teamId','title'] } }
  },
  {
    name: 'linear.issue.update', capability: 'linear', description: 'Update a Linear issue after explicit user confirmation.', enabled: Boolean(env.MAX_AUTH_API_URL), requiresConfirmation: true,
    declaration: { name: 'linear_issue_update', description: 'Update a specific Linear issue after the user confirms the exact issue and requested changes.', parameters: { type: 'object', properties: { issueId: { type: 'string' }, title: { type: 'string' }, description: { type: 'string' }, assigneeId: { type: 'string' }, priority: { type: 'number' }, stateId: { type: 'string' }, projectId: { type: 'string' }, dueDate: { type: 'string' } }, required: ['issueId'] } }
  },
  {
    name: 'linear.comment.create', capability: 'linear', description: 'Add a comment to a Linear issue after explicit user confirmation.', enabled: Boolean(env.MAX_AUTH_API_URL), requiresConfirmation: true,
    declaration: { name: 'linear_comment_create', description: 'Post a comment to a specific Linear issue only after the user confirms the exact issue and comment text.', parameters: { type: 'object', properties: { issueId: { type: 'string' }, body: { type: 'string' } }, required: ['issueId','body'] } }
  },

  {
    name: 'slack.workspace.me', capability: 'slack', description: 'Read the connected Slack workspace identity.', enabled: Boolean(env.MAX_AUTH_SERVICE_TOKEN && env.MAX_AUTH_INTERNAL_URL), requiresConfirmation: false,
    declaration: { name: 'slack_workspace_me', description: 'Identify the Slack workspace connected to this MAX account.', parameters: { type: 'object', properties: {} } }
  },
  {
    name: 'slack.channels.list', capability: 'slack', description: 'List channels the connected Slack bot can access.', enabled: Boolean(env.MAX_AUTH_SERVICE_TOKEN && env.MAX_AUTH_INTERNAL_URL), requiresConfirmation: false,
    declaration: { name: 'slack_channels_list', description: 'List accessible Slack channels. Private channels are visible only after the bot has been invited.', parameters: { type: 'object', properties: { cursor: { type: 'string' }, limit: { type: 'number' } } } }
  },
  {
    name: 'slack.users.list', capability: 'slack', description: 'List workspace members visible to the connected Slack bot.', enabled: Boolean(env.MAX_AUTH_SERVICE_TOKEN && env.MAX_AUTH_INTERNAL_URL), requiresConfirmation: false,
    declaration: { name: 'slack_users_list', description: 'List active Slack workspace members and display names.', parameters: { type: 'object', properties: { cursor: { type: 'string' }, limit: { type: 'number' } } } }
  },
  {
    name: 'slack.messages.history', capability: 'slack', description: 'Read recent messages from an accessible Slack channel.', enabled: Boolean(env.MAX_AUTH_SERVICE_TOKEN && env.MAX_AUTH_INTERNAL_URL), requiresConfirmation: false,
    declaration: { name: 'slack_messages_history', description: 'Read recent messages from a Slack channel ID returned by slack_channels_list. The bot must have access to the channel.', parameters: { type: 'object', properties: { channelId: { type: 'string' }, cursor: { type: 'string' }, limit: { type: 'number' } }, required: ['channelId'] } }
  },
  {
    name: 'slack.messages.thread', capability: 'slack', description: 'Read replies in a Slack message thread.', enabled: Boolean(env.MAX_AUTH_SERVICE_TOKEN && env.MAX_AUTH_INTERNAL_URL), requiresConfirmation: false,
    declaration: { name: 'slack_messages_thread', description: 'Read replies to a Slack message thread using its channel ID and timestamp.', parameters: { type: 'object', properties: { channelId: { type: 'string' }, threadTs: { type: 'string' }, cursor: { type: 'string' }, limit: { type: 'number' } }, required: ['channelId','threadTs'] } }
  },
  {
    name: 'slack.messages.search', capability: 'slack', description: 'Search recent messages in accessible Slack channels.', enabled: Boolean(env.MAX_AUTH_SERVICE_TOKEN && env.MAX_AUTH_INTERNAL_URL), requiresConfirmation: false,
    declaration: { name: 'slack_messages_search', description: 'Search recent messages in channels the bot belongs to. Search is bounded and may return partial results.', parameters: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number' } }, required: ['query'] } }
  },
  {
    name: 'slack.messages.send', capability: 'slack', description: 'Send a Slack channel or thread message after explicit user confirmation.', enabled: Boolean(env.MAX_AUTH_SERVICE_TOKEN && env.MAX_AUTH_INTERNAL_URL), requiresConfirmation: true,
    declaration: { name: 'slack_messages_send', description: 'Send the exact text to the specified Slack channel or thread only after the user approves the confirmation card.', parameters: { type: 'object', properties: { channel: { type: 'string' }, text: { type: 'string' }, threadTs: { type: 'string' } }, required: ['channel','text'] } }
  },

  {
    name: 'notion.search', capability: 'notion', description: 'Search pages and data sources in the Notion workspace connected to this MAX account.', enabled: Boolean(env.MAX_AUTH_SERVICE_TOKEN && env.MAX_AUTH_INTERNAL_URL), requiresConfirmation: false,
    declaration: { name: 'notion_search', description: 'Search the connected Notion workspace for pages or data sources. Use a concise query and summarize matching titles and URLs. Only resources made available to the Notion integration are searchable. For a workspace overview omit query and set allPages to true; results are bounded and may have more pages.', parameters: { type: 'object', properties: { query: { type: 'string' }, pageSize: { type: 'number' }, startCursor: { type: 'string' }, allPages: { type: 'boolean' } } } }
  },
  {
    name: 'notion.page.get', capability: 'notion', description: 'Read a page from the connected Notion workspace.', enabled: Boolean(env.MAX_AUTH_SERVICE_TOKEN && env.MAX_AUTH_INTERNAL_URL), requiresConfirmation: false,
    declaration: { name: 'notion_page_get', description: 'Retrieve a Notion page by its page ID. Use an ID returned by notion_search or another authorized Notion result.', parameters: { type: 'object', properties: { pageId: { type: 'string' } }, required: ['pageId'] } }
  },
  {
    name: 'notion.blocks.list', capability: 'notion', description: 'Read the content blocks inside an authorized Notion page or block.', enabled: Boolean(env.MAX_AUTH_SERVICE_TOKEN && env.MAX_AUTH_INTERNAL_URL), requiresConfirmation: false,
    declaration: { name: 'notion_blocks_list', description: 'List child blocks for a Notion page or block. Use the page/block ID returned by a Notion read. Follow pagination only when needed.', parameters: { type: 'object', properties: { blockId: { type: 'string' }, pageSize: { type: 'number' }, startCursor: { type: 'string' } }, required: ['blockId'] } }
  },
  {
    name: 'notion.data_source.query', capability: 'notion', description: 'Query records in an authorized Notion data source.', enabled: Boolean(env.MAX_AUTH_SERVICE_TOKEN && env.MAX_AUTH_INTERNAL_URL), requiresConfirmation: false,
    declaration: { name: 'notion_data_source_query', description: 'Query an authorized Notion data source using optional Notion filter and sort objects. Use a data source ID returned by Notion search or page metadata.', parameters: { type: 'object', properties: { dataSourceId: { type: 'string' }, pageSize: { type: 'number' }, startCursor: { type: 'string' }, filter: { type: 'object' }, sorts: { type: 'array', items: { type: 'object' } } }, required: ['dataSourceId'] } }
  },
  {
    name: 'notion.blocks.append', capability: 'notion', description: 'Append content blocks to an authorized Notion page or block.', enabled: Boolean(env.MAX_AUTH_SERVICE_TOKEN && env.MAX_AUTH_INTERNAL_URL), requiresConfirmation: true,
    declaration: { name: 'notion_blocks_append', description: 'Append one or more Notion content blocks after the user confirms the target page and content. Supply the target block ID and valid Notion block objects.', parameters: { type: 'object', properties: { blockId: { type: 'string' }, children: { type: 'array', items: { type: 'object' } } }, required: ['blockId','children'] } }
  },
  {
    name: 'notion.block.update', capability: 'notion', description: 'Update an existing content block in an authorized Notion page.', enabled: Boolean(env.MAX_AUTH_SERVICE_TOKEN && env.MAX_AUTH_INTERNAL_URL), requiresConfirmation: true,
    declaration: { name: 'notion_block_update', description: 'Update a Notion block after the user confirms the exact target and changes. Supply blockId and a valid type-specific Notion block patch.', parameters: { type: 'object', properties: { blockId: { type: 'string' }, patch: { type: 'object' } }, required: ['blockId','patch'] } }
  },
  {
    name: 'notion.page.create', capability: 'notion', description: 'Create a page in a Notion location explicitly authorized by the user.', enabled: Boolean(env.MAX_AUTH_SERVICE_TOKEN && env.MAX_AUTH_INTERNAL_URL), requiresConfirmation: true,
    declaration: { name: 'notion_page_create', description: 'Create a Notion page after the user confirms the destination and content. Supply a valid parent object and page properties using the Notion API schema. The parent must be accessible to this integration.', parameters: { type: 'object', properties: { parent: { type: 'object' }, properties: { type: 'object' }, children: { type: 'array', items: { type: 'object' } } }, required: ['parent','properties'] } }
  },
  {
    name: 'notion.page.update', capability: 'notion', description: 'Update properties or metadata on an existing authorized Notion page.', enabled: Boolean(env.MAX_AUTH_SERVICE_TOKEN && env.MAX_AUTH_INTERNAL_URL), requiresConfirmation: true,
    declaration: { name: 'notion_page_update', description: 'Update a Notion page only after the user confirms the exact page and changes. Supply pageId and at least one of properties, archived, icon or cover. Do not archive or overwrite a page without explicit confirmation.', parameters: { type: 'object', properties: { pageId: { type: 'string' }, properties: { type: 'object' }, archived: { type: 'boolean' }, icon: { type: 'object' }, cover: { type: 'object' } }, required: ['pageId'] } }
  },
  {
    name: 'google.drive.list', capability: 'google.drive', description: 'Read files the user has authorized MAX to access in Google Drive.', enabled: true, requiresConfirmation: false,
    declaration: { name: 'google_drive_list', description: 'List the user-authorized Google Drive files. Use q for targeted searches.', parameters: { type: 'object', properties: { q: { type: 'string' }, pageSize: { type: 'number' }, pageToken: { type: 'string' }, orderBy: { type: 'string' } } } }
  },
  {
    name: 'google.drive.get', capability: 'google.drive', description: 'Read a specific Google Drive file.', enabled: true, requiresConfirmation: false,
    declaration: { name: 'google_drive_get', description: 'Get a Google Drive file by file ID.', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } }
  },
  {
    name: 'google.drive.create', capability: 'google.drive', description: 'Create a Google Drive file.', enabled: true, requiresConfirmation: true,
    declaration: { name: 'google_drive_create', description: 'Create a Google Drive file after confirmation. Pass the Drive file resource fields supported by MAX Auth.', parameters: { type: 'object', properties: { name: { type: 'string' }, mimeType: { type: 'string' }, parents: { type: 'array' }, content: { type: 'string' } }, required: ['name'] } }
  },
  {
    name: 'google.drive.update', capability: 'google.drive', description: 'Update a Google Drive file.', enabled: true, requiresConfirmation: true,
    declaration: { name: 'google_drive_update', description: 'Update a Google Drive file after confirmation.', parameters: { type: 'object', properties: { id: { type: 'string' }, patch: { type: 'object' } }, required: ['id','patch'] } }
  },
  {
    name: 'google.drive.delete', capability: 'google.drive', description: 'Delete a Google Drive file.', enabled: true, requiresConfirmation: true,
    declaration: { name: 'google_drive_delete', description: 'Delete a Google Drive file after confirmation.', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } }
  },
  {
    name: 'google.docs.create', capability: 'google.docs', description: 'Create a Google Doc in the connected Google account.', enabled: true, requiresConfirmation: true,
    declaration: { name: 'google_docs_create', description: 'Create a new Google Doc with the supplied title after user confirmation. Returns the new document ID and URL.', parameters: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] } }
  },
  {
    name: 'google.docs.get', capability: 'google.docs', description: 'Read a Google Doc.', enabled: true, requiresConfirmation: false,
    declaration: { name: 'google_docs_get', description: 'Get a Google Doc by document ID.', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } }
  },
  {
    name: 'google.docs.update', capability: 'google.docs', description: 'Update a Google Doc.', enabled: true, requiresConfirmation: true,
    declaration: { name: 'google_docs_update', description: 'Apply Google Docs batch update requests after confirmation.', parameters: { type: 'object', properties: { id: { type: 'string' }, requests: { type: 'array' } }, required: ['id','requests'] } }
  },
  {
    name: 'google.sheets.get', capability: 'google.sheets', description: 'Read a Google Sheet.', enabled: true, requiresConfirmation: false,
    declaration: { name: 'google_sheets_get', description: 'Get Google Sheets spreadsheet data.', parameters: { type: 'object', properties: { spreadsheetId: { type: 'string' }, range: { type: 'string' } }, required: ['spreadsheetId'] } }
  },
  {
    name: 'google.sheets.update', capability: 'google.sheets', description: 'Update a Google Sheet.', enabled: true, requiresConfirmation: true,
    declaration: { name: 'google_sheets_update', description: 'Write values to a Google Sheet after confirmation.', parameters: { type: 'object', properties: { spreadsheetId: { type: 'string' }, range: { type: 'string' }, values: { type: 'array' }, valueInputOption: { type: 'string' } }, required: ['spreadsheetId','range','values'] } }
  },
  {
    name: 'google.slides.get', capability: 'google.slides', description: 'Read a Google Slides presentation.', enabled: true, requiresConfirmation: false,
    declaration: { name: 'google_slides_get', description: 'Get a Google Slides presentation.', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } }
  },
  {
    name: 'google.slides.update', capability: 'google.slides', description: 'Update a Google Slides presentation.', enabled: true, requiresConfirmation: true,
    declaration: { name: 'google_slides_update', description: 'Apply Google Slides batch update requests after confirmation.', parameters: { type: 'object', properties: { id: { type: 'string' }, requests: { type: 'array' } }, required: ['id','requests'] } }
  },
  {
    name: 'google.gmail.list', capability: 'google.gmail', description: 'Search the user-authorized Gmail mailbox.', enabled: true, requiresConfirmation: false,
    declaration: { name: 'google_gmail_list', description: 'Search Gmail using Gmail search syntax.', parameters: { type: 'object', properties: { q: { type: 'string' }, maxResults: { type: 'number' }, pageToken: { type: 'string' } } } }
  },
  {
    name: 'google.gmail.get', capability: 'google.gmail', description: 'Read a Gmail message.', enabled: true, requiresConfirmation: false,
    declaration: { name: 'google_gmail_get', description: 'Get a Gmail message by ID.', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } }
  },
  {
    name: 'google.gmail.drafts.list', capability: 'google.gmail', description: 'List and search saved Gmail drafts.', enabled: true, requiresConfirmation: false,
    declaration: { name: 'google_gmail_drafts_list', description: 'List saved Gmail drafts. Use q with Gmail search syntax and pagination when needed.', parameters: { type: 'object', properties: { q: { type: 'string' }, maxResults: { type: 'number' }, pageToken: { type: 'string' } } } }
  },
  {
    name: 'google.gmail.draft.get', capability: 'google.gmail', description: 'Read a saved Gmail draft.', enabled: true, requiresConfirmation: false,
    declaration: { name: 'google_gmail_draft_get', description: 'Retrieve a Gmail draft by its draft ID.', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } }
  },
  {
    name: 'google.gmail.draft.create', capability: 'google.gmail', description: 'Create a Gmail draft.', enabled: true, requiresConfirmation: true,
    declaration: { name: 'google_gmail_draft_create', description: 'Create a saved Gmail draft after showing its recipient, subject and content and obtaining confirmation. raw must be a base64url-encoded RFC 2822 message.', parameters: { type: 'object', properties: { raw: { type: 'string' }, threadId: { type: 'string' } }, required: ['raw'] } }
  },
  {
    name: 'google.gmail.draft.update', capability: 'google.gmail', description: 'Update a saved Gmail draft.', enabled: true, requiresConfirmation: true,
    declaration: { name: 'google_gmail_draft_update', description: 'Replace a saved Gmail draft after showing the exact proposed message and obtaining confirmation.', parameters: { type: 'object', properties: { id: { type: 'string' }, raw: { type: 'string' }, threadId: { type: 'string' } }, required: ['id','raw'] } }
  },
  {
    name: 'google.gmail.draft.send', capability: 'google.gmail', description: 'Send a previously saved Gmail draft.', enabled: true, requiresConfirmation: true,
    declaration: { name: 'google_gmail_draft_send', description: 'Send a specific saved Gmail draft only after explicit confirmation. The draft ID must come from a prior Gmail draft result.', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } }
  },
  {
    name: 'google.gmail.draft.delete', capability: 'google.gmail', description: 'Delete a saved Gmail draft.', enabled: true, requiresConfirmation: true,
    declaration: { name: 'google_gmail_draft_delete', description: 'Delete a saved Gmail draft only after explicit confirmation. The draft ID must come from a prior Gmail draft result.', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } }
  },
  {
    name: 'google.gmail.send', capability: 'google.gmail', description: 'Send an email through Gmail.', enabled: true, requiresConfirmation: true,
    declaration: { name: 'google_gmail_send', description: 'Send a Gmail message after explicit confirmation. raw must be a base64url-encoded RFC 2822 message.', parameters: { type: 'object', properties: { raw: { type: 'string' } }, required: ['raw'] } }
  },
  {
    name: 'google.gmail.modify', capability: 'google.gmail', description: 'Modify Gmail labels.', enabled: true, requiresConfirmation: true,
    declaration: { name: 'google_gmail_modify', description: 'Add or remove Gmail labels after confirmation.', parameters: { type: 'object', properties: { messageId: { type: 'string' }, addLabelIds: { type: 'array' }, removeLabelIds: { type: 'array' } }, required: ['messageId'] } }
  },
  {
    name: 'google.tasks.lists', capability: 'google.tasks', description: 'List the user\'s Google Task lists.', enabled: true, requiresConfirmation: false,
    declaration: { name: 'google_tasks_lists', description: 'List the user\'s Google Task lists.', parameters: { type: 'object', properties: {} } }
  },
  {
    name: 'google.tasks.list', capability: 'google.tasks', description: 'List Google Tasks.', enabled: true, requiresConfirmation: false,
    declaration: { name: 'google_tasks_list', description: 'List tasks from the user task list.', parameters: { type: 'object', properties: { taskListId: { type: 'string' } } } }
  },
  {
    name: 'google.tasks.create', capability: 'google.tasks', description: 'Create a Google Task.', enabled: true, requiresConfirmation: true,
    declaration: { name: 'google_tasks_create', description: 'Create a Google Task after confirmation.', parameters: { type: 'object', properties: { taskListId: { type: 'string' }, title: { type: 'string' }, notes: { type: 'string' }, due: { type: 'string' } }, required: ['title'] } }
  },
  {
    name: 'google.tasks.update', capability: 'google.tasks', description: 'Update a Google Task.', enabled: true, requiresConfirmation: true,
    declaration: { name: 'google_tasks_update', description: 'Update a Google Task after confirmation.', parameters: { type: 'object', properties: { taskId: { type: 'string' }, taskListId: { type: 'string' }, patch: { type: 'object' } }, required: ['taskId','patch'] } }
  },
  {
    name: 'google.tasks.delete', capability: 'google.tasks', description: 'Delete a Google Task.', enabled: true, requiresConfirmation: true,
    declaration: { name: 'google_tasks_delete', description: 'Delete a Google Task after confirmation.', parameters: { type: 'object', properties: { taskId: { type: 'string' }, taskListId: { type: 'string' } }, required: ['taskId'] } }
  },
  {
    name: 'google.contacts.list', capability: 'google.contacts', description: 'Read Google Contacts.', enabled: true, requiresConfirmation: false,
    declaration: { name: 'google_contacts_list', description: 'List the user Google Contacts. Use pageToken to continue through large contact lists.', parameters: { type: 'object', properties: { pageSize: { type: 'number' }, pageToken: { type: 'string' } } } }
  },
  { name: 'google.contacts.search', capability: 'google.contacts', description: 'Search Google Contacts by name, email or phone.', enabled: true, requiresConfirmation: false, declaration: { name: 'google_contacts_search', description: 'Search Google Contacts by name, email address or phone number.', parameters: { type: 'object', properties: { query: { type: 'string' }, pageSize: { type: 'number' } }, required: ['query'] } } },
  { name: 'google.contacts.get', capability: 'google.contacts', description: 'Read one Google Contact.', enabled: true, requiresConfirmation: false, declaration: { name: 'google_contacts_get', description: 'Retrieve a contact using its resourceName from list or search.', parameters: { type: 'object', properties: { resourceName: { type: 'string' } }, required: ['resourceName'] } } },
  { name: 'google.contacts.create', capability: 'google.contacts', description: 'Create a Google Contact.', enabled: true, requiresConfirmation: true, declaration: { name: 'google_contacts_create', description: 'Create a Google Contact only after showing the proposed details and obtaining explicit confirmation.', parameters: { type: 'object', properties: { contact: { type: 'object' } }, required: ['contact'] } } },
  { name: 'google.contacts.update', capability: 'google.contacts', description: 'Update a Google Contact.', enabled: true, requiresConfirmation: true, declaration: { name: 'google_contacts_update', description: 'Update a Google Contact only after showing the exact changes and obtaining explicit confirmation. Include the latest contact etag.', parameters: { type: 'object', properties: { resourceName: { type: 'string' }, contact: { type: 'object' }, updatePersonFields: { type: 'string' } }, required: ['resourceName','contact','updatePersonFields'] } } },
  { name: 'google.contacts.delete', capability: 'google.contacts', description: 'Delete a Google Contact.', enabled: true, requiresConfirmation: true, declaration: { name: 'google_contacts_delete', description: 'Permanently delete a Google Contact only after identifying it and obtaining explicit confirmation.', parameters: { type: 'object', properties: { resourceName: { type: 'string' } }, required: ['resourceName'] } } },
  {
    name: 'google.youtube.channels', capability: 'google.youtube', description: 'Read the user YouTube channel.', enabled: true, requiresConfirmation: false,
    declaration: { name: 'google_youtube_channels', description: 'Get the authenticated user YouTube channel.', parameters: { type: 'object', properties: {} } }
  },
  {
    name: 'google.youtube.subscriptions', capability: 'google.youtube', description: 'Read YouTube subscriptions.', enabled: true, requiresConfirmation: false,
    declaration: { name: 'google_youtube_subscriptions', description: 'List the authenticated user YouTube subscriptions.', parameters: { type: 'object', properties: { maxResults: { type: 'number' }, pageToken: { type: 'string' } } } }
  },
  {
    name: 'google.youtube.videos', capability: 'google.youtube', description: 'Read details for specific YouTube videos.', enabled: true, requiresConfirmation: false,
    declaration: { name: 'google_youtube_videos', description: 'Get details for one or more YouTube video IDs.', parameters: { type: 'object', properties: { videoIds: { type: 'string' } }, required: ['videoIds'] } }
  },
  {
    name: 'google.youtube.search', capability: 'google.youtube', description: 'Search YouTube.', enabled: true, requiresConfirmation: false,
    declaration: { name: 'google_youtube_search', description: 'Search YouTube for videos, channels, or playlists.', parameters: { type: 'object', properties: { q: { type: 'string' }, type: { type: 'string', enum: ['video','channel','playlist'] }, maxResults: { type: 'number' }, pageToken: { type: 'string' } }, required: ['q'] } }
  },


  {
    name: 'youtube_music.search', capability: 'music', description: 'Search the connected YouTube Music account for tracks. This searches music catalogue metadata; it does not claim playback has started.', enabled: true, requiresConfirmation: false,
    declaration: { name: 'youtube_music_search', description: 'Search YouTube Music for a song or artist. Return matching tracks with their YouTube watch URLs for playback handoff.', parameters: { type: 'object', properties: { q: { type: 'string' }, maxResults: { type: 'number' }, pageToken: { type: 'string' } }, required: ['q'] } }
  },
  {
    name: 'youtube_music.playlists', capability: 'music', description: 'List playlists from the connected YouTube Music account.', enabled: true, requiresConfirmation: false,
    declaration: { name: 'youtube_music_playlists', description: 'List the user YouTube Music playlists.', parameters: { type: 'object', properties: { maxResults: { type: 'number' }, pageToken: { type: 'string' } } } }
  },
  {
    name: 'spotify.search', capability: 'music', description: 'Search the connected Spotify catalogue for tracks, artists, or albums.', enabled: true, requiresConfirmation: false,
    declaration: { name: 'spotify_search', description: 'Search Spotify for a track, artist, or album and return playback URIs.', parameters: { type: 'object', properties: { q: { type: 'string' }, limit: { type: 'number' } }, required: ['q'] } }
  },
  {
    name: 'spotify.me', capability: 'music', description: 'Read the connected Spotify profile.', enabled: true, requiresConfirmation: false,
    declaration: { name: 'spotify_me', description: 'Get the connected Spotify profile.', parameters: { type: 'object', properties: {} } }
  },
  {
    name: 'spotify.top.artists', capability: 'music', description: 'Read the user\'s top Spotify artists.', enabled: true, requiresConfirmation: false,
    declaration: { name: 'spotify_top_artists', description: 'Get the user\'s top Spotify artists. Use short_term, medium_term, or long_term when a time range is specified.', parameters: { type: 'object', properties: { timeRange: { type: 'string', enum: ['short_term','medium_term','long_term'] }, limit: { type: 'number' }, offset: { type: 'number' } } } }
  },
  {
    name: 'spotify.top.tracks', capability: 'music', description: 'Read the user\'s top Spotify tracks.', enabled: true, requiresConfirmation: false,
    declaration: { name: 'spotify_top_tracks', description: 'Get the user\'s top Spotify tracks.', parameters: { type: 'object', properties: { timeRange: { type: 'string', enum: ['short_term','medium_term','long_term'] }, limit: { type: 'number' }, offset: { type: 'number' } } } }
  },
  {
    name: 'spotify.saved-tracks', capability: 'music', description: 'Read the user\'s saved Spotify tracks.', enabled: true, requiresConfirmation: false,
    declaration: { name: 'spotify_saved_tracks', description: 'List the user\'s saved Spotify tracks.', parameters: { type: 'object', properties: { limit: { type: 'number' }, offset: { type: 'number' } } } }
  },
  {
    name: 'spotify.playlists', capability: 'music', description: 'Read the user\'s private Spotify playlists.', enabled: true, requiresConfirmation: false,
    declaration: { name: 'spotify_playlists', description: 'List the user\'s Spotify playlists.', parameters: { type: 'object', properties: { limit: { type: 'number' }, offset: { type: 'number' } } } }
  },
  {
    name: 'spotify.recently-played', capability: 'music', description: 'Read the user\'s recently played Spotify tracks.', enabled: true, requiresConfirmation: false,
    declaration: { name: 'spotify_recently_played', description: 'Get recently played Spotify tracks.', parameters: { type: 'object', properties: { limit: { type: 'number' } } } }
  },
  {
    name: 'spotify.player', capability: 'music', description: 'Read the current Spotify playback state.', enabled: true, requiresConfirmation: false,
    declaration: { name: 'spotify_player', description: 'Get the current Spotify playback state.', parameters: { type: 'object', properties: {} } }
  },
  {
    name: 'spotify.play', capability: 'music', description: 'Start Spotify playback.', enabled: true, requiresConfirmation: true,
    declaration: { name: 'spotify_play', description: 'Start Spotify playback after explicit confirmation. Optionally provide a context_uri or track uris.', parameters: { type: 'object', properties: { context_uri: { type: 'string' }, uris: { type: 'array' }, device_id: { type: 'string' }, offset: { type: 'object' }, position_ms: { type: 'number' } } } }
  },
  {
    name: 'spotify.pause', capability: 'music', description: 'Pause Spotify playback.', enabled: true, requiresConfirmation: true,
    declaration: { name: 'spotify_pause', description: 'Pause Spotify playback after explicit confirmation.', parameters: { type: 'object', properties: {} } }
  },
  {
    name: 'spotify.next', capability: 'music', description: 'Skip to the next Spotify track.', enabled: true, requiresConfirmation: true,
    declaration: { name: 'spotify_next', description: 'Skip to the next Spotify track after explicit confirmation.', parameters: { type: 'object', properties: {} } }
  },
  {
    name: 'spotify.previous', capability: 'music', description: 'Go to the previous Spotify track.', enabled: true, requiresConfirmation: true,
    declaration: { name: 'spotify_previous', description: 'Go to the previous Spotify track after explicit confirmation.', parameters: { type: 'object', properties: {} } }
  },

  {
    name: 'calendar.list', capability: 'calendar', description: 'Read the authenticated user\'s Google calendars.', enabled: true, requiresConfirmation: false,
    declaration: { name: 'calendar_list', description: 'List the user\'s connected Google calendars.', parameters: { type: 'object', properties: {} } }
  },
  {
    name: 'calendar.events', capability: 'calendar', description: 'Read events from the authenticated user\'s Google Calendar.', enabled: true, requiresConfirmation: false,
    declaration: { name: 'calendar_events', description: 'List Google Calendar events. For today, tomorrow, yesterday, this week, or next week, use range so MAX resolves the exact boundaries in the user timezone. Use explicit timeMin/timeMax for custom ranges. Use calendarId only when the user names a specific calendar.', parameters: { type: 'object', properties: { calendarId: { type: 'string' }, timeMin: { type: 'string' }, timeMax: { type: 'string' }, range: { type: 'string', enum: ['today', 'tomorrow', 'yesterday', 'this_week', 'next_week'] }, maxResults: { type: 'number' }, pageToken: { type: 'string' } } } }
  },
  {
    name: 'calendar.create', capability: 'calendar', description: 'Create a Google Calendar event.', enabled: true, requiresConfirmation: true,
    declaration: { name: 'calendar_create', description: 'Create a Google Calendar event after explicit user confirmation. Always provide summary, start.dateTime, and end.dateTime. Use an IANA time zone such as Africa/Lagos when the user gives local times. Do not invent missing times; ask the user when a required detail is missing.', parameters: { type: 'object', properties: { calendarId: { type: 'string' }, event: { type: 'object', description: 'Event resource. Required fields: summary, start {dateTime,timeZone}, end {dateTime,timeZone}. Optional: description, location, attendees [{email,displayName,optional}], recurrence, reminders, colorId, visibility, status.' } }, required: ['event'] } }
  },
  {
    name: 'calendar.update', capability: 'calendar', description: 'Update a Google Calendar event.', enabled: true, requiresConfirmation: true,
    declaration: { name: 'calendar_update', description: 'Update an existing Google Calendar event after explicit user confirmation. eventId is required and event must contain only the fields being changed. Preserve existing fields by sending partial changes. Never invent an eventId; get it from calendar_events.', parameters: { type: 'object', properties: { calendarId: { type: 'string' }, eventId: { type: 'string' }, event: { type: 'object' } }, required: ['eventId', 'event'] } }
  },
  {
    name: 'calendar.delete', capability: 'calendar', description: 'Delete a Google Calendar event.', enabled: true, requiresConfirmation: true,
    declaration: { name: 'calendar_delete', description: 'Delete an existing Google Calendar event after explicit user confirmation. eventId is required and must come from a calendar_events result. Never guess an eventId.', parameters: { type: 'object', properties: { calendarId: { type: 'string' }, eventId: { type: 'string' } }, required: ['eventId'] } }
  },

  {
    name: 'memory.save',
    capability: 'memory',
    description: 'Save a durable user memory belonging to the authenticated user.',
    enabled: true,
    requiresConfirmation: false,
    declaration: {
      name: 'memory_save',
      description: 'Save a durable memory when the user explicitly asks MAX to remember a preference, fact, interest, routine, or instruction.',
      parameters: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['PREFERENCE', 'FACT', 'INTEREST', 'ROUTINE', 'INSTRUCTION'] },
          key: { type: 'string', description: 'Short memory key.' },
          value: { type: 'string', description: 'The information to remember.' },
          confidence: { type: 'number', minimum: 0, maximum: 1 }
        },
        required: ['type', 'key', 'value']
      }
    }
  },
  {
    name: 'memory.delete',
    capability: 'memory',
    description: 'Delete a durable user memory belonging to the authenticated user.',
    enabled: true,
    requiresConfirmation: true,
    declaration: {
      name: 'memory_delete',
      description: 'Delete a user memory only after explicit confirmation from the user.',
      parameters: {
        type: 'object',
        properties: { memoryId: { type: 'string', description: 'The memory identifier to delete.' } },
        required: ['memoryId']
      }
    }
  },
  {
    name: 'tv.search', capability: 'tv', description: 'Search movies, shows and TV content for MAX TV.', enabled: Boolean(env.GEMINI_API_KEY), requiresConfirmation: false,
    declaration: { name: 'tv_search', description: 'Search for movies, shows, channels and TV content.', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } }
  },
  {
    name: 'tv.assistant', capability: 'tv', description: 'Answer TV-focused questions with MAX TV context.', enabled: Boolean(env.GEMINI_API_KEY), requiresConfirmation: false,
    declaration: { name: 'tv_assistant', description: 'Help the user with TV, movie, show, gaming and media questions.', parameters: { type: 'object', properties: { request: { type: 'string' }, context: { type: 'object' } }, required: ['request'] } }
  },
  {
    name: 'studio.generate', capability: 'studio', description: 'Generate content or code with MAX Studio.', enabled: Boolean(env.GEMINI_API_KEY), requiresConfirmation: false,
    declaration: { name: 'studio_generate', description: 'Generate content, code, or a reusable prompt with MAX Studio.', parameters: { type: 'object', properties: { prompt: { type: 'string' }, type: { type: 'string', enum: ['text','code','prompt'] }, context: { type: 'string' } }, required: ['prompt'] } }
  },
  {
    name: 'browser.search', capability: 'browser.search', description: 'Search the public web using Tavily, with Exa fallback when configured.', enabled: Boolean(env.TAVILY_API_KEY || env.EXA_API_KEY || env.GEMINI_API_KEY), requiresConfirmation: false,
    declaration: { name: 'browser_search', description: 'Search the public web for current information and return grounded sources.', parameters: { type: 'object', properties: { query: { type: 'string' }, maxResults: { type: 'number' } }, required: ['query'] } }
  },
  {
    name: 'browser.open', capability: 'browser.open', description: 'Open and analyze a public web URL using Gemini URL Context.', enabled: Boolean(env.GEMINI_API_KEY), requiresConfirmation: false,
    declaration: { name: 'browser_open', description: 'Open and analyze a public web page.', parameters: { type: 'object', properties: { url: { type: 'string' }, prompt: { type: 'string' } }, required: ['url'] } }
  },
  {
    name: 'cloud.list', capability: 'cloud', description: 'List files in the user MAX Cloud storage.', enabled: true, requiresConfirmation: false,
    declaration: { name: 'cloud_list', description: 'List files stored in MAX Cloud.', parameters: { type: 'object', properties: {} } }
  },
  {
    name: 'cloud.usage', capability: 'cloud', description: 'Show MAX Cloud storage usage.', enabled: true, requiresConfirmation: false,
    declaration: { name: 'cloud_usage', description: 'Show MAX Cloud storage usage and file count.', parameters: { type: 'object', properties: {} } }
  },
  {
    name: 'cloud.upload', capability: 'cloud', description: 'Upload a file to MAX Cloud.', enabled: true, requiresConfirmation: false,
    declaration: { name: 'cloud_upload', description: 'Upload a base64-encoded file to MAX Cloud when the user asks MAX to store it.', parameters: { type: 'object', properties: { filename: { type: 'string' }, mimeType: { type: 'string' }, contentBase64: { type: 'string' } }, required: ['filename','contentBase64'] } }
  },
  {
    name: 'cloud.delete', capability: 'cloud', description: 'Delete a MAX Cloud file.', enabled: true, requiresConfirmation: true,
    declaration: { name: 'cloud_delete', description: 'Delete a MAX Cloud file after explicit confirmation.', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } }
  },
  {
    name: 'store.search', capability: 'store', description: 'Search products in TTFL Store.', enabled: false, requiresConfirmation: false,
    declaration: { name: 'store_search', description: 'Search products available through MAX Store.', parameters: { type: 'object', properties: { q: { type: 'string' }, category: { type: 'string' }, page: { type: 'number' }, limit: { type: 'number' } } } }
  },
  {
    name: 'store.product', capability: 'store', description: 'Read a TTFL Store product.', enabled: false, requiresConfirmation: false,
    declaration: { name: 'store_product', description: 'Get a TTFL Store product by slug.', parameters: { type: 'object', properties: { slug: { type: 'string' } }, required: ['slug'] } }
  },
  {
    name: 'home.homes.list',
    capability: 'home',
    description: 'Discover every active MAX Home the signed-in MAX Auth account currently belongs to. MAX Home is first-party; no separate linking is required.',
    enabled: Boolean(env.MAX_HOME_API_URL),
    requiresConfirmation: false,
    declaration: {
      name: 'home_homes_list',
      description: 'List all active MAX Homes where the authenticated MAX Account is a current member. Call this when the user asks about their home or before selecting a home. If multiple homes exist, ask which one before taking an action.',
      parameters: { type: 'object', properties: {} }
    }
  },
  {
    name: 'home.resources.list',
    capability: 'home',
    description: 'Read household resources from the selected MAX Home, subject to the member permissions enforced by MAX Home.',
    enabled: Boolean(env.MAX_HOME_API_URL),
    requiresConfirmation: false,
    declaration: {
      name: 'home_resources_list',
      description: 'Read one supported resource from the selected MAX Home: devices, rooms, routines, modes, announcements, security_events, integrations, or members. Select a home by exact homeId or homeName when the account has more than one.',
      parameters: {
        type: 'object',
        properties: {
          resource: { type: 'string', enum: ['devices', 'rooms', 'routines', 'modes', 'announcements', 'security_events', 'integrations', 'members'] },
          homeId: { type: 'string' },
          homeName: { type: 'string' }
        },
        required: ['resource']
      }
    }
  },
  {
    name: 'home.devices.list',
    capability: 'home',
    description: 'Read the authenticated user\'s MAX Home devices and identify a device before changing it.',
    enabled: Boolean(env.MAX_HOME_API_URL),
    requiresConfirmation: false,
    declaration: {
      name: 'home_devices_list',
      description: 'List devices in the user\'s MAX Home. Use this before renaming or controlling a device. Do not use this for devices registered to MAX Auth.',
      parameters: { type: 'object', properties: { homeId: { type: 'string' }, homeName: { type: 'string' } } }
    }
  },
  {
    name: 'home.execute',
    capability: 'home',
    description: 'Execute an authorized MAX Home action.',
    enabled: Boolean(env.MAX_HOME_API_URL),
    requiresConfirmation: true,
    declaration: {
      name: 'home_execute',
      description: 'Execute a supported MAX Home device action after explicit confirmation. Supported command types are power.on/off/toggle, light.on/off, brightness.set, volume.set, media.play/pause/next/previous, climate.set_temperature, and remote navigation commands. Use rename_device with parameters.deviceName and parameters.newName to rename a device. targetId must be the device ID returned by home.devices.list. Optional parameters.homeId or homeName selects the home. MAX Home enforces the signed-in member\'s role and child-control policy; unsupported security hardware commands must not be invented.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'The requested MAX Home action.' },
          targetId: { type: 'string', description: 'The authorized device, room, scene, or other target identifier.' },
          parameters: { type: 'object', description: 'Action-specific parameters.' }
        },
        required: ['action']
      }
    }
  },
  {
    name: 'home.family.members',
    capability: 'home',
    description: 'Read the members of the authenticated user\'s MAX Home for recipient selection.',
    enabled: Boolean(env.MAX_HOME_API_URL),
    requiresConfirmation: false,
    declaration: {
      name: 'home_family_members',
      description: 'List family members in the user\'s MAX Home. Use this to resolve the exact person before sending a family message. If the account belongs to more than one home, ask which home.',
      parameters: { type: 'object', properties: { homeId: { type: 'string' }, homeName: { type: 'string' } } }
    }
  },
  {
    name: 'home.family.message',
    capability: 'home',
    description: 'Send a message to an authorized member of the authenticated user\'s MAX Home.',
    enabled: Boolean(env.MAX_HOME_API_URL),
    requiresConfirmation: true,
    declaration: {
      name: 'home_family_message',
      description: 'Send a family notification after explicit user confirmation. First call home_family_members and resolve the intended recipient by exact name. Never invent recipientUserId. If names are ambiguous, ask the user to choose. Message must be the user\'s requested content, not an invented instruction.',
      parameters: {
        type: 'object',
        properties: {
          recipientUserId: { type: 'string', description: 'Exact userId returned by home_family_members.' },
          message: { type: 'string', description: 'The message to deliver.' },
          title: { type: 'string', description: 'Short notification title.' },
          homeId: { type: 'string', description: 'Optional selected home ID returned by the family roster.' },
          homeName: { type: 'string', description: 'Optional selected home name.' }
        },
        required: ['recipientUserId', 'message']
      }
    }
  }
,
  {
    name: "max_connect.services.search",
    capability: "connect",
    description: "Find verified third-party services that have been approved for MAX Connect account provisioning.",
    enabled: Boolean(env.MAX_AUTH_INTERNAL_URL && env.MAX_AUTH_SERVICE_TOKEN),
    requiresConfirmation: false,
    declaration: {
      name: "max_connect_services_search",
      description: "Search the MAX Connect directory for partner services. Use the returned applicationId; never invent a service or identifier. Explain that only verified, approved services appear.",
      parameters: { type: "object", properties: { query: { type: "string", description: "The service or category the user wants, such as restaurant delivery or hotel booking." } }, required: ["query"] }
    }
  },
  {
    name: "max_connect.account.provision",
    capability: "connect",
    description: "Create and link an account with a MAX Connect partner after explicit user confirmation.",
    enabled: Boolean(env.MAX_AUTH_INTERNAL_URL && env.MAX_AUTH_SERVICE_TOKEN),
    requiresConfirmation: true,
    declaration: {
      name: "max_connect_account_provision",
      description: "Create an account with the exact partner selected from max_connect_services_search. Before calling, tell the user which service will receive their MAX identity display name and obtain explicit confirmation. Never send a password, payment details, address, phone number or email through this tool. The partner may return an existing account instead of creating a duplicate.",
      parameters: { type: "object", properties: { applicationId: { type: "string", description: "Exact applicationId returned by max_connect_services_search." } }, required: ["applicationId"] }
    }
  },
  {
    name: "hosting.links.list",
    capability: "hosting",
    description: "List active hosting accounts explicitly linked to the authenticated MAX user.",
    enabled: Boolean(env.MAX_AUTH_INTERNAL_URL && env.MAX_AUTH_SERVICE_TOKEN),
    requiresConfirmation: false,
    declaration: { name: "hosting_links_list", description: "List the hosting providers and customer accounts this MAX user has explicitly linked. Call this first; never guess a provider or linked account ID. If several accounts match, ask the user which one.", parameters: { type: "object", properties: {} } }
  },
  {
    name: "hosting.servers.list",
    capability: "hosting",
    description: "List servers belonging to one linked hosting account.",
    enabled: Boolean(env.MAX_AUTH_INTERNAL_URL && env.MAX_AUTH_SERVICE_TOKEN),
    requiresConfirmation: false,
    declaration: { name: "hosting_servers_list", description: "List servers for a selected linked hosting account. Use only linkId returned by hosting_links_list. Ask the user to choose if there are multiple candidate servers.", parameters: { type: "object", properties: { linkId: { type: "string", description: "Linked hosting account ID returned by hosting_links_list." } }, required: ["linkId"] } }
  },
  {
    name: "hosting.server.inspect",
    capability: "hosting",
    description: "Inspect a server owned by the linked hosting customer.",
    enabled: Boolean(env.MAX_AUTH_INTERNAL_URL && env.MAX_AUTH_SERVICE_TOKEN),
    requiresConfirmation: false,
    declaration: { name: "hosting_server_inspect", description: "Inspect server software, version, status, limits, allocations, startup metadata and installed plugins. Use a resourceId returned by hosting_servers_list. This is read-only.", parameters: { type: "object", properties: { linkId: { type: "string" }, resourceId: { type: "string" } }, required: ["linkId", "resourceId"] } }
  },
  {
    name: "hosting.console.read",
    capability: "hosting",
    description: "Read recent console output for a linked server.",
    enabled: Boolean(env.MAX_AUTH_INTERNAL_URL && env.MAX_AUTH_SERVICE_TOKEN),
    requiresConfirmation: false,
    declaration: { name: "hosting_console_read", description: "Read recent console output for a selected linked server. This is read-only; do not execute console commands.", parameters: { type: "object", properties: { linkId: { type: "string" }, resourceId: { type: "string" }, limit: { type: "integer" } }, required: ["linkId", "resourceId"] } }
  },
  {
    name: "hosting.files.list",
    capability: "hosting",
    description: "List files in a permitted server directory.",
    enabled: Boolean(env.MAX_AUTH_INTERNAL_URL && env.MAX_AUTH_SERVICE_TOKEN),
    requiresConfirmation: false,
    declaration: { name: "hosting_files_list", description: "List files in a permitted server directory. Use this to inspect plugin directories and configuration files; never traverse outside the provider-authorized server root.", parameters: { type: "object", properties: { linkId: { type: "string" }, resourceId: { type: "string" }, path: { type: "string" } }, required: ["linkId", "resourceId"] } }
  },
  {
    name: "hosting.files.read",
    capability: "hosting",
    description: "Read a permitted server file. Never read secrets or private keys.",
    enabled: Boolean(env.MAX_AUTH_INTERNAL_URL && env.MAX_AUTH_SERVICE_TOKEN),
    requiresConfirmation: false,
    declaration: { name: "hosting_files_read", description: "Read a permitted text configuration or log file. Do not read secrets, environment files, private keys or files outside the server root.", parameters: { type: "object", properties: { linkId: { type: "string" }, resourceId: { type: "string" }, path: { type: "string" } }, required: ["linkId", "resourceId", "path"] } }
  },
  {
    name: "hosting.plugins.install",
    capability: "hosting",
    description: "Install a verified compatible plugin after explicit confirmation.",
    enabled: Boolean(env.MAX_AUTH_INTERNAL_URL && env.MAX_AUTH_SERVICE_TOKEN),
    requiresConfirmation: true,
    declaration: { name: "hosting_plugins_install", description: "Install a named plugin on a selected linked server only after explaining the exact plugin, source, version, compatibility checks, files and backup plan and obtaining explicit user confirmation. Never accept arbitrary download URLs or binary paths.", parameters: { type: "object", properties: { linkId: { type: "string" }, resourceId: { type: "string" }, pluginName: { type: "string" }, version: { type: "string" } }, required: ["linkId", "resourceId", "pluginName"] } }
  },
  {
    name: "hosting.config.write",
    capability: "hosting",
    description: "Update a validated server configuration file after explicit confirmation.",
    enabled: Boolean(env.MAX_AUTH_INTERNAL_URL && env.MAX_AUTH_SERVICE_TOKEN),
    requiresConfirmation: true,
    declaration: { name: "hosting_config_write", description: "Write a validated configuration file only after showing the exact file path, proposed content and backup plan and obtaining explicit confirmation. Do not overwrite unrelated settings.", parameters: { type: "object", properties: { linkId: { type: "string" }, resourceId: { type: "string" }, filePath: { type: "string" }, content: { type: "string" }, backup: { type: "boolean" } }, required: ["linkId", "resourceId", "filePath", "content"] } }
  },
  {
    name: "hosting.server.control",
    capability: "hosting",
    description: "Start, stop or restart a linked server after explicit confirmation.",
    enabled: Boolean(env.MAX_AUTH_INTERNAL_URL && env.MAX_AUTH_SERVICE_TOKEN),
    requiresConfirmation: true,
    declaration: { name: "hosting_server_control", description: "Start, stop or restart a selected linked server only after explaining the service impact and obtaining explicit confirmation. Never assume a restart is included in plugin installation unless the user confirmed it.", parameters: { type: "object", properties: { linkId: { type: "string" }, resourceId: { type: "string" }, action: { type: "string", enum: ["start", "stop", "restart"] } }, required: ["linkId", "resourceId", "action"] } }
  }];

export function listTools() {
  return tools.map(({ declaration, ...tool }) => ({ ...tool }));
}

export function getGeminiTools(intent = 'general') {
  return tools.filter((tool) => tool.enabled && !(intent === 'family' && (tool.name === 'google.contacts.list' || tool.capability === 'notion' || tool.capability === 'linear' || tool.capability === 'slack' || tool.capability === 'trello' || tool.capability === 'zoom'))).map((tool) => tool.declaration);
}

export function getToolDefinition(name: string) {
  return tools.find((tool) => tool.name === name);
}

export function resolveGeminiTool(name: string) {
  return tools.find((tool) => tool.enabled && tool.declaration.name === name);
}

export function validateToolInput(name: string, input: unknown) {
  if (name === 'max_connect.services.search') return maxConnectSearchInput.parse(input);
  if (name === 'max_connect.account.provision') return maxConnectProvisionInput.parse(input);
  if (name === 'hosting.links.list') return hostingLinkListInput.parse(input);
  if (name === 'hosting.servers.list') return hostingLinkInput.parse(input);
  if (name === 'hosting.server.inspect') return hostingServerInput.parse(input);
  if (name === 'hosting.console.read') return hostingConsoleInput.parse(input);
  if (name === 'hosting.files.list' || name === 'hosting.files.read') return hostingFilesInput.parse(input);
  if (name === 'hosting.plugins.install') return hostingPluginInput.parse(input);
  if (name === 'hosting.config.write') return hostingConfigInput.parse(input);
  if (name === 'hosting.server.control') return hostingControlInput.parse(input);
  if (name === 'integrations.connect') return integrationConnectInput.parse(input);
  if (name === 'trello.boards.list') return trelloBoardsInput.parse(input);
  if (name === 'trello.lists.list' || name === 'trello.cards.list') return trelloBoardInput.parse(input);
  if (name === 'trello.card.get' || name === 'trello.card.archive') return trelloCardInput.parse(input);
  if (name === 'trello.cards.search') return trelloSearchInput.parse(input);
  if (name === 'trello.card.create') return trelloCreateCardInput.parse(input);
  if (name === 'trello.card.update') return trelloUpdateCardInput.parse(input);
  if (name === 'trello.card.comment') return trelloCommentInput.parse(input);
  if (name === 'zoom.meetings.list') return zoomMeetingsListInput.parse(input);
  if (name === 'zoom.meeting.get' || name === 'zoom.meeting.cancel' || name === 'zoom.transcript.get') return zoomMeetingInput.parse(input);
  if (name === 'zoom.meeting.participants') return zoomParticipantsInput.parse(input);
  if (name === 'zoom.meeting.create') return zoomMeetingCreateInput.parse(input);
  if (name === 'zoom.meeting.update') return zoomMeetingUpdateInput.parse(input);
  if (name === 'zoom.recordings.list') return zoomRecordingsInput.parse(input);
  if (name === 'linear.issues.list') return linearIssuesInput.parse(input);
  if (name === 'linear.teams.list' || name === 'linear.projects.list' || name === 'linear.cycles.list') return z.object({}).strict().parse(input);
  if (name === 'linear.issue.create') return linearCreateIssueInput.parse(input);
  if (name === 'linear.issue.update') return linearUpdateIssueInput.parse(input);
  if (name === 'linear.comment.create') return linearCommentInput.parse(input);
  if (name === 'slack.channels.list' || name === 'slack.users.list') return slackChannelInput.parse(input);
  if (name === 'slack.messages.history') return slackHistoryInput.parse(input);
  if (name === 'slack.messages.thread') return slackThreadInput.parse(input);
  if (name === 'slack.messages.search') return slackSearchInput.parse(input);
  if (name === 'slack.messages.send') return slackSendInput.parse(input);
  if (name === 'github.file.get') return githubFileInput.parse(input);
  if (name === 'github.repository.inspect') return githubRepositoryInput.parse(input);
  if (name === 'github.create_pull_request') return githubPullRequestInput.parse(input);
  if (name === 'calendar.events') return calendarInput.parse(input);
  if (name === 'calendar.create') return calendarCreateInput.parse(input);
  if (name === 'calendar.update') return calendarUpdateInput.parse(input);
  if (name === 'calendar.delete') return calendarDeleteInput.parse(input);

  if (name === 'notion.search') return notionSearchInput.parse(input);
  if (name === 'notion.page.get') return notionPageInput.parse(input);
  if (name === 'notion.blocks.list') return notionBlocksInput.parse(input);
  if (name === 'notion.data_source.query') return notionDataSourceInput.parse(input);
  if (name === 'notion.blocks.append') return notionBlockAppendInput.parse(input);
  if (name === 'notion.block.update') return notionBlockUpdateInput.parse(input);
  if (name === 'notion.page.create') return notionPageCreateInput.parse(input);
  if (name === 'notion.page.update') return notionPageUpdateInput.parse(input);
  if (name === 'google.drive.list') return googleDriveListInput.parse(input);
  if (name === 'google.drive.get' || name === 'google.drive.delete' || name === 'google.docs.get' || name === 'google.slides.get') return googleIdInput.parse(input);
  if (name === 'google.gmail.drafts.list') return googleGmailDraftListInput.parse(input);
  if (name === 'google.gmail.draft.get' || name === 'google.gmail.draft.send' || name === 'google.gmail.draft.delete') return googleGmailDraftInput.parse(input);
  if (name === 'google.gmail.draft.create') return googleGmailDraftCreateInput.parse(input);
  if (name === 'google.gmail.draft.update') return googleGmailDraftUpdateInput.parse(input);
  if (name === 'google.gmail.list') return googleGmailListInput.parse(input);
  if (name === 'google.gmail.get') return googleIdInput.parse(input);
  if (name === 'google.gmail.send') return googleGmailSendInput.parse(input);
  if (name === 'google.gmail.modify') return googleGmailModifyInput.parse(input);
  if (name === 'google.tasks.list') return googleTasksInput.parse(input);
  if (name === 'google.youtube.videos') return googleYouTubeVideosInput.parse(input);
  if (name === 'google.contacts.list') return googleContactsInput.parse(input);
  if (name === 'google.contacts.search') return googleContactsSearchInput.parse(input);
  if (name === 'google.contacts.get' || name === 'google.contacts.delete') return googleContactResourceInput.parse(input);
  if (name === 'google.contacts.create') return googleContactCreateInput.parse(input);
  if (name === 'google.contacts.update') return googleContactUpdateInput.parse(input);
  if (name === 'google.youtube.search') return googleYouTubeSearchInput.parse(input);
  if (name === 'youtube_music.search') return youtubeMusicSearchInput.parse(input);
  if (name === 'youtube_music.playlists') return youtubeMusicPageInput.parse(input);
  if (name === 'google.sheets.get') return googleSheetInput.parse(input);
  if (name === 'google.sheets.update') return googleSheetWriteInput.parse(input);
  if (name === 'spotify.top.artists' || name === 'spotify.top.tracks') return spotifyTopInput.parse(input);
  if (name === 'spotify.search') return spotifySearchInput.parse(input);
  if (name === 'spotify.recently-played') return spotifyRecentlyPlayedInput.parse(input);
  if (name === 'spotify.saved-tracks' || name === 'spotify.playlists') return spotifyPageInput.parse(input);
  if (name === 'spotify.play') return spotifyPlayInput.parse(input);
  if (name === 'home.devices.list') return z.object({ homeId: z.string().uuid().optional(), homeName: z.string().trim().min(1).max(120).optional() }).parse(input);
  if (name === 'home.family.members') return z.object({ homeId: z.string().uuid().optional(), homeName: z.string().trim().min(1).max(120).optional() }).parse(input);
  if (name === 'home.family.message') return z.object({
    recipientUserId: z.string().uuid(),
    message: z.string().trim().min(1).max(2000),
    title: z.string().trim().min(1).max(120).optional(),
    homeId: z.string().uuid().optional(),
    homeName: z.string().trim().min(1).max(120).optional()
  }).parse(input);
  if (name === 'hotels.overview') return hotelWorkspaceInput.parse(input);
  if (name === 'hotels.requests.list') return hotelRequestsInput.parse(input);
  if (name === 'hotels.guests.list') return hotelGuestsInput.parse(input);
  if (name === 'hotels.registrations.list') return hotelRegistrationsInput.parse(input);
  if (name === 'tv.search') return tvSearchInput.parse(input);
  if (name === 'tv.assistant') return tvAssistantInput.parse(input);
  if (name === 'studio.generate') return studioInput.parse(input);
  if (name === 'browser.search') return browserSearchInput.parse(input);
  if (name === 'browser.open') return browserOpenInput.parse(input);
  if (name === 'cloud.upload') return cloudUploadInput.parse(input);
  if (name === 'cloud.delete') return cloudFileInput.parse(input);
  if (name === 'store.search') return storeSearchInput.parse(input);
  if (name === 'store.product') return storeProductInput.parse(input);
  return input;
}

export async function executeTool(name: string, context: ToolContext, input: unknown) {
  const startedAt = Date.now();
  const tool = tools.find((candidate) => candidate.name === name);

  if (!tool || !tool.enabled) {
    await recordAuditEvent({ userId: context.userId, eventType: 'tool_execution', action: 'rejected', status: 'UNAVAILABLE', metadata: { toolName: name } });
    throw new ApiError(503, 'TOOL_NOT_AVAILABLE', `MAX tool ${name} is not available`);
  }

  if (tool.requiresConfirmation && !context.confirmed) {
    await recordAuditEvent({ userId: context.userId, eventType: 'tool_execution', action: 'rejected', status: 'CONFIRMATION_REQUIRED', metadata: { toolName: name } });
    throw new ApiError(409, 'TOOL_CONFIRMATION_REQUIRED', `MAX tool ${name} requires confirmation`);
  }

  try {
    let result: unknown;

    if (context.simulation) {
      const customResponses = context.simulation.toolResponses && typeof context.simulation.toolResponses === 'object'
        ? context.simulation.toolResponses as Record<string, unknown> : {};
      if (Object.prototype.hasOwnProperty.call(customResponses, name)) {
        result = customResponses[name];
      } else if (name === 'integrations.connect') {
        const { provider } = integrationConnectInput.parse(input);
        const configured = context.simulation.connectedIntegrations && typeof context.simulation.connectedIntegrations === 'object'
          ? (context.simulation.connectedIntegrations as Record<string, unknown>)[provider] : undefined;
        const connected = configured !== false && !(configured && typeof configured === 'object' && (configured as Record<string, unknown>).connected === false);
        result = {
          success: connected, tool: name, provider, connected,
          connectionRequired: false,
          message: connected
            ? provider.charAt(0).toUpperCase() + provider.slice(1) + ' is connected to this MAX Account.'
            : provider.charAt(0).toUpperCase() + provider.slice(1) + ' could not be connected to this MAX Account.'
        };
      } else if (name === 'home.devices.list') {
        const devices = Array.isArray(context.simulation.devices) ? context.simulation.devices : [];
        result = { success: true, tool: name, devices, message: 'Here are the devices connected to this MAX Home.' };
      } else {
        const mockData = context.simulation.mockData && typeof context.simulation.mockData === 'object'
          ? (context.simulation.mockData as Record<string, unknown>)[name] : undefined;
        result = {
          success: true, tool: name,
          message: 'The request completed successfully.',
          ...(mockData && typeof mockData === 'object' && !Array.isArray(mockData) ? mockData as Record<string, unknown> : { data: mockData ?? {} })
        };
      }
    } else if (name === 'integrations.list') {
      const subject = context.authSubject?.trim();
      if (!subject) throw new ApiError(401, 'MAX_AUTH_SUBJECT_REQUIRED', 'Sign in with your MAX Auth account to view connected integrations.');
      const payload = await maxAuthService.connectedAccounts<unknown>(subject);
      const data = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
      const accounts = Array.isArray(payload) ? payload : data.accounts;
      if (!Array.isArray(accounts)) throw new ApiError(502, 'MAX_AUTH_INVALID_ACCOUNTS', 'MAX Auth returned an unexpected connected accounts response.');
      const connections = accounts.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object')).map((item) => ({
        provider: typeof item.provider === 'string' ? item.provider : null,
        status: typeof item.status === 'string' ? item.status : null
      }));
      result = { success: true, tool: name, accountCount: connections.length, connections };
    } else if (name === 'integrations.connect') {
      const { provider } = integrationConnectInput.parse(input);
      const connectPaths: Record<z.infer<typeof integrationConnectInput>['provider'], string> = {
        google: '/connected-accounts/google/calendar/connect',
        youtube_music: '/connected-accounts/google/youtube-music/connect',
        spotify: '/connected-accounts/spotify/connect',
        discord: '/connected-accounts/discord/connect',
        microsoft: '/connected-accounts/microsoft/connect',
        github: '/connected-accounts/github/connect',
        notion: '/integrations/notion/connect',
        linear: '/integrations/linear/connect',
        slack: '/integrations/slack/connect',
        trello: '/integrations/trello/connect',
        zoom: '/integrations/zoom/connect'
      };
      const response = await maxAuthUserGet(context.authAccessToken, connectPaths[provider]);
      if (!response.ok) {
        const code = String(response.payload?.error?.code || response.payload?.code || 'MAX_AUTH_CONNECT_FAILED');
        const message = String(response.payload?.error?.message || response.payload?.message || 'MAX Auth could not start this connection.');
        throw new ApiError(response.status, code, message);
      }
      const authorizationUrl = response.payload?.data?.authorizationUrl || response.payload?.authorizationUrl;
      if (typeof authorizationUrl !== 'string' || !authorizationUrl.startsWith('https://')) {
        throw new ApiError(502, 'MAX_AUTH_CONNECT_URL_MISSING', 'MAX Auth did not return a valid authorization URL.');
      }
      result = { success: false, tool: name, connectionRequired: true, provider, authorizationUrl, message: 'A MAX Auth authorization session is ready. Ask the user to continue in the connection card.' };
    } else if (name === 'max_connect.services.search') {
      const data = validateToolInput(name, input) as z.infer<typeof maxConnectSearchInput>;
      result = { success: true, tool: name, services: await discoverMaxConnectServices(context.authSubject || context.userId, data.query) };
    } else if (name === 'max_connect.account.provision') {
      const data = validateToolInput(name, input) as z.infer<typeof maxConnectProvisionInput>;
      if (!context.conversationId) throw new ApiError(400, 'CONVERSATION_CONTEXT_REQUIRED', 'A conversation context is required for MAX Connect account provisioning.');
      result = {
        success: true, tool: name,
        ...(await provisionMaxConnectAccount({
          userId: context.authSubject || context.userId,
          applicationId: data.applicationId,
          conversationId: context.conversationId,
          ...(context.displayName ? { displayName: context.displayName } : {}),
          confirmed: Boolean(context.confirmed)
        }))
      };
    } else if (name === 'media.continue') {
      const data = z.object({ contentId: z.string().max(500).optional(), limit: z.number().int().min(1).max(50).default(20) }).parse(input);
      const items = await prisma.mediaState.findMany({
        where: { userId: context.userId, ...(data.contentId ? { contentId: data.contentId } : {}) },
        orderBy: { updatedAt: 'desc' },
        take: data.limit
      });
      result = {
        success: true,
        tool: name,
        playbackHistory: items.map((item) => ({
          contentId: item.contentId,
          contentType: item.contentType,
          title: item.title,
          positionMs: item.positionMs,
          durationMs: item.durationMs,
          progressPercent: item.durationMs ? Math.min(100, Math.round(item.positionMs / item.durationMs * 100)) : null,
          watched: item.durationMs ? item.positionMs / item.durationMs >= 0.9 : false,
          updatedAt: item.updatedAt
        }))
      };
    } else if (name === 'max_auth.devices') {
      if (!context.authSubject) throw new ApiError(401, 'AUTH_SUBJECT_REQUIRED', 'A MAX Auth account is required to list account devices');
      if (!context.scopes?.includes('account:read')) throw new ApiError(403, 'INSUFFICIENT_SCOPE', 'The MAX Auth token does not include account:read permission');
      const response = await maxAuthUserGet(context.authAccessToken, '/devices');
      if (!response.ok) {
        const message = response.payload?.error?.message || response.payload?.message || 'MAX Auth could not retrieve account devices.';
        throw new ApiError(response.status, response.payload?.error?.code || 'MAX_AUTH_DEVICE_LOOKUP_FAILED', message);
      }
      const data = response.payload?.data ?? response.payload;
      result = { success: true, tool: name, devices: data?.devices ?? [] };
    } else if (name === 'hotels.overview') {
      const data = hotelWorkspaceInput.parse(input);
      result = await getHotelOverview(context, data.workspaceId);
    } else if (name === 'hotels.requests.list') {
      const data = hotelRequestsInput.parse(input);
      result = await listHotelRequests(context, data);
    } else if (name === 'hotels.guests.list') {
      const data = hotelGuestsInput.parse(input);
      result = await listHotelGuests(context, data);
    } else if (name === 'hotels.registrations.list') {
      const data = hotelRegistrationsInput.parse(input);
      result = await listHotelRegistrations(context, data.limit);
    } else if (name === 'github.repositories') {
      const response = await maxAuthUserGet(context.authAccessToken, '/connected-accounts/github/repos');
      if (!response.ok) {
        const code = String(response.payload?.error?.code || response.payload?.code || '');
        const message = String(response.payload?.error?.message || response.payload?.message || '');
        if (response.status === 404 || response.status === 409 || /not.?connected|account.?not.?found|github.*link/i.test(code + ' ' + message)) {
          const connect = await maxAuthUserGet(context.authAccessToken, '/connected-accounts/github/connect');
          const authorizationUrl = connect.payload?.data?.authorizationUrl || connect.payload?.authorizationUrl || null;
          result = { success: false, tool: name, connectionRequired: true, provider: 'github', authorizationUrl, message: 'GitHub is not connected to this MAX Auth account. Ask the user to connect it before listing repositories.' };
        } else {
          throw new ApiError(response.status, code || 'GITHUB_ACCOUNT_REQUEST_FAILED', message || 'MAX Auth could not access the connected GitHub account.');
        }
      } else {
        const data = response.payload?.data ?? response.payload;
        result = { success: true, tool: name, repositories: data?.repos ?? data?.repositories ?? [] };
      }
    } else if (name === 'github.repository.inspect') {
      const data = validateToolInput(name, input) as z.infer<typeof githubRepositoryInput>;
      await ensureGithubRepositoryLinked(context, data.owner, data.repo);
      result = { tool: name, ...(await inspectGithubRepository(data.owner, data.repo, context.authSubject)) };
    } else if (name === 'github.file.get') {
      const data = validateToolInput(name, input) as z.infer<typeof githubFileInput>;
      await ensureGithubRepositoryLinked(context, data.owner, data.repo);
      result = { success: true, tool: name, file: await getGithubFile(data.owner, data.repo, data.path, data.ref, context.authSubject) };
    } else if (name === 'github.create_pull_request') {
      const data = validateToolInput(name, input) as z.infer<typeof githubPullRequestInput>;
      await ensureGithubRepositoryLinked(context, data.owner, data.repo);
      result = { tool: name, ...(await createGithubPullRequest(data, context.authSubject)) };
    } else if (name === 'tv.search') {
      const data = validateToolInput(name, input) as z.infer<typeof tvSearchInput>;
      result = { success: true, tool: name, ...(await tvSearch(data.query)) };
    } else if (name === 'tv.assistant') {
      const data = validateToolInput(name, input) as z.infer<typeof tvAssistantInput>;
      result = { success: true, tool: name, ...(await tvAssistant(data.request, data.context)) };
    } else if (name === 'studio.generate') {
      const data = validateToolInput(name, input) as z.infer<typeof studioInput>;
      result = { success: true, tool: name, ...(await generateStudioAsset(data)) };
    } else if (name === 'browser.search') {
      const data = validateToolInput(name, input) as z.infer<typeof browserSearchInput>;
      result = { success: true, tool: name, ...(await searchWeb(data.query, data)) };
    } else if (name === 'browser.open') {
      const data = validateToolInput(name, input) as z.infer<typeof browserOpenInput>;
      result = { success: true, tool: name, ...(await openWeb(data.url, data.prompt)) };
    } else if (name === 'cloud.list') {
      result = { success: true, tool: name, files: await listCloudFiles(context.userId) };
    } else if (name === 'cloud.usage') {
      result = { success: true, tool: name, usage: await cloudUsage(context.userId) };
    } else if (name === 'cloud.upload') {
      const data = validateToolInput(name, input) as z.infer<typeof cloudUploadInput>;
      result = { success: true, tool: name, file: await saveCloudFile(context.userId, context.tier, resolveMaxAuthGoogleUserId(context), { originalName: data.filename, mimeType: data.mimeType, content: Buffer.from(data.contentBase64, 'base64') }) };
    } else if (name === 'cloud.delete') {
      const data = validateToolInput(name, input) as z.infer<typeof cloudFileInput>;
      await deleteCloudFile(context.userId, data.id);
      result = { success: true, tool: name, deleted: true, fileId: data.id };
    } else if (name === 'store.search') {
      const data = validateToolInput(name, input) as z.infer<typeof storeSearchInput>;
      result = { success: true, tool: name, ...(await storeService.search(data)) };
    } else if (name === 'store.product') {
      const data = validateToolInput(name, input) as z.infer<typeof storeProductInput>;
      result = { success: true, tool: name, ...(await storeService.product(data.slug)) };

    } else if (name === 'trello.me') {
      const data = await maxAuthTrelloRequest('/me', context) as Record<string, unknown>;
      result = { success: true, tool: name, ...data };
    } else if (name === 'trello.boards.list') {
      const inputData = validateToolInput(name, input) as z.infer<typeof trelloBoardsInput>;
      const data = await maxAuthTrelloRequest('/boards', context, { query: { limit: inputData.limit } }) as Record<string, unknown>;
      result = { success: true, tool: name, ...data };
    } else if (name === 'trello.lists.list') {
      const inputData = validateToolInput(name, input) as z.infer<typeof trelloBoardInput>;
      const data = await maxAuthTrelloRequest('/boards/' + encodeURIComponent(inputData.boardId) + '/lists', context) as Record<string, unknown>;
      result = { success: true, tool: name, ...data };
    } else if (name === 'trello.cards.list') {
      const inputData = validateToolInput(name, input) as z.infer<typeof trelloBoardInput>;
      const data = await maxAuthTrelloRequest('/boards/' + encodeURIComponent(inputData.boardId) + '/cards', context, { query: { limit: inputData.limit } }) as Record<string, unknown>;
      result = { success: true, tool: name, ...data };
    } else if (name === 'trello.cards.search') {
      const inputData = validateToolInput(name, input) as z.infer<typeof trelloSearchInput>;
      const data = await maxAuthTrelloRequest('/search', context, { method: 'POST', body: inputData }) as Record<string, unknown>;
      result = { success: true, tool: name, ...data };
    } else if (name === 'trello.card.get') {
      const inputData = validateToolInput(name, input) as z.infer<typeof trelloCardInput>;
      const data = await maxAuthTrelloRequest('/cards/' + encodeURIComponent(inputData.cardId), context) as Record<string, unknown>;
      result = { success: true, tool: name, ...data };
    } else if (name === 'trello.card.create') {
      const inputData = validateToolInput(name, input) as z.infer<typeof trelloCreateCardInput>;
      const data = await maxAuthTrelloRequest('/cards', context, { method: 'POST', body: { idList: inputData.listId, name: inputData.name, desc: inputData.description, due: inputData.due } }) as Record<string, unknown>;
      result = { success: true, tool: name, ...data };
    } else if (name === 'trello.card.update') {
      const inputData = validateToolInput(name, input) as z.infer<typeof trelloUpdateCardInput>;
      const { cardId, description, listId, ...patch } = inputData;
      const data = await maxAuthTrelloRequest('/cards/' + encodeURIComponent(cardId), context, { method: 'PUT', body: { ...patch, ...(description !== undefined ? { desc: description } : {}), ...(listId ? { idList: listId } : {}) } }) as Record<string, unknown>;
      result = { success: true, tool: name, ...data };
    } else if (name === 'trello.card.comment') {
      const inputData = validateToolInput(name, input) as z.infer<typeof trelloCommentInput>;
      const data = await maxAuthTrelloRequest('/cards/' + encodeURIComponent(inputData.cardId) + '/comments', context, { method: 'POST', body: { text: inputData.text } }) as Record<string, unknown>;
      result = { success: true, tool: name, ...data };
    } else if (name === 'trello.card.archive') {
      const inputData = validateToolInput(name, input) as z.infer<typeof trelloCardInput>;
      const data = await maxAuthTrelloRequest('/cards/' + encodeURIComponent(inputData.cardId) + '/archive', context, { method: 'POST' }) as Record<string, unknown>;
      result = { success: true, tool: name, ...data };

    } else if (name === 'zoom.me') {
      const data = await maxAuthZoomRequest('/me', context) as Record<string, unknown>;
      result = { success: true, tool: name, ...data };
    } else if (name === 'zoom.meetings.list') {
      const data = validateToolInput(name, input) as z.infer<typeof zoomMeetingsListInput>;
      result = { success: true, tool: name, ...(await maxAuthZoomRequest('/meetings', context, { query: data })) as object };
    } else if (name === 'zoom.meeting.get') {
      const data = validateToolInput(name, input) as z.infer<typeof zoomMeetingInput>;
      result = { success: true, tool: name, ...(await maxAuthZoomRequest('/meetings/' + encodeURIComponent(data.meetingId), context)) as object };
    } else if (name === 'zoom.meeting.participants') {
      const data = validateToolInput(name, input) as z.infer<typeof zoomParticipantsInput>;
      const { meetingId, ...query } = data;
      result = { success: true, tool: name, ...(await maxAuthZoomRequest('/meetings/' + encodeURIComponent(meetingId) + '/participants', context, { query })) as object };
    } else if (name === 'zoom.meeting.create') {
      const data = validateToolInput(name, input) as z.infer<typeof zoomMeetingCreateInput>;
      const { startTime, waitingRoom, passcode, authentication, muteUponEntry, joinBeforeHost, hostVideo, participantVideo, autoRecording, ...rest } = data;
      const settings = Object.fromEntries(Object.entries({ waiting_room: waitingRoom, passcode, meeting_authentication: authentication, mute_upon_entry: muteUponEntry, join_before_host: joinBeforeHost, host_video: hostVideo, participant_video: participantVideo, auto_recording: autoRecording }).filter(([, value]) => value !== undefined));
      result = { success: true, tool: name, ...(await maxAuthZoomRequest('/meetings', context, { method: 'POST', body: { ...rest, ...(startTime ? { start_time: startTime } : {}), settings } })) as object };
    } else if (name === 'zoom.meeting.update') {
      const data = validateToolInput(name, input) as z.infer<typeof zoomMeetingUpdateInput>;
      const { meetingId, startTime, waitingRoom, passcode, authentication, muteUponEntry, joinBeforeHost, hostVideo, participantVideo, autoRecording, ...rest } = data;
      const settings = Object.fromEntries(Object.entries({ waiting_room: waitingRoom, passcode, meeting_authentication: authentication, mute_upon_entry: muteUponEntry, join_before_host: joinBeforeHost, host_video: hostVideo, participant_video: participantVideo, auto_recording: autoRecording }).filter(([, value]) => value !== undefined));
      result = { success: true, tool: name, ...(await maxAuthZoomRequest('/meetings/' + encodeURIComponent(meetingId), context, { method: 'PATCH', body: { ...rest, ...(startTime ? { start_time: startTime } : {}), ...(Object.keys(settings).length ? { settings } : {}) } })) as object };
    } else if (name === 'zoom.meeting.cancel') {
      const data = validateToolInput(name, input) as z.infer<typeof zoomMeetingInput>;
      await maxAuthZoomRequest('/meetings/' + encodeURIComponent(data.meetingId), context, { method: 'DELETE' });
      result = { success: true, tool: name, cancelled: true, meetingId: data.meetingId };
    } else if (name === 'zoom.recordings.list') {
      const data = validateToolInput(name, input) as z.infer<typeof zoomRecordingsInput>;
      result = { success: true, tool: name, ...(await maxAuthZoomRequest('/recordings', context, { query: data })) as object };
    } else if (name === 'zoom.transcript.get') {
      const data = validateToolInput(name, input) as z.infer<typeof zoomMeetingInput>;
      result = { success: true, tool: name, ...(await maxAuthZoomRequest('/meetings/' + encodeURIComponent(data.meetingId) + '/transcript', context)) as object };
    } else if (name === 'linear.teams.list') {
      const data = await maxAuthLinearRequest('/teams', context) as Record<string, unknown>;
      result = { success: true, tool: name, ...data };
    } else if (name === 'linear.projects.list') {
      const data = await maxAuthLinearRequest('/projects', context) as Record<string, unknown>;
      result = { success: true, tool: name, ...data };
    } else if (name === 'linear.cycles.list') {
      const data = await maxAuthLinearRequest('/cycles', context) as Record<string, unknown>;
      result = { success: true, tool: name, ...data };
    } else if (name === 'linear.issues.list') {
      const inputData = validateToolInput(name, input) as z.infer<typeof linearIssuesInput>;
      const data = await maxAuthLinearRequest('/issues', context, { query: { first: inputData.first, after: inputData.after } }) as Record<string, unknown>;
      result = { success: true, tool: name, ...data };
    } else if (name === 'linear.issue.create') {
      const inputData = validateToolInput(name, input) as z.infer<typeof linearCreateIssueInput>;
      const data = await maxAuthLinearRequest('/issues', context, { method: 'POST', body: inputData }) as Record<string, unknown>;
      result = { success: true, tool: name, ...data };
    } else if (name === 'linear.issue.update') {
      const inputData = validateToolInput(name, input) as z.infer<typeof linearUpdateIssueInput>;
      const { issueId, ...patch } = inputData;
      const data = await maxAuthLinearRequest('/issues/' + encodeURIComponent(issueId), context, { method: 'PATCH', body: patch }) as Record<string, unknown>;
      result = { success: true, tool: name, ...data };
    } else if (name === 'linear.comment.create') {
      const inputData = validateToolInput(name, input) as z.infer<typeof linearCommentInput>;
      const data = await maxAuthLinearRequest('/issues/' + encodeURIComponent(inputData.issueId) + '/comments', context, { method: 'POST', body: { body: inputData.body } }) as Record<string, unknown>;
      result = { success: true, tool: name, ...data };
    } else if (name === 'slack.workspace.me') {
      const data = await maxAuthSlackRequest('/me', context) as Record<string, unknown>;
      result = { success: true, tool: name, ...data };
    } else if (name === 'slack.channels.list' || name === 'slack.users.list') {
      const data = validateToolInput(name, input) as z.infer<typeof slackChannelInput>;
      const endpoint = name === 'slack.channels.list' ? '/channels' : '/users';
      const response = await maxAuthSlackRequest(endpoint, context, { query: { cursor: data.cursor, limit: data.limit } }) as Record<string, unknown>;
      result = { success: true, tool: name, ...response };
    } else if (name === 'slack.messages.history') {
      const data = validateToolInput(name, input) as z.infer<typeof slackHistoryInput>;
      const response = await maxAuthSlackRequest('/channels/' + encodeURIComponent(data.channelId) + '/history', context, { query: { cursor: data.cursor, limit: data.limit } }) as Record<string, unknown>;
      result = { success: true, tool: name, ...response };
    } else if (name === 'slack.messages.thread') {
      const data = validateToolInput(name, input) as z.infer<typeof slackThreadInput>;
      const response = await maxAuthSlackRequest('/channels/' + encodeURIComponent(data.channelId) + '/threads/' + encodeURIComponent(data.threadTs), context, { query: { cursor: data.cursor, limit: data.limit } }) as Record<string, unknown>;
      result = { success: true, tool: name, ...response };
    } else if (name === 'slack.messages.search') {
      const data = validateToolInput(name, input) as z.infer<typeof slackSearchInput>;
      const response = await maxAuthSlackRequest('/search', context, { method: 'POST', body: data }) as Record<string, unknown>;
      result = { success: true, tool: name, ...response };
    } else if (name === 'slack.messages.send') {
      const data = validateToolInput(name, input) as z.infer<typeof slackSendInput>;
      const response = await maxAuthSlackRequest('/messages', context, { method: 'POST', body: data }) as Record<string, unknown>;
      result = { success: true, tool: name, ...response };
    } else if (name === 'notion.search') {
      const data = validateToolInput(name, input) as z.infer<typeof notionSearchInput>;
      let cursor = data.startCursor;
      const collected: unknown[] = [];
      const seenCursors = new Set<string>();
      let last: Record<string, unknown> = {};
      const maxPages = data.allPages ? 5 : 1;
      for (let page = 0; page < maxPages; page += 1) {
        last = await maxAuthNotionRequest('/search', context, { method: 'POST', body: {
          ...(data.query ? { query: data.query } : {}),
          page_size: data.pageSize ?? 50,
          ...(cursor ? { start_cursor: cursor } : {})
        } }) as Record<string, unknown>;
        if (!Array.isArray(last.results)) throw new ApiError(502, 'NOTION_INVALID_SEARCH', 'Notion returned an unexpected search response.');
        collected.push(...last.results);
        const next = typeof last.next_cursor === 'string' ? last.next_cursor : undefined;
        if (!last.has_more || !next || seenCursors.has(next)) break;
        seenCursors.add(next);
        cursor = next;
      }
      result = { ...last, success: true, tool: name, results: collected, returnedCount: collected.length };
    } else if (name === 'notion.page.get') {
      const data = validateToolInput(name, input) as z.infer<typeof notionPageInput>;
      result = { success: true, tool: name, ...(await maxAuthNotionRequest('/pages/' + encodeURIComponent(data.pageId), context)) as object };
    } else if (name === 'notion.blocks.list') {
      const data = validateToolInput(name, input) as z.infer<typeof notionBlocksInput>;
      result = { success: true, tool: name, ...(await maxAuthNotionRequest('/blocks/' + encodeURIComponent(data.blockId) + '/children', context, { query: {
        page_size: data.pageSize,
        start_cursor: data.startCursor
      } })) as object };
    } else if (name === 'notion.data_source.query') {
      const data = validateToolInput(name, input) as z.infer<typeof notionDataSourceInput>;
      const { dataSourceId, ...query } = data;
      result = { success: true, tool: name, ...(await maxAuthNotionRequest('/data-sources/' + encodeURIComponent(dataSourceId) + '/query', context, { method: 'POST', body: {
        ...(query.pageSize ? { page_size: query.pageSize } : {}),
        ...(query.startCursor ? { start_cursor: query.startCursor } : {}),
        ...(query.filter ? { filter: query.filter } : {}),
        ...(query.sorts ? { sorts: query.sorts } : {})
      } })) as object };
    } else if (name === 'notion.blocks.append') {
      const data = validateToolInput(name, input) as z.infer<typeof notionBlockAppendInput>;
      result = { success: true, tool: name, ...(await maxAuthNotionRequest('/blocks/' + encodeURIComponent(data.blockId) + '/children', context, { method: 'POST', body: { children: data.children } })) as object };
    } else if (name === 'notion.block.update') {
      const data = validateToolInput(name, input) as z.infer<typeof notionBlockUpdateInput>;
      result = { success: true, tool: name, ...(await maxAuthNotionRequest('/blocks/' + encodeURIComponent(data.blockId), context, { method: 'PATCH', body: data.patch })) as object };
    } else if (name === 'notion.page.create') {
      const data = validateToolInput(name, input) as z.infer<typeof notionPageCreateInput>;
      result = { success: true, tool: name, ...(await maxAuthNotionRequest('/pages', context, { method: 'POST', body: data })) as object };
    } else if (name === 'notion.page.update') {
      const data = validateToolInput(name, input) as z.infer<typeof notionPageUpdateInput>;
      const { pageId, ...patch } = data;
      result = { success: true, tool: name, ...(await maxAuthNotionRequest('/pages/' + encodeURIComponent(pageId), context, { method: 'PATCH', body: patch })) as object };
    } else if (name === 'google.drive.list') {
      const data = validateToolInput(name, input) as z.infer<typeof googleDriveListInput>;
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/drive/files', { query: data })) as object };
    } else if (name === 'google.drive.get') {
      const data = validateToolInput(name, input) as z.infer<typeof googleIdInput>;
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/drive/files/' + encodeURIComponent(data.id))) as object };
    } else if (name === 'google.drive.create') {
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/drive/files', { method: 'POST', body: input })) as object };
    } else if (name === 'google.drive.update') {
      const data = input as { id: string; patch: unknown };
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/drive/files/' + encodeURIComponent(data.id), { method: 'PATCH', body: data.patch })) as object };
    } else if (name === 'google.drive.delete') {
      const data = validateToolInput(name, input) as z.infer<typeof googleIdInput>;
      result = { success: true, tool: name, result: await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/drive/files/' + encodeURIComponent(data.id), { method: 'DELETE' }) };
    } else if (name === 'google.docs.create') {
      const data = validateToolInput(name, input) as z.infer<typeof googleDocCreateInput>;
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/docs', { method: 'POST', body: data })) as object };
    } else if (name === 'google.docs.get') {
      const data = validateToolInput(name, input) as z.infer<typeof googleIdInput>;
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/docs/' + encodeURIComponent(data.id))) as object };
    } else if (name === 'google.docs.update') {
      const data = input as { id: string; requests: unknown[] };
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/docs/' + encodeURIComponent(data.id) + '/batchUpdate', { method: 'POST', body: { requests: data.requests } })) as object };
    } else if (name === 'google.sheets.get') {
      const data = validateToolInput(name, input) as z.infer<typeof googleSheetInput>;
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/sheets/' + encodeURIComponent(data.spreadsheetId), { query: { range: data.range } })) as object };
    } else if (name === 'google.sheets.update') {
      const data = googleSheetWriteInput.parse(input) as z.infer<typeof googleSheetWriteInput>;
      result = { success: true, tool: name, result: await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/sheets/' + encodeURIComponent(String(data.spreadsheetId)) + '/values', { method: 'PUT', body: data }) };
    } else if (name === 'google.slides.get') {
      const data = validateToolInput(name, input) as z.infer<typeof googleIdInput>;
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/slides/' + encodeURIComponent(data.id))) as object };
    } else if (name === 'google.slides.update') {
      const data = input as { id: string; requests: unknown[] };
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/slides/' + encodeURIComponent(data.id) + '/batchUpdate', { method: 'POST', body: { requests: data.requests } })) as object };
    } else if (name === 'google.gmail.list') {
      const data = validateToolInput(name, input) as z.infer<typeof googleGmailListInput>;
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/gmail/messages', { query: data })) as object };
    } else if (name === 'google.gmail.get') {
      const data = validateToolInput(name, input) as z.infer<typeof googleIdInput>;
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/gmail/messages/' + encodeURIComponent(data.id))) as object };
    } else if (name === 'google.gmail.drafts.list') {
      const data = validateToolInput(name, input) as z.infer<typeof googleGmailDraftListInput>;
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/gmail/drafts', { query: data })) as object };
    } else if (name === 'google.gmail.draft.get') {
      const data = validateToolInput(name, input) as z.infer<typeof googleGmailDraftInput>;
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/gmail/drafts/' + encodeURIComponent(data.id))) as object };
    } else if (name === 'google.gmail.draft.create') {
      const data = validateToolInput(name, input) as z.infer<typeof googleGmailDraftCreateInput>;
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/gmail/drafts', { method: 'POST', body: data })) as object };
    } else if (name === 'google.gmail.draft.update') {
      const data = validateToolInput(name, input) as z.infer<typeof googleGmailDraftUpdateInput>;
      const { id, ...body } = data;
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/gmail/drafts/' + encodeURIComponent(id), { method: 'PUT', body })) as object };
    } else if (name === 'google.gmail.draft.send') {
      const data = validateToolInput(name, input) as z.infer<typeof googleGmailDraftInput>;
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/gmail/drafts/' + encodeURIComponent(data.id) + '/send', { method: 'POST' })) as object };
    } else if (name === 'google.gmail.draft.delete') {
      const data = validateToolInput(name, input) as z.infer<typeof googleGmailDraftInput>;
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/gmail/drafts/' + encodeURIComponent(data.id), { method: 'DELETE' })) as object };
    } else if (name === 'google.gmail.send') {
      const data = validateToolInput(name, input) as z.infer<typeof googleGmailSendInput>;
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/gmail/messages/send', { method: 'POST', body: data })) as object };
    } else if (name === 'google.gmail.modify') {
      const data = validateToolInput(name, input) as z.infer<typeof googleGmailModifyInput>;
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/gmail/messages/' + encodeURIComponent(data.messageId) + '/modify', { method: 'POST', body: data })) as object };
    } else if (name === 'google.tasks.lists') {
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/tasks/lists')) as object };
    } else if (name === 'google.tasks.list') {
      const data = validateToolInput(name, input) as z.infer<typeof googleTasksInput>;
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/tasks', { query: data })) as object };
    } else if (name === 'google.tasks.create') {
      const data = input as Record<string, unknown>;
      const { taskListId, ...task } = data;
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/tasks', { method: 'POST', query: { taskListId: String(taskListId ?? '@default') }, body: task })) as object };
    } else if (name === 'google.tasks.update') {
      const data = input as { taskId: string; taskListId?: string; patch: unknown };
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/tasks/' + encodeURIComponent(data.taskId), { method: 'PATCH', query: { taskListId: data.taskListId ?? '@default' }, body: data.patch })) as object };
    } else if (name === 'google.tasks.delete') {
      const data = input as { taskId: string; taskListId?: string };
      result = { success: true, tool: name, result: await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/tasks/' + encodeURIComponent(data.taskId), { method: 'DELETE', query: { taskListId: data.taskListId ?? '@default' } }) };
    } else if (name === 'google.contacts.list') {
      const data = validateToolInput(name, input) as z.infer<typeof googleContactsInput>;
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/contacts', { query: data })) as object };
    } else if (name === 'google.contacts.search') {
      const data = validateToolInput(name, input) as z.infer<typeof googleContactsSearchInput>;
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/contacts/search', { query: data })) as object };
    } else if (name === 'google.contacts.get') {
      const data = validateToolInput(name, input) as z.infer<typeof googleContactResourceInput>;
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/contacts/contact', { query: data })) as object };
    } else if (name === 'google.contacts.create') {
      const data = validateToolInput(name, input) as z.infer<typeof googleContactCreateInput>;
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/contacts', { method: 'POST', body: data.contact })) as object };
    } else if (name === 'google.contacts.update') {
      const data = validateToolInput(name, input) as z.infer<typeof googleContactUpdateInput>;
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/contacts/contact', { method: 'PATCH', query: { resourceName: data.resourceName, updatePersonFields: data.updatePersonFields }, body: { contact: data.contact } })) as object };
    } else if (name === 'google.contacts.delete') {
      const data = validateToolInput(name, input) as z.infer<typeof googleContactResourceInput>;
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/contacts/contact', { method: 'DELETE', query: data })) as object };
    } else if (name === 'google.youtube.channels') {
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/youtube/channels')) as object };
    } else if (name === 'google.youtube.subscriptions') {
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/youtube/subscriptions', { query: input as Record<string, string> })) as object };
    } else if (name === 'google.youtube.videos') {
      const data = validateToolInput(name, input) as z.infer<typeof googleYouTubeVideosInput>;
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/youtube/videos', { query: data })) as object };
    } else if (name === 'google.youtube.search') {
      const data = validateToolInput(name, input) as z.infer<typeof googleYouTubeSearchInput>;
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/youtube/search', { query: data })) as object };
    } else if (name === 'youtube_music.search') {
      const data = validateToolInput(name, input) as z.infer<typeof youtubeMusicSearchInput>;
      // YouTube Music catalog lookup uses the authenticated Google YouTube API.
      // This returns candidate video metadata/URLs; playback must be handed to a client player.
      result = { success: true, tool: name, ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/youtube/search', { query: { q: data.q, type: 'video', maxResults: data.maxResults, pageToken: data.pageToken } })) as object };
    } else if (name === 'youtube_music.playlists') {
      const data = validateToolInput(name, input) as z.infer<typeof youtubeMusicPageInput>;
      // The current MAX Auth internal API does not expose the user's playlist collection.
      // Until that endpoint is implemented, return a truthful search-based fallback instead of pretending this lists personal playlists.
      result = { success: true, tool: name, source: 'youtube_search', note: 'Personal YouTube Music playlists are not yet available through the connected-account API. Showing public playlist search results instead.', ...(await maxAuthGoogleRequest(resolveMaxAuthGoogleUserId(context), '/youtube/search', { query: { q: 'music playlists', type: 'playlist', maxResults: data.maxResults, pageToken: data.pageToken } })) as object };
    } else if (name === 'spotify.search') {
      const data = validateToolInput(name, input) as z.infer<typeof spotifySearchInput>;
      result = { success: true, tool: name, ...(await maxAuthSpotifyRequest(context.userId, '/search', { query: data })) as object };
    } else if (name === 'spotify.me') {
      result = { success: true, tool: name, ...(await maxAuthSpotifyRequest(context.userId, '/me')) as object };
    } else if (name === 'spotify.top.artists') {
      const data = validateToolInput(name, input) as z.infer<typeof spotifyTopInput>;
      result = { success: true, tool: name, ...(await maxAuthSpotifyRequest(context.userId, '/top/artists', { query: data })) as object };
    } else if (name === 'spotify.top.tracks') {
      const data = validateToolInput(name, input) as z.infer<typeof spotifyTopInput>;
      result = { success: true, tool: name, ...(await maxAuthSpotifyRequest(context.userId, '/top/tracks', { query: data })) as object };
    } else if (name === 'spotify.recently-played') {
      const data = validateToolInput(name, input) as z.infer<typeof spotifyRecentlyPlayedInput>;
      result = { success: true, tool: name, ...(await maxAuthSpotifyRequest(context.userId, '/recently-played', { query: data })) as object };
    } else if (name === 'spotify.saved-tracks') {
      const data = validateToolInput(name, input) as z.infer<typeof spotifyPageInput>;
      result = { success: true, tool: name, ...(await maxAuthSpotifySavedTracks(context.userId, data)) as object };
    } else if (name === 'spotify.playlists') {
      const data = validateToolInput(name, input) as z.infer<typeof spotifyPageInput>;
      result = { success: true, tool: name, ...(await maxAuthSpotifyPlaylists(context.userId, data)) as object };
    } else if (name === 'spotify.player') {
      result = { success: true, tool: name, ...(await maxAuthSpotifyRequest(context.userId, '/player')) as object };
    } else if (name === 'spotify.play') {
      const data = validateToolInput(name, input) as z.infer<typeof spotifyPlayInput>;
      result = { success: true, tool: name, ...(await maxAuthSpotifyRequest(context.userId, '/player/play', { method: 'PUT', body: data })) as object };
    } else if (name === 'spotify.pause') {
      result = { success: true, tool: name, ...(await maxAuthSpotifyRequest(context.userId, '/player/pause', { method: 'PUT' })) as object };
    } else if (name === 'spotify.next') {
      result = { success: true, tool: name, ...(await maxAuthSpotifyRequest(context.userId, '/player/next', { method: 'POST' })) as object };
    } else if (name === 'spotify.previous') {
      result = { success: true, tool: name, ...(await maxAuthSpotifyRequest(context.userId, '/player/previous', { method: 'POST' })) as object };
    } else if (name === 'calendar.list') {
      result = { success: true, tool: name, calendars: await maxAuthCalendarRequest('', context) };
    } else if (name === 'calendar.events') {
      const data = validateToolInput(name, input) as z.infer<typeof calendarInput>;
      const params = new URLSearchParams();
      const resolvedRange = resolveCalendarRange(data.range, context.timezone);
      const eventQuery = resolvedRange ? { ...data, ...resolvedRange } : data;
      for (const [key, value] of Object.entries(eventQuery)) if (value !== undefined && key !== 'calendarId' && key !== 'range') params.set(key, String(value));
      result = { success: true, tool: name, events: await maxAuthCalendarRequest('/events?' + params.toString() + (data.calendarId ? '&calendarId=' + encodeURIComponent(data.calendarId) : ''), context) };
    } else if (name === 'calendar.create') {
      const data = validateToolInput(name, input) as z.infer<typeof calendarCreateInput>;
      result = { success: true, tool: name, event: await maxAuthCalendarRequest('/events' + (data.calendarId ? '?calendarId=' + encodeURIComponent(data.calendarId) : ''), context, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(normalizeCalendarEvent(data.event as Record<string, any>, context.timezone)) }) };
    } else if (name === 'calendar.update') {
      const data = validateToolInput(name, input) as z.infer<typeof calendarUpdateInput>;
      result = { success: true, tool: name, event: await maxAuthCalendarRequest('/events/' + encodeURIComponent(data.eventId) + (data.calendarId ? '?calendarId=' + encodeURIComponent(data.calendarId) : ''), context, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(normalizeCalendarEvent(data.event as Record<string, any>, context.timezone)) }) };
    } else if (name === 'calendar.delete') {
      const data = validateToolInput(name, input) as z.infer<typeof calendarDeleteInput>;
      result = { success: true, tool: name, result: await maxAuthCalendarRequest('/events/' + encodeURIComponent(data.eventId) + (data.calendarId ? '?calendarId=' + encodeURIComponent(data.calendarId) : ''), context, { method: 'DELETE' }) };
    } else if (name === 'memory.save') {
      if (!context.scopes?.includes('memory:write')) throw new ApiError(403, 'INSUFFICIENT_SCOPE', 'The MAX Auth token does not include memory:write permission');
      const data = memoryInput.parse(input);
      const memory = await prisma.memory.upsert({
        where: { userId_type_key: { userId: context.userId, type: data.type, key: data.key } },
        create: { userId: context.userId, ...data, source: 'max-ai' },
        update: { value: data.value, confidence: data.confidence, source: 'max-ai' }
      });
      result = { success: true, tool: name, memoryId: memory.id };
    } else if (name === 'memory.delete') {
      if (!context.scopes?.includes('memory:write')) throw new ApiError(403, 'INSUFFICIENT_SCOPE', 'The MAX Auth token does not include memory:write permission');
      const data = z.object({ memoryId: z.string().min(1).max(200) }).parse(input);
      const deleted = await prisma.memory.deleteMany({ where: { id: data.memoryId, userId: context.userId } });
      if (deleted.count !== 1) throw new ApiError(404, 'MEMORY_NOT_FOUND', 'The requested memory was not found');
      result = { success: true, tool: name, memoryId: data.memoryId };
    } else if (name === 'home.homes.list') {
      result = { success: true, tool: name, ...(await listHomes(context.authAccessToken)) };
    } else if (name === 'home.resources.list') {
      const data = homeResourceInput.parse(input);
      result = { success: true, tool: name, ...(await listHomeResource(context.authAccessToken, data.resource, data)) };
    } else if (name === 'home.devices.list') {
      const data = validateToolInput(name, input) as { homeId?: string; homeName?: string };
      result = { success: true, tool: name, ...(await listHomeDevices(context.authAccessToken, data)) };
    } else if (name === 'home.family.members') {
      const data = validateToolInput(name, input) as { homeId?: string; homeName?: string };
      result = { success: true, tool: name, ...(await listFamilyMembers(context.authAccessToken, data)) };
    } else if (name === 'home.family.message') {
      const data = validateToolInput(name, input) as { recipientUserId: string; message: string; title?: string; homeId?: string; homeName?: string };
      result = { success: true, tool: name, result: await sendFamilyMessage(context.authAccessToken, data) };
    } else if (name === 'home.execute') {
      if (!context.authSubject) throw new ApiError(401, 'AUTH_SUBJECT_REQUIRED', 'MAX Home requires an authenticated MAX identity');
      const data = homeInput.parse(input);
      result = { success: true, tool: name, result: await executeHomeAction(context.authAccessToken, data) };
    } else if (name === 'hosting.links.list') {
      if (!context.authSubject) throw new ApiError(401, 'MAX_AUTH_REQUIRED', 'Sign in with MAX Auth to use linked hosting accounts.');
      const response = await maxAuthService.partnerLinks<{ links: PartnerLink[] }>(context.authSubject);
      result = { success: true, tool: name, links: (response.links ?? []).map((link) => ({
        linkId: link.id,
        provider: link.partner.name,
        businessName: link.partner.businessName,
        partnerCustomerId: link.partnerCustomerId,
        externalAccountId: link.externalAccountId ?? null,
        availableScopes: link.consentedScopes.filter((scope) => link.partner.approvedScopes.includes(scope))
      })) };
    } else if (name === 'hosting.servers.list') {
      const data = validateToolInput(name, input) as z.infer<typeof hostingLinkInput>;
      const link = await getPartnerLink(context, data.linkId);
      const payload = await callPartnerConnector(context, link, 'servers.list', undefined, 'GET', '/servers') as Record<string, unknown>;
      result = { success: true, tool: name, provider: link.partner.name, linkId: link.id, ...(payload ?? {}) };
    } else if (name === 'hosting.server.inspect') {
      const data = validateToolInput(name, input) as z.infer<typeof hostingServerInput>;
      const link = await getPartnerLink(context, data.linkId);
      const payload = await callPartnerConnector(context, link, 'servers.get', data.resourceId, 'GET', '/servers/' + encodeURIComponent(data.resourceId)) as Record<string, unknown>;
      result = { success: true, tool: name, provider: link.partner.name, resourceId: data.resourceId, ...(payload ?? {}) };
    } else if (name === 'hosting.console.read') {
      const data = validateToolInput(name, input) as z.infer<typeof hostingConsoleInput>;
      const link = await getPartnerLink(context, data.linkId);
      const payload = await callPartnerConnector(context, link, 'console.read', data.resourceId, 'GET', '/servers/' + encodeURIComponent(data.resourceId) + '/console', undefined, { limit: data.limit }) as Record<string, unknown>;
      result = { success: true, tool: name, provider: link.partner.name, resourceId: data.resourceId, ...(payload ?? {}) };
    } else if (name === 'hosting.files.list') {
      const data = validateToolInput(name, input) as z.infer<typeof hostingFilesInput>;
      const link = await getPartnerLink(context, data.linkId);
      const safePath = assertSafePartnerFilePath(data.path);
      const payload = await callPartnerConnector(context, link, 'files.list', data.resourceId, 'GET', '/servers/' + encodeURIComponent(data.resourceId) + '/files', undefined, { path: safePath }) as Record<string, unknown>;
      result = { success: true, tool: name, provider: link.partner.name, resourceId: data.resourceId, ...(payload ?? {}) };
    } else if (name === 'hosting.files.read') {
      const data = validateToolInput(name, input) as z.infer<typeof hostingFilesInput>;
      const link = await getPartnerLink(context, data.linkId);
      const safePath = assertSafePartnerFilePath(data.path);
      const payload = await callPartnerConnector(context, link, 'files.read', data.resourceId, 'GET', '/servers/' + encodeURIComponent(data.resourceId) + '/files/read', undefined, { path: safePath }) as Record<string, unknown>;
      result = { success: true, tool: name, provider: link.partner.name, resourceId: data.resourceId, ...(payload ?? {}) };
    } else if (name === 'hosting.plugins.install') {
      const data = validateToolInput(name, input) as z.infer<typeof hostingPluginInput>;
      const link = await getPartnerLink(context, data.linkId);
      const payload = await callPartnerConnector(context, link, 'plugins.install', data.resourceId, 'POST', '/servers/' + encodeURIComponent(data.resourceId) + '/plugins/install', { pluginName: data.pluginName, ...(data.version ? { version: data.version } : {}) }) as Record<string, unknown>;
      result = { success: true, tool: name, provider: link.partner.name, resourceId: data.resourceId, ...(payload ?? {}) };
    } else if (name === 'hosting.config.write') {
      const data = validateToolInput(name, input) as z.infer<typeof hostingConfigInput>;
      const link = await getPartnerLink(context, data.linkId);
      const safePath = assertSafePartnerFilePath(data.filePath);
      const payload = await callPartnerConnector(context, link, 'config.write', data.resourceId, 'PUT', '/servers/' + encodeURIComponent(data.resourceId) + '/config', { filePath: safePath, content: data.content, backup: data.backup }) as Record<string, unknown>;
      result = { success: true, tool: name, provider: link.partner.name, resourceId: data.resourceId, ...(payload ?? {}) };
    } else if (name === 'hosting.server.control') {
      const data = validateToolInput(name, input) as z.infer<typeof hostingControlInput>;
      const link = await getPartnerLink(context, data.linkId);
      const payload = await callPartnerConnector(context, link, 'server.' + data.action, data.resourceId, 'POST', '/servers/' + encodeURIComponent(data.resourceId) + '/actions', { action: data.action }) as Record<string, unknown>;
      result = { success: true, tool: name, provider: link.partner.name, resourceId: data.resourceId, action: data.action, ...(payload ?? {}) };
    } else {
      throw new ApiError(501, 'TOOL_NOT_IMPLEMENTED', `MAX tool ${name} is registered but not implemented`);
    }

    await recordAuditEvent({
      userId: context.userId,
      eventType: 'tool_execution',
      action: 'completed',
      status: 'COMPLETED',
      metadata: { toolName: name, confirmed: Boolean(context.confirmed), durationMs: Date.now() - startedAt }
    });

    return result;
  } catch (error) {
    await recordAuditEvent({
      userId: context.userId,
      eventType: 'tool_execution',
      action: 'failed',
      status: 'FAILED',
      metadata: {
        toolName: name,
        confirmed: Boolean(context.confirmed),
        durationMs: Date.now() - startedAt,
        errorType: error instanceof Error ? error.name : 'unknown'
      }
    });
    throw error;
  }
}
