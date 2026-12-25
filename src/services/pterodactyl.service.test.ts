import { afterEach, describe, expect, it, vi } from 'vitest';
import { PterodactylClient } from './pterodactyl.service.js';

const response = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), {
  status,
  headers: { 'content-type': 'application/json' }
});

describe('PterodactylClient', () => {
  afterEach(() => vi.restoreAllMocks());

  it('lists only server attributes and sends the customer Client API key as a bearer credential', async () => {
    const fetcher = vi.fn().mockResolvedValue(response({
      object: 'list',
      data: [{ object: 'server', attributes: { identifier: 'a1b2c3d4', name: 'Survival' } }]
    }));
    const client = new PterodactylClient({
      panelUrl: 'https://panel.vyranium.cc.cd',
      apiKey: 'customer-client-key',
      fetcher
    });

    await expect(client.listServers()).resolves.toEqual([{ identifier: 'a1b2c3d4', name: 'Survival' }]);
    expect(fetcher).toHaveBeenCalledWith(
      'https://panel.vyranium.cc.cd/api/client',
      expect.objectContaining({ redirect: 'error', cache: 'no-store' })
    );
    const headers = new Headers(fetcher.mock.calls[0]?.[1]?.headers);
    expect(headers.get('authorization')).toBe('Bearer customer-client-key');
    expect(headers.get('accept')).toBe('application/json');
  });

  it('reads resource usage for a server identifier', async () => {
    const fetcher = vi.fn().mockResolvedValue(response({
      attributes: { current_state: 'running', resources: { memory_bytes: 1024, cpu_absolute: 4.2 } }
    }));
    const client = new PterodactylClient({ panelUrl: 'https://panel.vyranium.cc.cd', apiKey: 'key', fetcher });
    await expect(client.getResources('server123')).resolves.toMatchObject({
      current_state: 'running',
      resources: { memory_bytes: 1024 }
    });
    expect(fetcher.mock.calls[0]?.[0]).toContain('/servers/server123/resources');
  });

  it('sends power signals using the Pterodactyl Client API contract', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    const client = new PterodactylClient({ panelUrl: 'https://panel.vyranium.cc.cd', apiKey: 'key', fetcher });
    await expect(client.power('server123', 'restart')).resolves.toBeUndefined();
    expect(fetcher.mock.calls[0]?.[1]?.method).toBe('POST');
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual({ signal: 'restart' });
  });

  it('reads text files with the expected Client API route and blocks secret paths', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response('motd=hello', { status: 200 }));
    const client = new PterodactylClient({ panelUrl: 'https://panel.vyranium.cc.cd', apiKey: 'key', fetcher });
    await expect(client.readFile('server123', '/server.properties')).resolves.toBe('motd=hello');
    expect(fetcher.mock.calls[0]?.[0]).toContain('/files/contents?file=%2Fserver.properties');
    await expect(client.readFile('server123', '/plugins/.env')).rejects.toMatchObject({ code: 'PTERODACTYL_FILE_PATH_REJECTED' });
  });

  it('rejects panel URLs outside the verified Vyranium panel origin', () => {
    expect(() => new PterodactylClient({
      panelUrl: 'https://attacker.example',
      apiKey: 'key'
    })).toThrowError(/Only the verified Vyranium Cloud panel origin is currently supported/);
  });

  it('rejects invalid server identifiers before making a request', async () => {
    const fetcher = vi.fn();
    const client = new PterodactylClient({ panelUrl: 'https://panel.vyranium.cc.cd', apiKey: 'key', fetcher });
    await expect(client.getServer('../other')).rejects.toMatchObject({ code: 'PTERODACTYL_SERVER_ID_INVALID' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('maps panel authorization failures to safe errors without exposing upstream response bodies', async () => {
    const fetcher = vi.fn().mockResolvedValue(response({ errors: [{ detail: 'secret diagnostic' }] }, 401));
    const client = new PterodactylClient({ panelUrl: 'https://panel.vyranium.cc.cd', apiKey: 'key', fetcher });
    await expect(client.listServers()).rejects.toMatchObject({
      status: 401,
      code: 'PTERODACTYL_UNAUTHORIZED',
      message: 'The Pterodactyl panel could not complete the requested operation.'
    });
  });
});
