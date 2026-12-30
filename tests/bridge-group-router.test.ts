// Who may link a Bridge room to a Telegram group and make the bot post there, exercised
// through the real Worker fetch handler. Room classes need workerd, so their modules are
// replaced with inert exports; rooms, D1 and the Bot API are local spies.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signJwt } from '../src/auth';
import type { Env } from '../src/types';

vi.mock('../src/game-room', () => ({ GameRoom: class {} }));
vi.mock('../src/regicide/room', () => ({ RegicideRoom: class {} }));
vi.mock('../src/taidi/room', () => ({ TaiDiRoom: class {} }));
vi.mock('../src/connect4/room', () => ({ Connect4Room: class {} }));
vi.mock('../src/omok/room', () => ({ OmokRoom: class {} }));
vi.mock('../src/wordagents/room', () => ({ WordAgentsRoom: class {} }));
vi.mock('../src/flip7/room', () => ({ Flip7Room: class {} }));
vi.mock('../src/mahjong/room', () => ({ MahjongRoom: class {} }));
vi.mock('../src/sixnimmt/room', () => ({ SixNimmtRoom: class {} }));
vi.mock('../src/slowleak/room', () => ({ SlowLeakRoom: class {} }));

import worker from '../src/index';

const JWT_SECRET = 'bridge-group-test-only';
const GROUP = '-100555';
const WEBHOOK_SECRET = 'webhook-test-only';
const token = () => signJwt({ sub: '42', name: 'Signed Name', exp: Math.floor(Date.now() / 1000) + 3600 }, JWT_SECRET);

let memberStatus: string;
let botCalls: { method: string; body: { chat_id: string; user_id?: number; text?: string } }[];
let roomCalls: { room: string; path: string; body: Record<string, unknown> }[];
let roomReply: (path: string) => Response;
let pending: Promise<unknown>[];

beforeEach(() => {
  memberStatus = 'member'; botCalls = []; roomCalls = []; pending = [];
  roomReply = () => Response.json({ ok: true });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const method = String(url).split('/').pop()!;
    botCalls.push({ method, body: JSON.parse(String(init.body)) });
    return Response.json({ ok: true, result: method === 'getChatMember' ? { status: memberStatus } : true });
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });

async function post(path: string, body: unknown, { signedIn = false, profile = null as string | null } = {}) {
  const env = {
    JWT_SECRET, TELEGRAM_BOT_TOKEN: 'test-token', TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
    DB: { prepare: () => ({ bind: () => ({ run: async () => ({}), first: async () => (profile === null ? null : { telegram_id: 42, display_name: profile }) }) }) },
    GAME_ROOM: { getByName: (room: string) => ({
      fetch: async (request: Request) => {
        const path = new URL(request.url).pathname;
        roomCalls.push({ room, path, body: await request.json() as Record<string, unknown> });
        return roomReply(path);
      },
    }) },
    MAHJONG_ROOM: { getByName: () => ({ fetch: async () => new Response('Occupied', { status: 409 }) }) },
  } as unknown as Env;
  const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p); }, passThroughOnException() {} } as unknown as ExecutionContext;
  // Telegram sends its own header with each update; the other routes ignore it.
  const headers = { 'X-Telegram-Bot-Api-Secret-Token': WEBHOOK_SECRET, ...(signedIn ? { Authorization: `Bearer ${await token()}` } : {}) };
  const response = await (worker as unknown as { fetch(r: Request, e: Env, c: ExecutionContext): Promise<Response> })
    .fetch(new Request(`https://funcentral.test${path}`, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) }), env, ctx);
  await Promise.all(pending);
  return { status: response.status, body: await response.json().catch(() => ({})) as { roomCode?: string; error?: string } };
}
const posts = () => botCalls.filter((c) => c.method === 'sendMessage');

describe('/newmahjong', () => {
  it.each([['/newmahjong', 'Singapore'], ['/newmahjong hk', 'Hong Kong Old Style']])('%s names its own ruleset when no room can be made', async (text, ruleset) => {
    await post('/api/telegram', { message: { chat: { id: Number(GROUP), type: 'supergroup', title: 'Card Club' }, from: { id: 42 }, text } });
    expect(posts().map((c) => c.body.text)).toEqual([`Could not start ${ruleset} Mahjong. Please try again.`]);
  });
});

