import { verifyJwt } from '../auth';
import { getUser } from '../db';
import { normalizePlayerName } from '../player-name';
import type { Env } from '../types';
import { DEFAULT_RULES, isRules, type Rules } from './engine';
import { lesson } from './lesson';
import { leaderboard } from './stats';

interface Options {
  creator?: { id: string; name: string };
  practice?: boolean;
  groupId?: string;
  groupName?: string;
  rules?: Rules;
}

export async function createMahjongRoom(env: Env, generateCode: () => string, options: Options) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const roomCode = generateCode();
    const res = await env.MAHJONG_ROOM.getByName(roomCode).fetch(new Request('https://internal/create', {
      method: 'POST', body: JSON.stringify({ roomCode, ...options }),
    }));
    if (res.ok) return roomCode;
  }
  return null;
}

async function identity(env: Env, token: string | null) {
  const claims = token && await verifyJwt(token, env.JWT_SECRET);
  if (!claims || !/^[1-9]\d*$/.test(claims.sub) || !Number.isSafeInteger(Number(claims.sub))) return null;
  const user = await getUser(env.DB, Number(claims.sub)).catch(() => null);
  return { id: 'tg_' + claims.sub, name: normalizePlayerName(user?.display_name) || normalizePlayerName(claims.name) || 'Player' };
}

export async function mahjongRoute(request: Request, env: Env, generateCode: () => string): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === '/api/mahjong/lesson' && request.method === 'GET') {
    const profile = url.searchParams.get('profile');
    const rules = { profile, minTai: Number(url.searchParams.get('minTai')), cap: Number(url.searchParams.get('cap')) };
    if (!isRules(rules)) return Response.json({ error: 'Invalid lesson rules.' }, { status: 400 });
    return Response.json(lesson(rules));
  }
  const bearer = request.headers.get('Authorization')?.match(/^Bearer (.+)$/)?.[1] ?? null;
  if (url.pathname === '/api/mahjong/create' && request.method === 'POST') {
    const body = await request.json<{ practice?: boolean; profile?: string; minTai?: number; cap?: number }>().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return Response.json({ error: 'Invalid options.' }, { status: 400 });
    const { profile = 'sg' } = body;
    const defaults = profile === 'hk' ? { minTai: 3, cap: 13 } : DEFAULT_RULES;
    const { minTai = defaults.minTai, cap = defaults.cap } = body;
    const rules = { profile, minTai, cap };
    if (!isRules(rules) || (body.practice !== undefined && typeof body.practice !== 'boolean')) {
      return Response.json({ error: 'Invalid table rules.' }, { status: 400 });
    }
    // A private, session-scoped practice key cannot claim a live or Telegram seat.
    const key = body.practice === true ? crypto.randomUUID() : undefined;
    const creator = key ? { id: 'solo_' + key, name: 'You' } : await identity(env, bearer);
    if (!creator) return Response.json({ error: 'Sign in with Telegram to create a room.' }, { status: 401 });
    const roomCode = await createMahjongRoom(env, generateCode, { creator, practice: !!key, rules });
    return roomCode ? Response.json({ roomCode, key }, { headers: { 'Cache-Control': 'no-store' } })
      : Response.json({ error: 'Could not allocate a room. Try again.' }, { status: 503 });
  }
  if (url.pathname === '/api/mahjong/ws') {
    const code = url.searchParams.get('room')?.toUpperCase();
    if (!code || !/^[A-Z2-9]{4}$/.test(code)) return new Response('Invalid room code', { status: 400 });
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('WebSocket required', { status: 426 });
    const key = url.searchParams.get('key');
    const person = key && /^[a-f0-9-]{36}$/.test(key) ? { id: 'solo_' + key, name: 'You' }
      : await identity(env, url.searchParams.get('token'));
    // Start with an empty query. Reject all caller-supplied names, seats and IDs.
    const forward = new URL('https://internal/ws');
    forward.searchParams.set('playerId', person?.id ?? 'guest_' + crypto.randomUUID());
    if (person) forward.searchParams.set('name', person.name);
    return env.MAHJONG_ROOM.getByName(code).fetch(new Request(forward, request));
  }
  if (url.pathname === '/api/mahjong/leaderboard' && request.method === 'GET') {
    const profile = url.searchParams.get('profile') ?? 'sg';
    if (profile !== 'sg' && profile !== 'hk') return Response.json({ error: 'Invalid profile.' }, { status: 400 });
    const person = await identity(env, bearer);
    const board = await leaderboard(env.DB, person ? Number(person.id.slice(3)) : undefined, 5, undefined, profile)
      .catch(() => ({ top: [], me: null }));
    return Response.json(board, { headers: { 'Cache-Control': 'private, no-store' } });
  }
  return new Response('Not found', { status: 404 });
}
