import { describe, expect, it, vi } from 'vitest';
import { signJwt } from '../src/auth';
import type { Env } from '../src/types';
import { mahjongRoute } from '../src/mahjong/routes';

const secret = 'test-only-mahjong';
const token = (sub: string, ttl = 600, key = secret) =>
  signJwt({ sub, name: 'Old name', exp: Math.floor(Date.now() / 1000) + ttl }, key);
const ws = (credential = '', extra = '') => new Request(
  'https://local/api/mahjong/ws?room=abcd&playerId=tg_7&name=Eve&seat=0&token=' + credential + extra,
  { headers: { Upgrade: 'websocket' } },
);
async function route(request: Request) {
  const forwarded: Request[] = [];
  const getByName = vi.fn(() => ({
    fetch: async (r: Request) => { forwarded.push(r); return new Response('ok'); },
  }));
  const env = {
    MAHJONG_ROOM: { getByName }, JWT_SECRET: secret,
    DB: { prepare: () => ({ bind: () => ({ first: async () => ({ display_name: 'Verified profile' }) }) }) },
  } as unknown as Env;
  const result = await mahjongRoute(request, env, () => 'ABCD');
  return { forwarded: forwarded[0], getByName, result };
}

describe('Mahjong routing and identity', () => {
  it('strips forged player IDs, seats, names and unverified credentials', async () => {
    for (const credential of ['', 'malformed', await token('7', -1), await token('7', 600, 'wrong'),
      await token('7x'), await token('007'), await token('99999999999999999999')]) {
      const { forwarded, getByName } = await route(ws(credential));
      expect(getByName).toHaveBeenCalledWith('ABCD');
      expect(forwarded.url).toMatch(/^https:\/\/internal\/ws\?playerId=guest_[a-f0-9-]{36}$/);
    }
  });
  it('uses the verified subject and current display name, even with duplicate query keys', async () => {
    const { forwarded } = await route(ws(await token('3'), '&playerId=tg_7&name=Eve'));
    expect(Object.fromEntries(new URL(forwarded.url).searchParams)).toEqual({ playerId: 'tg_3', name: 'Verified profile' });
  });
  it('isolates solo keys, ignores requested group links and never forwards extra options', async () => {
    const create = async (practice: boolean) => route(new Request('https://local/api/mahjong/create', {
      method: 'POST', headers: { Authorization: 'Bearer ' + await token('3') },
      body: JSON.stringify({ practice, creator: { id: 'tg_77' }, groupId: '-15', groupName: 'Forged', bot: true, wall: [1] }),
    }));
    const { forwarded } = await create(false);
    expect(await forwarded.json()).toEqual({ roomCode: 'ABCD', creator: { id: 'tg_3', name: 'Verified profile' },
      practice: false, rules: { profile: 'sg', minTai: 1, cap: 5 } });
    const solo = await create(true);
    const { key } = await solo.result.json();
    expect(key).toMatch(/^[a-f0-9-]{36}$/);
    const id = 'solo_' + key;
    expect(await solo.forwarded.json()).toMatchObject({ creator: { id }, practice: true });
    const login = await route(ws('', '&key=' + key));
    expect(new URL(login.forwarded.url).searchParams.get('playerId')).toBe(id);
  });
  it('accepts only supported profiles and validates their limits before creating a room', async () => {
    const create = (input: object) => route(new Request('https://local/api/mahjong/create', {
      method: 'POST', body: JSON.stringify({ practice: true, ...input }),
    }));
    const { forwarded } = await create({ profile: 'hk' });
    expect(await forwarded.json()).toMatchObject({ rules: { profile: 'hk', minTai: 3, cap: 13 } });
    for (const input of [{ profile: 'riichi' }, { profile: null }, { profile: 'hk', cap: 5 },
      { profile: 'sg', minTai: 3 }, { profile: 'hk', minTai: 1 }, { practice: 'yes' }]) {
      const { result, getByName } = await create(input);
      expect(result.status).toBe(400);
      expect(getByName).not.toHaveBeenCalled();
    }
    expect((await route(new Request('https://local/api/mahjong/leaderboard?profile=bad'))).result.status).toBe(400);
  });

  it('never forwards debug paths, bad room codes or plain HTTP as a socket', async () => {
    for (const [path, status] of [['debug/patch', 404], ['ws?room=123', 400], ['ws?room=ABCD', 426]] as const) {
      const { result, getByName } = await route(new Request('https://local/api/mahjong/' + path));
      expect(result.status).toBe(status);
      expect(getByName).not.toHaveBeenCalled();
    }
  });
});
