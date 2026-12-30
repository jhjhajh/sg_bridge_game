// Who a Bridge WebSocket is allowed to be, exercised through the real Worker fetch handler.
// Room classes need workerd, so their modules are replaced with inert exports; the router
// never constructs them. JWTs use the real signing/verification helpers with synthetic secrets.
import { describe, expect, it, vi } from 'vitest';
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

const JWT_SECRET = 'bridge-ws-identity-test-only';
const token = (sub: string, { secret = JWT_SECRET, ttl = 3600 } = {}) =>
  signJwt({ sub, name: `Player ${sub}`, exp: Math.floor(Date.now() / 1000) + ttl }, secret);

/** Opens /api/ws and returns the request the room would receive. */
async function connect(query: string, bindings: Partial<Env> = {}) {
  const forwarded: Request[] = [];
  const getByName = vi.fn((_room: string) => ({
    fetch: async (request: Request) => { forwarded.push(request); return new Response('room'); },
  }));
  const env = { GAME_ROOM: { getByName }, JWT_SECRET, ...bindings } as unknown as Env;
  const ctx = { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as unknown as ExecutionContext;
  const request = new Request(`https://funcentral.test/api/ws?${query}`, {
    headers: { Upgrade: 'websocket', 'Sec-WebSocket-Key': 'dGVzdC1rZXktMTIzNDU2Nw==' },
  });
  const response = await (worker as unknown as { fetch(r: Request, e: Env, c: ExecutionContext): Promise<Response> }).fetch(request, env, ctx);
  return { response, forwarded, getByName, params: forwarded[0] ? new URL(forwarded[0].url).searchParams : null };
}

describe('Bridge /api/ws identity', () => {
  it.each([
    ['missing', 'room=ABCD&playerId=tg_12345'],
    ['empty', 'room=ABCD&playerId=tg_12345&token='],
    ['malformed', 'room=ABCD&playerId=tg_12345&token=not.a.jwt'],
  ])('a %s token cannot claim a registered identity, even with dev login on', async (_label, query) => {
    const { params } = await connect(query, { ALLOW_DEV_LOGIN: '1' });
    expect(params!.get('playerId')).toBe('guest_tg12345');
    expect(params!.has('token')).toBe(false);
  });

  it('a wrong-key or expired token cannot claim a registered identity, and is not forwarded', async () => {
    for (const credential of [await token('12345', { secret: 'some-other-key' }), await token('12345', { ttl: -60 })]) {
      const { params } = await connect(`room=ABCD&playerId=tg_12345&token=${encodeURIComponent(credential)}`);
      expect(params!.get('playerId')).toBe('guest_tg12345');
      expect(params!.has('token')).toBe(false);
    }
  });

  it('takes the identity from the signed subject only', async () => {
    const { params, response } = await connect(`room=ABCD&playerId=tg_999&token=${encodeURIComponent(await token('777'))}`);
    expect(await response.text()).toBe('room');
    expect(params!.get('playerId')).toBe('tg_777');
    expect(params!.has('token')).toBe(false);
  });

  it('keeps one identity when the query repeats playerId', async () => {
    const { params } = await connect('room=ABCD&playerId=abc&playerId=tg_12345');
    expect(params!.getAll('playerId')).toEqual(['guest_abc']);
  });

  it('keeps a guest id stable across reconnects and bounds it', async () => {
    const first = await connect('room=ABCD&playerId=0f4c-Guest_<script>');
    const second = await connect('room=ABCD&playerId=0f4c-Guest_<script>');
    expect(first.params!.get('playerId')).toBe('guest_0f4c-Guestscript');
    expect(second.params!.get('playerId')).toBe(first.params!.get('playerId'));
    const long = await connect(`room=ABCD&playerId=${'a'.repeat(200)}`);
    expect(long.params!.get('playerId')).toBe(`guest_${'a'.repeat(64)}`);
  });

  it('generates a guest id when nothing usable is supplied', async () => {
    for (const query of ['room=ABCD', 'room=ABCD&playerId=', 'room=ABCD&playerId=___']) {
      const { params } = await connect(query);
      expect(params!.get('playerId')).toMatch(/^guest_[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    }
  });

  it('preserves the room and the WebSocket upgrade', async () => {
    const { forwarded, getByName, params } = await connect('room=WXYZ&playerId=abc');
    expect(getByName).toHaveBeenCalledWith('WXYZ');
    expect(params!.get('room')).toBe('WXYZ');
    expect(forwarded[0].headers.get('Upgrade')).toBe('websocket');
    expect(forwarded[0].headers.get('Sec-WebSocket-Key')).toBe('dGVzdC1rZXktMTIzNDU2Nw==');
  });

  it('still rejects a missing room before touching any room', async () => {
    const { response, getByName } = await connect('playerId=tg_1');
    expect(response.status).toBe(400);
    expect(getByName).not.toHaveBeenCalled();
  });
});
