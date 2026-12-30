// The /api/telegram secret check, exercised through the real Worker fetch handler.
// Room classes need workerd, so their modules are replaced with inert exports; every room,
// D1 and Bot API call is a local spy, so "no side effect" can be asserted directly.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/types';

vi.mock('../src/game-room', () => ({ GameRoom: class {} }));
vi.mock('../src/regicide/room', () => ({ RegicideRoom: class {} }));
vi.mock('../src/taidi/room', () => ({ TaiDiRoom: class {} }));
vi.mock('../src/connect4/room', () => ({ Connect4Room: class {} }));
vi.mock('../src/omok/room', () => ({ OmokRoom: class {} }));
vi.mock('../src/wordagents/room', () => ({ WordAgentsRoom: class {} }));
vi.mock('../src/flip7/room', () => ({ Flip7Room: class {} }));
vi.mock('../src/sixnimmt/room', () => ({ SixNimmtRoom: class {} }));
vi.mock('../src/slowleak/room', () => ({ SlowLeakRoom: class {} }));
vi.mock('../src/mahjong/room', () => ({ MahjongRoom: class {} }));

const SECRET = 'local-webhook-test-only';
const HEADER = 'X-Telegram-Bot-Api-Secret-Token';
type Handler = { fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> };
let worker: Handler;
let outbound: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  vi.resetModules(); // the bot command menu registers once per Worker instance
  worker = (await import('../src/index')).default as unknown as Handler;
  outbound = vi.fn(async () => Response.json({ ok: true, result: true }));
  vi.stubGlobal('fetch', outbound);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function harness(bindings: Partial<Env>) {
  const getByName = vi.fn(() => ({ fetch: vi.fn(async () => Response.json({ ok: true })) }));
  const rooms = ['GAME_ROOM', 'REGICIDE_ROOM', 'TAIDI_ROOM', 'CONNECT4_ROOM', 'OMOK_ROOM', 'WORDAGENTS_ROOM', 'FLIP7_ROOM', 'SIXNIMMT_ROOM', 'SLOWLEAK_ROOM', 'MAHJONG_ROOM'];
  const prepare = vi.fn(() => { throw new Error('D1 must not be touched'); });
  const env = {
    ...Object.fromEntries(rooms.map((name) => [name, { getByName }])),
    DB: { prepare }, TELEGRAM_BOT_TOKEN: 'test-token', TELEGRAM_BOT_USERNAME: 'local_test_only', ...bindings,
  } as unknown as Env;
  const waitUntil = vi.fn();
  return { env, ctx: { waitUntil, passThroughOnException: vi.fn() } as unknown as ExecutionContext, getByName, prepare, waitUntil };
}

const post = (headers: Record<string, string>, text = '/newbridge') => new Request('https://funcentral.test/api/telegram', {
  method: 'POST', headers,
  body: JSON.stringify({ message: { chat: { id: -100123, type: 'supergroup', title: 'Card Club' }, from: { id: 42, username: 'ana' }, text } }),
});

describe('Telegram webhook secret', () => {
  it.each([
    ['not configured', 503, {}, {}],
    ['not configured, header sent', 503, {}, { [HEADER]: SECRET }],
    ['configured empty', 503, { TELEGRAM_WEBHOOK_SECRET: '' }, { [HEADER]: '' }],
    ['configured, header missing', 401, { TELEGRAM_WEBHOOK_SECRET: SECRET }, {}],
    ['configured, header empty', 401, { TELEGRAM_WEBHOOK_SECRET: SECRET }, { [HEADER]: '' }],
    ['configured, header different', 401, { TELEGRAM_WEBHOOK_SECRET: SECRET }, { [HEADER]: 'wrong' }],
    ['configured, header differs in case', 401, { TELEGRAM_WEBHOOK_SECRET: SECRET }, { [HEADER]: SECRET.toUpperCase() }],
    ['configured, header is only a prefix', 401, { TELEGRAM_WEBHOOK_SECRET: SECRET }, { [HEADER]: SECRET.slice(0, -1) }],
  ])('%s → %i before reading the update or any side effect', async (_label, status, bindings, headers) => {
    const h = harness({ ALLOW_DEV_LOGIN: '1', ...bindings }); // dev login must not be a bypass
    const request = post(headers as Record<string, string>);
    const response = await worker.fetch(request, h.env, h.ctx);
    expect(response.status).toBe(status);
    expect(await response.text()).not.toContain(SECRET);
    expect(request.bodyUsed).toBe(false);
    for (const spy of [outbound, h.getByName, h.prepare, h.waitUntil]) expect(spy).not.toHaveBeenCalled();
  });

  it('processes a command when the header matches', async () => {
    const h = harness({ TELEGRAM_WEBHOOK_SECRET: SECRET });
    const response = await worker.fetch(post({ [HEADER]: SECRET }, '/help'), h.env, h.ctx);
    expect(response.status).toBe(200);
    await Promise.all(h.waitUntil.mock.calls.map(([p]) => p));
    const sent = outbound.mock.calls.find(([url]) => String(url).endsWith('/sendMessage'))!;
    expect(JSON.parse((sent[1] as RequestInit).body as string)).toMatchObject({ chat_id: '-100123' });
  });
});
