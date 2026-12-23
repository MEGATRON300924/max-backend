import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ queryRaw: vi.fn(), executeRaw: vi.fn(), findMemberships: vi.fn() }));

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    $queryRaw: mocks.queryRaw,
    $executeRaw: mocks.executeRaw,
    schoolMembership: { findMany: mocks.findMemberships }
  }
}));
vi.mock('../middleware/auth.js', () => ({ requireAuth: (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock('../services/user.service.js', () => ({ resolveEcosystemUser: vi.fn() }));
vi.mock('../config/env.js', () => ({ env: { MAX_AUTH_SERVICE_TOKEN: '', MAX_AUTH_INTERNAL_URL: 'https://auth.example.test/internal' } }));

import { publicProfilesRouter } from './public-profiles.js';

type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: (...args: unknown[]) => unknown }> } };

async function getPublicProfile(username: string) {
  const layer = (publicProfilesRouter.stack as unknown as Layer[]).find(item => item.route?.path === '/:username' && item.route.methods.get);
  const handler = layer!.route!.stack[0]!.handle;
  const res: { statusCode: number; body: unknown; headers: Record<string, string> } = { statusCode: 200, body: undefined, headers: {} };
  const response = {
    setHeader: (key: string, value: string) => { res.headers[key] = value; },
    status(code: number) { res.statusCode = code; return response; },
    json(body: unknown) { res.body = body; return response; }
  };
  const next = vi.fn();
  await handler({ params: { username } }, response, next);
  expect(next).not.toHaveBeenCalled();
  return res;
}

const row = (visibility: Record<string, boolean>) => ({
  id: 'p1', userId: 'u1', bio: 'Builder', socialLinks: { github: 'https://github.com/x' }, visibility, isPublic: true,
  createdAt: new Date(), updatedAt: new Date(), username: 'zion', displayName: 'Zion', avatarUrl: null,
  authSubject: 'sub-1', memberSince: new Date('2025-01-15T00:00:00Z')
});

describe('GET /public-profiles/:username', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns memberSince and never exposes internal identifiers', async () => {
    mocks.queryRaw.mockResolvedValue([row({})]);
    const res = await getPublicProfile('zion');
    const data = (res.body as { data: Record<string, unknown> }).data;
    expect(new Date(data.memberSince as Date).toISOString()).toBe('2025-01-15T00:00:00.000Z');
    expect(data).not.toHaveProperty('authSubject');
    expect(data).not.toHaveProperty('userId');
    expect(data).not.toHaveProperty('email');
  });

  it('hides memberSince when the owner turned the setting off', async () => {
    mocks.queryRaw.mockResolvedValue([row({ membershipDuration: false })]);
    const res = await getPublicProfile('zion');
    expect((res.body as { data: { memberSince: unknown } }).data.memberSince).toBeNull();
  });

  it('keeps affiliations hidden unless enabled', async () => {
    mocks.queryRaw.mockResolvedValue([row({ organisations: false, schools: false })]);
    const res = await getPublicProfile('zion');
    const data = (res.body as { data: { organisations: unknown[]; schools: unknown[] } }).data;
    expect(data.organisations).toEqual([]);
    expect(data.schools).toEqual([]);
    expect(mocks.findMemberships).not.toHaveBeenCalled();
  });

  it('returns 404 for a private or unknown profile', async () => {
    mocks.queryRaw.mockResolvedValue([]);
    const res = await getPublicProfile('nobody');
    expect(res.statusCode).toBe(404);
  });
});