describe('POST /api/create', () => {
  it.each(['', 'null', '{}', '[]', '7', 'not json', '{"groupId":null}'])('creates an unlinked room for anyone: %s', async (body) => {
    const { status, body: result } = await post('/api/create', body);
    expect(status).toBe(200);
    expect(result.roomCode).toMatch(/^[A-Z2-9]{4}$/);
    expect(roomCalls).toEqual([{ room: result.roomCode, path: '/create', body: { roomCode: result.roomCode, groupId: null, groupName: null, origin: 'https://funcentral.test' } }]);
    expect(botCalls).toEqual([]);
  });

  it('refuses to link a group without signing in, before any room or bot call', async () => {
    const { status } = await post('/api/create', { groupId: GROUP, groupName: 'Card Club', sendInvite: true });
    expect(status).toBe(401);
    expect(roomCalls).toEqual([]); expect(botCalls).toEqual([]);
  });

  it.each(['left', 'kicked'])('refuses a signed-in account whose group status is "%s"', async (status) => {
    memberStatus = status;
    const result = await post('/api/create', { groupId: GROUP, groupName: 'Card Club', sendInvite: true }, { signedIn: true });
    expect(result.status).toBe(403);
    expect(botCalls).toEqual([{ method: 'getChatMember', body: { chat_id: GROUP, user_id: 42 } }]);
    expect(roomCalls).toEqual([]);
  });

  it.each(['42', '@somechannel', '-1; drop', -100555, { id: GROUP }, ['-100555']])('refuses a group id that is not a Telegram group: %s', async (groupId) => {
    const { status } = await post('/api/create', { groupId, sendInvite: true }, { signedIn: true });
    expect(status).toBe(400);
    expect(roomCalls).toEqual([]); expect(botCalls).toEqual([]);
  });

  it('links a member\'s room and announces it under their escaped profile name', async () => {
    const { status, body } = await post('/api/create', { groupId: GROUP, groupName: 'Card Club', sendInvite: true, fromName: 'Someone Else' }, { signedIn: true, profile: 'Ana <3 & co' });
    expect(status).toBe(200);
    expect(roomCalls[0].body).toMatchObject({ groupId: GROUP, groupName: 'Card Club' });
    expect(posts().map((c) => c.body)).toEqual([expect.objectContaining({
      chat_id: GROUP, text: `🃏 <b>Ana &lt;3 &amp; co</b> started a new game!\nJoin → https://funcentral.test/bridge/#${body.roomCode}`,
    })]);
    expect(pending).toHaveLength(1); // kept alive past the response
  });

  it('falls back to the signed name, bounds the group name and stays quiet unless asked to invite', async () => {
    await post('/api/create', { groupId: GROUP, groupName: 'x'.repeat(500), sendInvite: true }, { signedIn: true });
    expect(posts()[0].body.text).toContain('<b>Signed Name</b>');
    expect(roomCalls[0].body.groupName).toBe('x'.repeat(128));
    botCalls = [];
    await post('/api/create', { groupId: GROUP, groupName: 'Card Club' }, { signedIn: true });
    expect(posts()).toEqual([]);
  });

  it('tries another code when one is taken, and gives up cleanly', async () => {
    let taken = 2;
    roomReply = () => (taken-- > 0 ? Response.json({ ok: false }, { status: 409 }) : Response.json({ ok: true }));
    const { status, body } = await post('/api/create', {});
    expect(status).toBe(200);
    expect(roomCalls).toHaveLength(3);
    expect(body.roomCode).toBe(roomCalls[2].room);

    roomCalls = []; roomReply = () => Response.json({ ok: false }, { status: 409 });
    const failed = await post('/api/create', { groupId: GROUP, sendInvite: true }, { signedIn: true });
    expect(failed).toEqual({ status: 503, body: { error: 'Could not allocate a room' } });
    expect(roomCalls).toHaveLength(5);
    expect(posts()).toEqual([]);
  });
});

describe('POST /api/send-group-invite', () => {
  it('needs a sign-in', async () => {
    expect((await post('/api/send-group-invite', { room: 'ABCD' })).status).toBe(401);
    expect(roomCalls).toEqual([]);
  });

  it.each(['null', '{}', '{"room":""}', '{"room":7}', 'not json'])('rejects a body without a room: %s', async (body) => {
    expect((await post('/api/send-group-invite', body, { signedIn: true })).status).toBe(400);
    expect(roomCalls).toEqual([]);
  });

  it('passes the verified player to the room and returns its answer', async () => {
    roomReply = () => Response.json({ error: 'Join the room before inviting the group.' }, { status: 403 });
    const result = await post('/api/send-group-invite', { room: 'abcd', playerId: 'tg_1' }, { signedIn: true });
    expect(result).toEqual({ status: 403, body: { error: 'Join the room before inviting the group.' } });
    expect(roomCalls).toEqual([{ room: 'ABCD', path: '/send-group-invite', body: { origin: 'https://funcentral.test', playerId: 'tg_42' } }]);
  });
});
