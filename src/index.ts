import type { Env } from './types';
import { verifyTelegramAuth, signJwt, verifyJwt, secretsMatch } from './auth';
import { upsertUser, getUser, updateDisplayName, upsertGroup } from './db';
import { sendMessage, getGroupName, getMemberName, isChatMember, parseUpdate, parseGameSelection, sendGameMenu, answerGameSelection, setBotCommands, escapeHtml, type TelegramCommand } from './telegram';
import { GAME_CATALOG } from './games';
import { getPlayerStats, getPairStats, type StatsSeasonScope } from './stats-db';
import { getHandRatingChanges, getSeasonGroupLeaderboard, getSeasonLeaderboard } from './season-db';
import { bridgeNow, resolveSeason, seasonAt, startedSeasons, usesLegacyElo, type BridgeSeason } from './seasons';
import { placeBet, getUserBet, getBettingLeaderboard } from './betting-db';
import { listUserGames, getGameReplay } from './history';
import { normalizePlayerName, telegramDisplayName, UNNAMED_TELEGRAM_USER } from './player-name';
import { getRegicideLeaderboard, getRegicideStats, getRegicideGroupLeaderboard } from './regicide/db';
import { getTaiDiLeaderboard, getTaiDiStats, getTaiDiGroupLeaderboard } from './taidi/db';
import { getConnect4Leaderboard, getConnect4Stats, getConnect4GroupLeaderboard } from './connect4/db';
import { getOmokLeaderboard, getOmokStats, getOmokGroupLeaderboard } from './omok/db';
import { readTeamConfig } from './wordagents/packs';
import { createMahjongRoom, mahjongRoute } from './mahjong/routes';
import { leaderboard as mahjongBoard } from './mahjong/stats';

export { GameRoom } from './game-room';
export { RegicideRoom } from './regicide/room';
export { TaiDiRoom } from './taidi/room';
export { Connect4Room } from './connect4/room';
export { OmokRoom } from './omok/room';
export { MahjongRoom } from './mahjong/room';
export { SixNimmtRoom } from './sixnimmt/room';
export { WordAgentsRoom } from './wordagents/room';
export { Flip7Room } from './flip7/room';
export { SlowLeakRoom } from './slowleak/room';

function generateRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const arr = new Uint8Array(4);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => chars[b % chars.length]).join('');
}

/** Creates a Bridge room (retrying on the rare code collision). Returns null if none could be allocated. */
async function createBridgeRoom(env: Env, extra: Record<string, unknown> = {}): Promise<string | null> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const roomCode = generateRoomCode();
    const res = await env.GAME_ROOM.getByName(roomCode).fetch(
      new Request('https://internal/create', { method: 'POST', body: JSON.stringify({ roomCode, ...extra }) }),
    );
    if (res.ok) return roomCode;
  }
  return null;
}

/** Creates a Regicide room (retrying on the rare code collision). Returns null if none could be allocated. */
async function createRegicideRoom(env: Env, extra: Record<string, unknown> = {}): Promise<string | null> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const roomCode = generateRoomCode();
    const res = await env.REGICIDE_ROOM.getByName(roomCode).fetch(
      new Request('https://internal/create', { method: 'POST', body: JSON.stringify({ roomCode, ...extra }) }),
    );
    if (res.ok) return roomCode;
  }
  return null;
}

/** Creates a Tai Di room (retrying on the rare code collision). Returns null if none could be allocated. */
async function createTaiDiRoom(env: Env, extra: Record<string, unknown> = {}): Promise<string | null> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const roomCode = generateRoomCode();
    const res = await env.TAIDI_ROOM.getByName(roomCode).fetch(
      new Request('https://internal/create', { method: 'POST', body: JSON.stringify({ roomCode, ...extra }) }),
    );
    if (res.ok) return roomCode;
  }
  return null;
}

/** Creates a Connect 4 room (retrying on the rare code collision). Returns null if none could be allocated. */
async function createConnect4Room(env: Env, extra: Record<string, unknown> = {}): Promise<string | null> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const roomCode = generateRoomCode();
    const res = await env.CONNECT4_ROOM.getByName(roomCode).fetch(
      new Request('https://internal/create', { method: 'POST', body: JSON.stringify({ roomCode, ...extra }) }),
    );
    if (res.ok) return roomCode;
  }
  return null;
}

/** Creates an Omok room (retrying on the rare code collision). Returns null if none could be allocated. */
async function createOmokRoom(env: Env, extra: Record<string, unknown> = {}): Promise<string | null> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const roomCode = generateRoomCode();
    const res = await env.OMOK_ROOM.getByName(roomCode).fetch(
      new Request('https://internal/create', { method: 'POST', body: JSON.stringify({ roomCode, ...extra }) }),
    );
    if (res.ok) return roomCode;
  }
  return null;
}

/** Creates a Word Agents room (retrying on the rare code collision). Returns null if none could be allocated. */
async function createWordAgentsRoom(env: Env, extra: Record<string, unknown> = {}): Promise<string | null> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const roomCode = generateRoomCode();
    const res = await env.WORDAGENTS_ROOM.getByName(roomCode).fetch(
      new Request('https://internal/create', { method: 'POST', body: JSON.stringify({ roomCode, ...extra }) }),
    );
    if (res.ok) return roomCode;
  }
  return null;
}

/** Creates a Flip 7 room (retrying on the rare code collision). Returns null if none could be allocated. */
async function createFlip7Room(env: Env): Promise<string | null> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const roomCode = generateRoomCode();
    const res = await env.FLIP7_ROOM.getByName(roomCode).fetch(
      new Request('https://internal/create', { method: 'POST', body: JSON.stringify({ roomCode }) }),
    );
    if (res.ok) return roomCode;
  }
  return null;
}

async function createSixNimmtRoom(env: Env): Promise<string | null> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const roomCode = generateRoomCode();
    const res = await env.SIXNIMMT_ROOM.getByName(roomCode).fetch(
      new Request('https://internal/create', { method: 'POST', body: JSON.stringify({ roomCode }) }),
    );
    if (res.ok) return roomCode;
  }
  return null;
}

/** Creates a Slow Leak room (retrying on the rare code collision). Returns null if none could be allocated. */
async function createSlowLeakRoom(env: Env): Promise<string | null> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const roomCode = generateRoomCode();
    const res = await env.SLOWLEAK_ROOM.getByName(roomCode).fetch(
      new Request('https://internal/create', { method: 'POST', body: JSON.stringify({ roomCode }) }),
    );
    if (res.ok) return roomCode;
  }
  return null;
}

const MEDALS = ['🥇', '🥈', '🥉'];

/** Which Bridge season a response covers, and the seasons a client can switch to (newest first). */
function seasonInfo(season: BridgeSeason, now: number) {
  const current = seasonAt(now);
  return {
    season: { id: season.id, name: season.name, current: season.id === current.id },
    seasons: startedSeasons(now).map((s) => ({ id: s.id, name: s.name, current: s.id === current.id })),
  };
}

/** Stats scope for a Bridge season: later seasons read their own hands and rating. */
function statsScope(season: BridgeSeason, now: number): StatsSeasonScope {
  return {
    seasonId: season.id,
    ratingSystem: usesLegacyElo(season) ? null : season.ratingSystem,
    excludeLaterSeasons: usesLegacyElo(season) && startedSeasons(now).length > 1,
  };
}
const HELP_TEXT = [
  '🎪 <b>funCentral</b> — games for this group',
  '',
  '/newgame — choose a game to start',
  ...GAME_CATALOG.map((game) => `/${game.telegramCommand} — start ${game.name} (${game.players})`),
  '/leaderboard — this group\'s game leaderboards',
  '/help — this message',
  '',
  'Sign in with Telegram on the game page so your results count for this group.',
].join('\n');

/** Handles one bot command from a group chat. */
async function handleTelegramCommand(cmd: TelegramCommand, env: Env, origin: string): Promise<void> {
  const token = env.TELEGRAM_BOT_TOKEN;
  // The update may be forged, so every name the bot uses comes from Telegram.
  const [groupName, sender] = await Promise.all([
    getGroupName(token, cmd.chatId),
    getMemberName(token, cmd.chatId, cmd.fromUserId),
  ]);
  if (groupName === null) { // the bot is not in this group, so it could not answer there either
    console.warn('Telegram command ignored: Telegram does not know this group for this bot');
    return;
  }
  const who = sender ? `<b>${escapeHtml(sender)}</b>` : 'Someone';
  switch (cmd.command) {
    case 'newgame':
      await sendGameMenu(token, cmd.chatId);
      return;
    case 'newbridge': {
      await upsertGroup(env.DB, cmd.chatId, groupName);
      const roomCode = await createBridgeRoom(env, { groupId: cmd.chatId, groupName, origin });
      await sendMessage(token, cmd.chatId, roomCode
        ? `🃏 ${who} started a new Bridge game!\nJoin → ${origin}/bridge/#${roomCode}\n\n<i>Fancy co-op instead? /newregicide</i>`
        : '🃏 Could not start a Bridge game right now — please try again.');
      return;
    }
    case 'newregicide': {
      await upsertGroup(env.DB, cmd.chatId, groupName);
      const roomCode = await createRegicideRoom(env, { groupId: cmd.chatId, groupName, origin });
      await sendMessage(token, cmd.chatId, roomCode
        ? `♛ ${who} started a Regicide game — storm the castle together (1–4 players)!\nJoin → ${origin}/regicide/#${roomCode}`
        : '♛ Could not start a Regicide game right now — please try again.');
      return;
    }
    case 'newtaidi': {
      await upsertGroup(env.DB, cmd.chatId, groupName);
      const roomCode = await createTaiDiRoom(env, { groupId: cmd.chatId, groupName, origin });
      await sendMessage(token, cmd.chatId, roomCode
        ? `🎴 ${who} started a Tai Di game — first to empty their hand wins (2–4 players)!\nJoin → ${origin}/taidi/#${roomCode}`
        : '🎴 Could not start a Tai Di game right now — please try again.');
      return;
    }
    case 'newconnect4': {
      await upsertGroup(env.DB, cmd.chatId, groupName);
      const roomCode = await createConnect4Room(env, { groupId: cmd.chatId, groupName, origin });
      await sendMessage(token, cmd.chatId, roomCode
        ? `🔴 ${who} started a Connect 4 game — connect four in a row to win (2 players)!\nJoin → ${origin}/connect4/#${roomCode}`
        : '🔴 Could not start a Connect 4 game right now — please try again.');
      return;
    }
    case 'newomok': {
      await upsertGroup(env.DB, cmd.chatId, groupName);
      const roomCode = await createOmokRoom(env, { groupId: cmd.chatId, groupName, origin });
      await sendMessage(token, cmd.chatId, roomCode
        ? `⚫ ${who} started an Omok game — connect five in a row to win (2 players)!\nJoin → ${origin}/omok/#${roomCode}`
        : '⚫ Could not start an Omok game right now — please try again.');
      return;
    }
    case 'newmahjong': {
      await upsertGroup(env.DB, cmd.chatId, groupName);
      const hk = cmd.mahjongProfile === 'hk';
      const ruleset = hk ? 'Hong Kong Old Style' : 'Singapore';
      const code = await createMahjongRoom(env, generateRoomCode, {
        groupId: cmd.chatId, groupName,
        rules: hk ? { profile: 'hk', minTai: 3, cap: 13 } : { profile: 'sg', minTai: 1, cap: 5 },
      });
      await sendMessage(token, cmd.chatId, code
        ? `🀄 ${who} started ${ruleset} Mahjong (4 players)!\nJoin → ${origin}/mahjong/#${code}`
        : `Could not start ${ruleset} Mahjong. Please try again.`);
      return;
    }
    case 'newsixnimmt': {
      const roomCode = await createSixNimmtRoom(env);
      await sendMessage(token, cmd.chatId, roomCode
        ? `🐂 ${who} started 6 nimmt! (2–10 players)!\nJoin → ${origin}/sixnimmt/#${roomCode}`
        : 'Could not start 6 nimmt! Please try again.');
      return;
    }
    case 'newwordagents': {
      const roomCode = await createWordAgentsRoom(env);
      await sendMessage(token, cmd.chatId, roomCode
        ? `🕵️ ${who} started Word Agents (4–12 players)!\nJoin → ${origin}/wordagents/#${roomCode}`
        : 'Could not start Word Agents. Please try again.');
      return;
    }
    case 'newflip7': {
      const roomCode = await createFlip7Room(env);
      await sendMessage(token, cmd.chatId, roomCode
        ? `🎲 ${who} started Flip 7 (3–12 players)!\nJoin → ${origin}/flip7/#${roomCode}`
        : 'Could not start Flip 7. Please try again.');
      return;
    }
    case 'newslowleak': {
      const roomCode = await createSlowLeakRoom(env);
      await sendMessage(token, cmd.chatId, roomCode
        ? `💧 ${who} started Slow Leak (3–10 players). Someone on the crew is a saboteur!\nJoin → ${origin}/slowleak/#${roomCode}`
        : 'Could not start Slow Leak. Please try again.');
      return;
    }
    case 'leaderboard': {
      const bridgeSeason = seasonAt(bridgeNow(env));
      // A missing/broken Regicide, Tai Di or Connect 4 table must never take the Bridge board down with it.
      const [bridge, regicide, taidi, connect4, mahjong, mahjongHK, omok] = await Promise.all([
        getSeasonGroupLeaderboard(env.DB, bridgeSeason, cmd.chatId),
        getRegicideGroupLeaderboard(env.DB, cmd.chatId).catch((err) => { console.error('Regicide group board unavailable', err); return []; }),
        getTaiDiGroupLeaderboard(env.DB, cmd.chatId).catch((err) => { console.error('Tai Di group board unavailable', err); return []; }),
        getConnect4GroupLeaderboard(env.DB, cmd.chatId).catch((err) => { console.error('Connect 4 group board unavailable', err); return []; }),
        mahjongBoard(env.DB, undefined, 5, cmd.chatId).then(board => board.top).catch(() => []),
        mahjongBoard(env.DB, undefined, 5, cmd.chatId, 'hk').then(board => board.top).catch(() => []),
        getOmokGroupLeaderboard(env.DB, cmd.chatId).catch((err) => { console.error('Omok group board unavailable', err); return []; }),
      ]);
      if (bridge.top.length === 0 && regicide.length === 0 && taidi.length === 0 && connect4.length === 0 && omok.length === 0 && mahjong.length === 0 && mahjongHK.length === 0) {
        await sendMessage(token, cmd.chatId, '🏆 No games played in this group yet! Try /newbridge, /newregicide, /newtaidi, /newconnect4, /newomok or /newmahjong.');
        return;
      }
      const rank = (i: number) => MEDALS[i] ?? `${i + 1}.`;
      const bridgeRows = bridge.top.length
        ? bridge.top.map((e) => `${MEDALS[e.rank - 1] ?? `${e.rank}.`} ${escapeHtml(e.displayName)} — ${usesLegacyElo(bridgeSeason) ? 'ELO' : 'Rating'} ${e.elo} (${e.wins}W / ${e.gamesPlayed}G${e.provisional ? ', provisional' : ''})`).join('\n')
        : '<i>No games yet — /newbridge</i>';
      const regicideRows = regicide.length
        ? regicide.map((e, i) => `${rank(i)} ${escapeHtml(e.displayName)} — ${e.rating} (best ${e.bestDefeated}/12, ${e.gamesPlayed}G)`).join('\n')
        : '<i>No games yet — /newregicide</i>';
      const taidiRows = taidi.length
        ? taidi.map((e, i) => `${rank(i)} ${escapeHtml(e.displayName)} — ${e.rating} (${e.wins}W / ${e.gamesPlayed}G)`).join('\n')
        : '<i>No games yet — /newtaidi</i>';
      const connect4Rows = connect4.length
        ? connect4.map((e, i) => `${rank(i)} ${escapeHtml(e.displayName)} — ${e.rating} (${e.wins}W / ${e.draws}D / ${e.gamesPlayed}G)`).join('\n')
        : '<i>No games yet — /newconnect4</i>';
      const omokRows = omok.length
        ? omok.map((e, i) => `${rank(i)} ${escapeHtml(e.displayName)} — ${e.rating} (${e.wins}W / ${e.draws}D / ${e.gamesPlayed}G)`).join('\n')
        : '<i>No games yet — /newomok</i>';
      const mahjongRows = (rows: typeof mahjong, suffix = '') => rows.length
        ? rows.map(e => `${rank(e.rank - 1)} ${escapeHtml(e.displayName)} — ${e.points} pts (${e.wins}W / ${e.gamesPlayed}G)`).join('\n')
        : `<i>No games yet — /newmahjong${suffix}</i>`;
      // Name the season only once there is more than one.
      const bridgeTitle = startedSeasons(bridgeNow(env)).length > 1 ? `Bridge · ${bridgeSeason.name}` : 'Bridge';
      await sendMessage(token, cmd.chatId, `🏆 <b>Group Leaderboard</b>\n\n🃏 <b>${bridgeTitle}</b>\n${bridgeRows}\n\n♛ <b>Regicide</b>\n${regicideRows}\n\n🎴 <b>Tai Di</b>\n${taidiRows}\n\n🔴 <b>Connect 4</b>\n${connect4Rows}\n\n⚫ <b>Omok</b>\n${omokRows}\n\n🀄 <b>Singapore Mahjong</b>\n${mahjongRows(mahjong)}\n\n🀄 <b>Hong Kong Old Style</b>\n${mahjongRows(mahjongHK, ' hk')}`);
      return;
    }
    case 'help':
      await sendMessage(token, cmd.chatId, HELP_TEXT);
      return;
  }
  const unsupported: never = cmd.command;
  throw new Error(`Unimplemented game command: ${unsupported}`);
}

/** The "/" command menu is registered from code once per Worker instance (no BotFather step). */
let botCommandsRegistered = false;

async function getAuthClaims(
  request: Request,
  secret: string,
): Promise<{ sub: string; name: string; exp: number } | null> {
  const auth = request.headers.get('Authorization');
  if (!auth?.startsWith('Bearer ')) return null;
  return verifyJwt(auth.slice(7), secret);
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    // Public bot username for the Telegram Login Widget
    if (url.pathname === '/api/config' && request.method === 'GET') {
      return Response.json({ botUsername: env.TELEGRAM_BOT_USERNAME });
    }

    // DEV ONLY: mint a JWT for a fake user without Telegram verification.
    // Gated by ALLOW_DEV_LOGIN env flag (set in .dev.vars for local dev).
    if (url.pathname === '/api/auth/dev' && request.method === 'POST' && env.ALLOW_DEV_LOGIN === '1') {
      const body = await request.json<{ displayName?: string }>().catch(() => ({} as { displayName?: string }));
      const displayName = (body.displayName ?? '').trim() || 'Dev User';
      // Deterministic fake telegram_id derived from name, so repeat logins hit the same row.
      let hash = 0;
      for (let i = 0; i < displayName.length; i++) hash = ((hash << 5) - hash + displayName.charCodeAt(i)) | 0;
      const telegramId = 900_000_000 + Math.abs(hash) % 90_000_000;
      await upsertUser(env.DB, telegramId, displayName);
      const exp = Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30;
      const token = await signJwt({ sub: String(telegramId), name: displayName, exp }, env.JWT_SECRET);
      return Response.json({ token, displayName, telegramId, nameRequired: false });
    }

    // Telegram Login Widget callback → verify, upsert user, return JWT
    if (url.pathname === '/api/auth/telegram' && request.method === 'POST') {
      const body = await request.json<Record<string, string | number>>().catch(() => null);
      if (!body || typeof body !== 'object' || Array.isArray(body)) return Response.json({ error: 'Invalid Telegram auth' }, { status: 400 });
      const valid = await verifyTelegramAuth(body, env.TELEGRAM_BOT_TOKEN);
      if (!valid) return Response.json({ error: 'Invalid Telegram auth' }, { status: 401 });

      const telegramId = Number(body.id);
      if (!Number.isSafeInteger(telegramId) || telegramId <= 0) return Response.json({ error: 'Invalid Telegram identity' }, { status: 400 });
      const telegramName = telegramDisplayName(body);
      const displayName = telegramName || UNNAMED_TELEGRAM_USER;

      await upsertUser(env.DB, telegramId, displayName);

      const exp = Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30; // 30 days
      const token = await signJwt({ sub: String(telegramId), name: displayName, exp }, env.JWT_SECRET);
      return Response.json({ token, displayName, telegramId, nameRequired: !telegramName });
    }

    // Get authenticated user's profile
    if (url.pathname === '/api/me' && request.method === 'GET') {
      const claims = await getAuthClaims(request, env.JWT_SECRET);
      if (!claims) return Response.json({ error: 'Unauthorized' }, { status: 401 });
      const user = await getUser(env.DB, Number(claims.sub));
      if (!user) return Response.json({ error: 'Not found' }, { status: 404 });
      const displayName = normalizePlayerName(user.display_name) || normalizePlayerName(claims.name);
      if (displayName && displayName !== user.display_name) await updateDisplayName(env.DB, user.telegram_id, displayName);
      return Response.json({ telegramId: user.telegram_id, displayName, nameRequired: !displayName || displayName === UNNAMED_TELEGRAM_USER });
    }

    // Update authenticated user's display name
    if (url.pathname === '/api/me' && request.method === 'PATCH') {
      const claims = await getAuthClaims(request, env.JWT_SECRET);
      if (!claims) return Response.json({ error: 'Unauthorized' }, { status: 401 });
      const body = await request.json<{ displayName?: unknown }>().catch(() => null);
      const name = normalizePlayerName(body?.displayName);
      if (!name) return Response.json({ error: 'displayName required' }, { status: 400 });
      await updateDisplayName(env.DB, Number(claims.sub), name);
      return new Response(null, { status: 204 });
    }

    // Get leaderboard (optionally with authenticated user's rank)
    if (url.pathname === '/api/leaderboard' && request.method === 'GET') {
      const claims = await getAuthClaims(request, env.JWT_SECRET).catch(() => null);
      const telegramId = claims ? Number(claims.sub) : undefined;
      const groupId = url.searchParams.get('groupId');
      // Current season by default; ?season=N shows another season that has started.
      const now = bridgeNow(env);
      const season = resolveSeason(url.searchParams.get('season'), now);
      const data = groupId
        ? await getSeasonGroupLeaderboard(env.DB, season, groupId, telegramId)
        : await getSeasonLeaderboard(env.DB, season, telegramId);
      return Response.json({ ...data, ...seasonInfo(season, now) });
    }

    if (url.pathname === '/api/bridge/seasons' && request.method === 'GET') {
      const now = bridgeNow(env);
      return Response.json(seasonInfo(seasonAt(now), now));
    }

    if (url.pathname === '/api/create' && request.method === 'POST') {
      const body = (await request.json<{ groupId?: unknown; groupName?: unknown; sendInvite?: unknown } | null>().catch(() => null)) ?? {};
      const origin = url.origin;
      // Anyone may create an unlinked room. The bot posts a linked room's progress to its
      // Telegram group, so linking takes a signed-in member of that group.
      let link: { groupId: string; groupName: string | null; creator: string } | null = null;
      if (body.groupId) {
        const claims = await getAuthClaims(request, env.JWT_SECRET);
        if (!claims) return Response.json({ error: 'Please sign in to create a game for a group.' }, { status: 401 });
        const groupId = body.groupId;
        if (typeof groupId !== 'string' || !/^-\d{1,20}$/.test(groupId)) return Response.json({ error: 'Invalid group' }, { status: 400 });
        if (!(await isChatMember(env.TELEGRAM_BOT_TOKEN, groupId, Number(claims.sub)))) {
          return Response.json({ error: 'Only members of this Telegram group can create a game for it.' }, { status: 403 });
        }
        const user = await getUser(env.DB, Number(claims.sub)).catch(() => null);
        link = {
          groupId,
          groupName: typeof body.groupName === 'string' ? body.groupName.slice(0, 128) : null,
          creator: normalizePlayerName(user?.display_name) || normalizePlayerName(claims.name) || 'Someone',
        };
      }
      const roomCode = await createBridgeRoom(env, { groupId: link?.groupId ?? null, groupName: link?.groupName ?? null, origin });
      if (!roomCode) return Response.json({ error: 'Could not allocate a room' }, { status: 503 });
      if (link && body.sendInvite) {
        // waitUntil: an un-awaited request is dropped once the response has been returned.
        ctx.waitUntil(sendMessage(
          env.TELEGRAM_BOT_TOKEN,
          link.groupId,
          `🃏 <b>${escapeHtml(link.creator)}</b> started a new game!\nJoin → ${origin}/bridge/#${roomCode}`,
        ));
      }
      return Response.json({ roomCode });
    }

    if (url.pathname === '/api/send-group-invite' && request.method === 'POST') {
      const claims = await getAuthClaims(request, env.JWT_SECRET);
      if (!claims) return Response.json({ error: 'Please sign in to invite the group.' }, { status: 401 });
      const body = await request.json<{ room?: unknown } | null>().catch(() => null);
      if (typeof body?.room !== 'string' || !body.room) return Response.json({ error: 'Missing room' }, { status: 400 });
      // The room checks that this player is in it, and how recently the group was invited.
      return env.GAME_ROOM.getByName(body.room.toUpperCase()).fetch(
        new Request('https://internal/send-group-invite', {
          method: 'POST',
          body: JSON.stringify({ origin: url.origin, playerId: `tg_${claims.sub}` }),
        }),
      );
    }

    // --- Regicide (co-op, 1–4 players) ---
    if (url.pathname === '/api/regicide/create' && request.method === 'POST') {
      // A fixed shuffle seed is a dev/test-only convenience.
      const body = await request.json<{ seed?: unknown }>().catch(() => ({} as { seed?: unknown }));
      const seed = env.ALLOW_DEV_LOGIN === '1' && Number.isInteger(body.seed) ? body.seed : undefined;
      const roomCode = await createRegicideRoom(env, { seed });
      return roomCode ? Response.json({ roomCode }) : Response.json({ error: 'Could not allocate a room' }, { status: 503 });
    }

    if (url.pathname === '/api/regicide/ws') {
      const roomCode = url.searchParams.get('room')?.toUpperCase();
      if (!roomCode || !/^[A-Z0-9]{4}$/.test(roomCode)) return new Response('Missing room code', { status: 400 });
      // Only a verified JWT yields a tg_ id (which the room requires to take a seat and be rated).
      // Anyone else connects as a guest and can only watch.
      const forward = new URL(request.url);
      const token = forward.searchParams.get('token');
      const claims = token ? await verifyJwt(token, env.JWT_SECRET) : null;
      forward.searchParams.delete('token');
      forward.searchParams.delete('name');
      if (claims) {
        forward.searchParams.set('playerId', `tg_${claims.sub}`);
        const user = await getUser(env.DB, Number(claims.sub)).catch(() => null);
        const name = normalizePlayerName(user?.display_name) || normalizePlayerName(claims.name);
        if (name) forward.searchParams.set('name', name);
      } else {
        const guest = (forward.searchParams.get('playerId') ?? '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 64);
        forward.searchParams.set('playerId', `guest_${guest || crypto.randomUUID()}`);
      }
      return env.REGICIDE_ROOM.getByName(roomCode).fetch(new Request(forward.toString(), request));
    }

    if (url.pathname === '/api/regicide/leaderboard' && request.method === 'GET') {
      const claims = await getAuthClaims(request, env.JWT_SECRET).catch(() => null);
      // Empty (not an error) if the Regicide tables haven't been created yet.
      return Response.json(await getRegicideLeaderboard(env.DB, claims ? Number(claims.sub) : undefined).catch(() => ({ top: [], me: null })));
    }

    if (url.pathname === '/api/regicide/stats' && request.method === 'GET') {
      return Response.json(await getRegicideStats(env.DB).catch(() => []));
    }

    // DEV ONLY: patch a live Regicide game to set up an exact scenario in tests.
    if (url.pathname === '/api/regicide/debug/patch' && request.method === 'POST' && env.ALLOW_DEV_LOGIN === '1') {
      const room = url.searchParams.get('room')?.toUpperCase();
      if (!room) return new Response('Missing room', { status: 400 });
      return env.REGICIDE_ROOM.getByName(room).fetch(new Request('https://internal/debug/patch', { method: 'POST', body: await request.text() }));
    }

    // --- Tai Di (Big Two, 2–4 players) ---
    if (url.pathname === '/api/taidi/create' && request.method === 'POST') {
      // A fixed shuffle seed is a dev/test-only convenience.
      const body = await request.json<{ seed?: unknown }>().catch(() => ({} as { seed?: unknown }));
      const seed = env.ALLOW_DEV_LOGIN === '1' && Number.isInteger(body.seed) ? body.seed : undefined;
      const roomCode = await createTaiDiRoom(env, { seed });
      return roomCode ? Response.json({ roomCode }) : Response.json({ error: 'Could not allocate a room' }, { status: 503 });
    }

    if (url.pathname === '/api/taidi/ws') {
      const roomCode = url.searchParams.get('room')?.toUpperCase();
      if (!roomCode || !/^[A-Z0-9]{4}$/.test(roomCode)) return new Response('Missing room code', { status: 400 });
      // Only a verified JWT yields a tg_ id (which the room requires to take a seat and be rated).
      // Anyone else connects as a guest and can only watch.
      const forward = new URL(request.url);
      const token = forward.searchParams.get('token');
      const claims = token ? await verifyJwt(token, env.JWT_SECRET) : null;
      forward.searchParams.delete('token');
      forward.searchParams.delete('name');
      if (claims) {
        forward.searchParams.set('playerId', `tg_${claims.sub}`);
        const user = await getUser(env.DB, Number(claims.sub)).catch(() => null);
        const name = normalizePlayerName(user?.display_name) || normalizePlayerName(claims.name);
        if (name) forward.searchParams.set('name', name);
      } else {
        const guest = (forward.searchParams.get('playerId') ?? '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 64);
        forward.searchParams.set('playerId', `guest_${guest || crypto.randomUUID()}`);
      }
      return env.TAIDI_ROOM.getByName(roomCode).fetch(new Request(forward.toString(), request));
    }

    if (url.pathname === '/api/taidi/leaderboard' && request.method === 'GET') {
      const claims = await getAuthClaims(request, env.JWT_SECRET).catch(() => null);
      // Empty (not an error) if the Tai Di tables haven't been created yet.
      return Response.json(await getTaiDiLeaderboard(env.DB, claims ? Number(claims.sub) : undefined).catch(() => ({ top: [], me: null })));
    }

    if (url.pathname === '/api/taidi/stats' && request.method === 'GET') {
      return Response.json(await getTaiDiStats(env.DB).catch(() => []));
    }

    // DEV ONLY: patch a live Tai Di game to set up an exact scenario in tests.
    if (url.pathname === '/api/taidi/debug/patch' && request.method === 'POST' && env.ALLOW_DEV_LOGIN === '1') {
      const room = url.searchParams.get('room')?.toUpperCase();
      if (!room) return new Response('Missing room', { status: 400 });
      return env.TAIDI_ROOM.getByName(room).fetch(new Request('https://internal/debug/patch', { method: 'POST', body: await request.text() }));
    }

    // --- Connect 4 (1v1) ---
    if (url.pathname === '/api/connect4/create' && request.method === 'POST') {
      const roomCode = await createConnect4Room(env, {});
      return roomCode ? Response.json({ roomCode }) : Response.json({ error: 'Could not allocate a room' }, { status: 503 });
    }

    if (url.pathname === '/api/connect4/ws') {
      const roomCode = url.searchParams.get('room')?.toUpperCase();
      if (!roomCode || !/^[A-Z0-9]{4}$/.test(roomCode)) return new Response('Missing room code', { status: 400 });
      // Only a verified JWT yields a tg_ id (which the room requires to take a seat and be rated).
      // Anyone else connects as a guest and can only watch.
      const forward = new URL(request.url);
      const token = forward.searchParams.get('token');
      const claims = token ? await verifyJwt(token, env.JWT_SECRET) : null;
      forward.searchParams.delete('token');
      forward.searchParams.delete('name');
      if (claims) {
        forward.searchParams.set('playerId', `tg_${claims.sub}`);
        const user = await getUser(env.DB, Number(claims.sub)).catch(() => null);
        const name = normalizePlayerName(user?.display_name) || normalizePlayerName(claims.name);
        if (name) forward.searchParams.set('name', name);
      } else {
        const guest = (forward.searchParams.get('playerId') ?? '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 64);
        forward.searchParams.set('playerId', `guest_${guest || crypto.randomUUID()}`);
      }
      return env.CONNECT4_ROOM.getByName(roomCode).fetch(new Request(forward.toString(), request));
    }

    if (url.pathname === '/api/connect4/leaderboard' && request.method === 'GET') {
      const claims = await getAuthClaims(request, env.JWT_SECRET).catch(() => null);
      // Empty (not an error) if the Connect 4 tables haven't been created yet.
      return Response.json(await getConnect4Leaderboard(env.DB, claims ? Number(claims.sub) : undefined).catch(() => ({ top: [], me: null })));
    }

    if (url.pathname === '/api/connect4/stats' && request.method === 'GET') {
      return Response.json(await getConnect4Stats(env.DB).catch(() => []));
    }

    // DEV ONLY: patch a live Connect 4 game to set up an exact scenario in tests.
    if (url.pathname === '/api/connect4/debug/patch' && request.method === 'POST' && env.ALLOW_DEV_LOGIN === '1') {
      const room = url.searchParams.get('room')?.toUpperCase();
      if (!room) return new Response('Missing room', { status: 400 });
      return env.CONNECT4_ROOM.getByName(room).fetch(new Request('https://internal/debug/patch', { method: 'POST', body: await request.text() }));
    }

    if (url.pathname.startsWith('/api/mahjong/')) return mahjongRoute(request, env, generateRoomCode);

    // --- 6 nimmt! (casual multiplayer) ---
    if (url.pathname === '/api/sixnimmt/create' && request.method === 'POST') {
      if (!await getAuthClaims(request, env.JWT_SECRET)) return Response.json({ error: 'Sign in to create a room' }, { status: 401 });
      const roomCode = await createSixNimmtRoom(env);
      return roomCode ? Response.json({ roomCode }) : Response.json({ error: 'Could not allocate a room' }, { status: 503 });
    }
    if (url.pathname === '/api/sixnimmt/ws') {
      const roomCode = url.searchParams.get('room')?.toUpperCase();
      if (!roomCode || !/^[A-Z0-9]{4}$/.test(roomCode)) return new Response('Missing room code', { status: 400 });
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('WebSocket required', { status: 426 });
      const token = url.searchParams.get('token');
      const claims = token ? await verifyJwt(token, env.JWT_SECRET) : null;
      const forward = new URL('https://internal/ws');
      if (claims && /^\d+$/.test(claims.sub)) {
        forward.searchParams.set('playerId', `tg_${claims.sub}`);
        const user = await getUser(env.DB, Number(claims.sub)).catch(() => null);
        forward.searchParams.set('name', normalizePlayerName(user?.display_name) || normalizePlayerName(claims.name) || 'Player');
      } else {
        forward.searchParams.set('playerId', `guest_${crypto.randomUUID()}`);
      }
      return env.SIXNIMMT_ROOM.getByName(roomCode).fetch(new Request(forward, request));
    }

    // --- Word Agents (unranked teams) ---
    if (url.pathname === '/api/wordagents/create' && request.method === 'POST') {
      const claims = await getAuthClaims(request, env.JWT_SECRET);
      if (!claims) return Response.json({ error: 'Sign in to create a room' }, { status: 401 });
      const { restricted, members } = readTeamConfig(env);
      if (restricted && !members.has(`tg_${claims.sub}`)) {
        return Response.json({ error: 'Word Agents is team-only. Sign in with an approved team account.' }, { status: 403 });
      }
      const roomCode = await createWordAgentsRoom(env, {});
      return roomCode ? Response.json({ roomCode }) : Response.json({ error: 'Could not allocate a room' }, { status: 503 });
    }

    if (url.pathname === '/api/wordagents/ws') {
      const roomCode = url.searchParams.get('room')?.toUpperCase();
      if (!roomCode || !/^[A-Z0-9]{4}$/.test(roomCode)) return new Response('Missing room code', { status: 400 });
      // Only a verified JWT yields a tg_ id (which the room requires to take a seat and be rated).
      // Anyone else connects as a guest and can only watch.
      const forward = new URL(request.url);
      const token = forward.searchParams.get('token');
      const claims = token ? await verifyJwt(token, env.JWT_SECRET) : null;
      forward.searchParams.delete('token');
      forward.searchParams.delete('name');
      if (claims) {
        forward.searchParams.set('playerId', `tg_${claims.sub}`);
        const user = await getUser(env.DB, Number(claims.sub)).catch(() => null);
        const name = normalizePlayerName(user?.display_name) || normalizePlayerName(claims.name);
        if (name) forward.searchParams.set('name', name);
      } else {
        const guest = (forward.searchParams.get('playerId') ?? '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 64);
        forward.searchParams.set('playerId', `guest_${guest || crypto.randomUUID()}`);
      }
      return env.WORDAGENTS_ROOM.getByName(roomCode).fetch(new Request(forward.toString(), request));
    }

    // --- Flip 7 (casual) ---
    if (url.pathname === '/api/flip7/create' && request.method === 'POST') {
      if (!await getAuthClaims(request, env.JWT_SECRET)) return Response.json({ error: 'Sign in to create a room' }, {status: 401});
      const roomCode = await createFlip7Room(env);
      return roomCode ? Response.json({ roomCode }) : Response.json({ error: 'Could not allocate a room' }, { status: 503 });
    }

    if (url.pathname === '/api/flip7/ws') {
      const roomCode = url.searchParams.get('room')?.toUpperCase();
      if (!roomCode || !/^[A-Z0-9]{4}$/.test(roomCode)) return new Response('Missing room code', { status: 400 });
      // Only a verified JWT yields a tg_ id (which the room requires to take a seat).
      // Anyone else connects as a guest and can only watch.
      const forward = new URL(request.url);
      const token = forward.searchParams.get('token');
      const claims = token ? await verifyJwt(token, env.JWT_SECRET) : null;
      forward.searchParams.delete('token');
      forward.searchParams.delete('name');
      if (claims) {
        forward.searchParams.set('playerId', `tg_${claims.sub}`);
        const user = await getUser(env.DB, Number(claims.sub)).catch(() => null);
        const name = normalizePlayerName(user?.display_name) || normalizePlayerName(claims.name);
        if (name) forward.searchParams.set('name', name);
      } else {
        const guest = (forward.searchParams.get('playerId') ?? '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 64);
        forward.searchParams.set('playerId', `guest_${guest || crypto.randomUUID()}`);
      }
      return env.FLIP7_ROOM.getByName(roomCode).fetch(new Request(forward.toString(), request));
    }

    // --- Slow Leak (casual hidden roles) ---
    if (url.pathname === '/api/slowleak/create' && request.method === 'POST') {
      if (!await getAuthClaims(request, env.JWT_SECRET)) return Response.json({ error: 'Sign in to create a room' }, { status: 401 });
      const roomCode = await createSlowLeakRoom(env);
      return roomCode ? Response.json({ roomCode }) : Response.json({ error: 'Could not allocate a room' }, { status: 503 });
    }

    if (url.pathname === '/api/slowleak/ws') {
      const roomCode = url.searchParams.get('room')?.toUpperCase();
      if (!roomCode || !/^[A-Z0-9]{4}$/.test(roomCode)) return new Response('Missing room code', { status: 400 });
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('WebSocket required', { status: 426 });
      // Only a verified JWT yields a tg_ id (which the room requires to take a seat). Anyone else gets a fresh
      // guest id and can only watch. Nothing the visitor sends about who they are is passed on.
      const token = url.searchParams.get('token');
      const claims = token ? await verifyJwt(token, env.JWT_SECRET) : null;
      const forward = new URL('https://internal/ws');
      if (claims && /^\d+$/.test(claims.sub)) {
        forward.searchParams.set('playerId', `tg_${claims.sub}`);
        const user = await getUser(env.DB, Number(claims.sub)).catch(() => null);
        forward.searchParams.set('name', normalizePlayerName(user?.display_name) || normalizePlayerName(claims.name) || 'Player');
      } else {
        forward.searchParams.set('playerId', `guest_${crypto.randomUUID()}`);
      }
      return env.SLOWLEAK_ROOM.getByName(roomCode).fetch(new Request(forward, request));
    }

    // --- Omok (1v1) ---
    if (url.pathname === '/api/omok/create' && request.method === 'POST') {
      const roomCode = await createOmokRoom(env, {});
      return roomCode ? Response.json({ roomCode }) : Response.json({ error: 'Could not allocate a room' }, { status: 503 });
    }

    if (url.pathname === '/api/omok/ws') {
      const roomCode = url.searchParams.get('room')?.toUpperCase();
      if (!roomCode || !/^[A-Z0-9]{4}$/.test(roomCode)) return new Response('Missing room code', { status: 400 });
      // Only a verified JWT yields a tg_ id (which the room requires to take a seat and be rated).
      // Anyone else connects as a guest and can only watch.
      const forward = new URL(request.url);
      const token = forward.searchParams.get('token');
      const claims = token ? await verifyJwt(token, env.JWT_SECRET) : null;
      forward.searchParams.delete('token');
      forward.searchParams.delete('name');
      if (claims) {
        forward.searchParams.set('playerId', `tg_${claims.sub}`);
        const user = await getUser(env.DB, Number(claims.sub)).catch(() => null);
        const name = normalizePlayerName(user?.display_name) || normalizePlayerName(claims.name);
        if (name) forward.searchParams.set('name', name);
      } else {
        const guest = (forward.searchParams.get('playerId') ?? '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 64);
        forward.searchParams.set('playerId', `guest_${guest || crypto.randomUUID()}`);
      }
      return env.OMOK_ROOM.getByName(roomCode).fetch(new Request(forward.toString(), request));
    }

    if (url.pathname === '/api/omok/leaderboard' && request.method === 'GET') {
      const claims = await getAuthClaims(request, env.JWT_SECRET).catch(() => null);
      // Empty (not an error) if the Omok tables haven't been created yet.
      return Response.json(await getOmokLeaderboard(env.DB, claims ? Number(claims.sub) : undefined).catch(() => ({ top: [], me: null })));
    }

    if (url.pathname === '/api/omok/stats' && request.method === 'GET') {
      return Response.json(await getOmokStats(env.DB).catch(() => []));
    }

    // DEV ONLY: patch a live Omok game to set up an exact scenario in tests.
    if (url.pathname === '/api/omok/debug/patch' && request.method === 'POST' && env.ALLOW_DEV_LOGIN === '1') {
      const room = url.searchParams.get('room')?.toUpperCase();
      if (!room) return new Response('Missing room', { status: 400 });
      return env.OMOK_ROOM.getByName(room).fetch(new Request('https://internal/debug/patch', { method: 'POST', body: await request.text() }));
    }

    if (url.pathname === '/api/ws') {
      const roomCode = url.searchParams.get('room');
      if (!roomCode) return new Response('Missing room code', { status: 400 });

      // Only a verified JWT yields a tg_ id (which the room requires to take a seat, watch or be rated).
      // A caller-supplied playerId is confined to the guest_ namespace, as in the other games.
      const forward = new URL(request.url);
      const token = forward.searchParams.get('token');
      const claims = token ? await verifyJwt(token, env.JWT_SECRET) : null;
      forward.searchParams.delete('token'); // never forward credentials to the room
      if (claims) {
        forward.searchParams.set('playerId', `tg_${claims.sub}`);
      } else {
        const guest = (forward.searchParams.get('playerId') ?? '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 64);
        forward.searchParams.set('playerId', `guest_${guest || crypto.randomUUID()}`);
      }

      const stub = env.GAME_ROOM.getByName(roomCode);
      return stub.fetch(new Request(forward.toString(), request));
    }

    if (url.pathname === '/api/telegram' && request.method === 'POST') {
      // Telegram repeats the setWebhook secret_token in this header. Check it before reading
      // the update, and fail closed while the secret is not configured.
      if (!env.TELEGRAM_WEBHOOK_SECRET) {
        console.error('Telegram update rejected: TELEGRAM_WEBHOOK_SECRET is not set (see docs/deployment.md)');
        return new Response('Webhook unavailable', { status: 503 });
      }
      if (!(await secretsMatch(request.headers.get('X-Telegram-Bot-Api-Secret-Token'), env.TELEGRAM_WEBHOOK_SECRET))) {
        return new Response('Unauthorized', { status: 401 });
      }
      // Authenticated updates always get 200 — Telegram retries on non-200
      const body = await request.json().catch(() => null);
      const selection = parseGameSelection(body);
      const cmd = selection ? selection.command : parseUpdate(body);
      if (!cmd && !selection) return new Response(null, { status: 200 });
      if (!botCommandsRegistered) {
        botCommandsRegistered = true;
        ctx.waitUntil(setBotCommands(env.TELEGRAM_BOT_TOKEN).then((registered) => {
          botCommandsRegistered = registered; // retry on a later update if Telegram rejected the menu
        }));
      }
      if (selection) await answerGameSelection(env.TELEGRAM_BOT_TOKEN, selection.callbackQueryId, !!cmd);
      if (cmd) await handleTelegramCommand(cmd, env, new URL(request.url).origin).catch((err) => console.error('Telegram command failed', err));
      return new Response(null, { status: 200 });
    }

    if (url.pathname === '/api/elo-deltas' && request.method === 'GET') {
      const gameId = url.searchParams.get('gameId');
      if (!gameId) return Response.json([], { status: 200 });
      return Response.json(await getHandRatingChanges(env.DB, gameId));
    }

    if (url.pathname === '/api/play-time-today' && request.method === 'GET') {
      const claims = await getAuthClaims(request, env.JWT_SECRET);
      if (!claims) return Response.json({ error: 'Unauthorized' }, { status: 401 });
      // Accept comma-separated telegram IDs (e.g. ?players=123,456,789)
      const playersParam = url.searchParams.get('players') ?? claims.sub;
      const telegramIds = playersParam.split(',').map(Number).filter((n) => n > 0);
      if (telegramIds.length === 0 || telegramIds.length > 8) return Response.json({});
      // Start of today in SGT (UTC+8)
      const SGT_OFFSET = 8 * 3600;
      const nowUnix = Math.floor(Date.now() / 1000);
      const startOfDay = nowUnix - ((nowUnix + SGT_OFFSET) % 86400);
      const placeholders = telegramIds.map(() => '?').join(',');
      const rows = await env.DB
        .prepare(
          `SELECT gr.telegram_id, COALESCE(SUM(gm.played_at - gh.start_time), 0) AS total_seconds
           FROM (
             SELECT DISTINCT game_id, telegram_id
             FROM game_records WHERE telegram_id IN (${placeholders})
           ) gr
           JOIN game_metadata gm ON gm.game_id = gr.game_id AND gm.played_at >= ?
           JOIN (
             SELECT game_id, MIN(played_at) AS start_time
             FROM game_hands WHERE played_at >= ?
             GROUP BY game_id
           ) gh ON gh.game_id = gr.game_id
           GROUP BY gr.telegram_id`,
        )
        .bind(...telegramIds, startOfDay, startOfDay)
        .all<{ telegram_id: number; total_seconds: number }>();
      const result: Record<string, number> = {};
      for (const r of rows.results ?? []) {
        result[String(r.telegram_id)] = r.total_seconds;
      }
      return Response.json(result);
    }

    if (url.pathname === '/api/stats' && request.method === 'GET') {
      const groupId = url.searchParams.get('groupId') ?? undefined;
      const now = bridgeNow(env);
      const data = await getPlayerStats(env.DB, groupId, statsScope(resolveSeason(url.searchParams.get('season'), now), now));
      // Anyone can read this, so leave Telegram ids out, as the other games' stats do.
      return Response.json(data.map(({ telegramId: _, ...row }) => row));
    }

    if (url.pathname === '/api/stats/pairs' && request.method === 'GET') {
      const groupId = url.searchParams.get('groupId') ?? undefined;
      const now = bridgeNow(env);
      const data = await getPairStats(env.DB, groupId, statsScope(resolveSeason(url.searchParams.get('season'), now), now));
      return Response.json(data);
    }

    // The stats screen's group filter: only the groups the caller has rated hands in. Group
    // names and chat ids are private to their members, so signed-out visitors get an empty list.
    if (url.pathname === '/api/groups' && request.method === 'GET') {
      const claims = await getAuthClaims(request, env.JWT_SECRET);
      if (!claims) return Response.json([]);
      const rows = await env.DB
        .prepare(
          `SELECT group_id, group_name FROM groups
           WHERE group_id IN (SELECT group_id FROM game_records WHERE telegram_id = ?)
           ORDER BY group_name ASC`,
        )
        .bind(Number(claims.sub))
        .all<{ group_id: string; group_name: string }>();
      const groups = (rows.results ?? []).map((r) => ({
        groupId: r.group_id,
        groupName: r.group_name,
      }));
      return Response.json(groups);
    }

    // --- Game history / replay endpoints ---

    // GET /api/games/mine?limit=20&before=<unix_ts>  (auth required)
    if (url.pathname === '/api/games/mine' && request.method === 'GET') {
      const claims = await getAuthClaims(request, env.JWT_SECRET);
      if (!claims) return Response.json({ error: 'Unauthorized' }, { status: 401 });
      const limitRaw = Number(url.searchParams.get('limit') ?? '20');
      const limit = Math.min(Math.max(Number.isFinite(limitRaw) ? Math.trunc(limitRaw) : 20, 1), 100);
      const beforeRaw = url.searchParams.get('before');
      const before = beforeRaw && Number.isFinite(Number(beforeRaw)) ? Number(beforeRaw) : null;
      const games = await listUserGames(env.DB, Number(claims.sub), limit, before);
      return Response.json(games);
    }

    // GET /api/games/:gameId  (auth required; caller must have participated)
    {
      const match = url.pathname.match(/^\/api\/games\/([^/]+)$/);
      if (match && request.method === 'GET') {
        const claims = await getAuthClaims(request, env.JWT_SECRET);
        if (!claims) return Response.json({ error: 'Unauthorized' }, { status: 401 });
        let gameId = '';
        try { gameId = decodeURIComponent(match[1]); } catch { /* malformed escape: no such game */ }
        const replay = gameId ? await getGameReplay(env.DB, gameId, Number(claims.sub)) : null;
        if (!replay) return Response.json({ error: 'Not found' }, { status: 404 });
        return Response.json(replay);
      }
    }

    // --- Betting endpoints ---

    // GET /api/betting/leaderboard
    if (url.pathname === '/api/betting/leaderboard' && request.method === 'GET') {
      const claims = await getAuthClaims(request, env.JWT_SECRET).catch(() => null);
      const telegramId = claims ? Number(claims.sub) : undefined;
      const data = await getBettingLeaderboard(env.DB, telegramId);
      return Response.json(data);
    }

    // GET /api/betting/my-bet?room=XXXX
    if (url.pathname === '/api/betting/my-bet' && request.method === 'GET') {
      const claims = await getAuthClaims(request, env.JWT_SECRET);
      if (!claims) return Response.json({ error: 'Unauthorized' }, { status: 401 });

      const room = url.searchParams.get('room');
      if (!room) return Response.json({ error: 'Missing room' }, { status: 400 });

      const stub = env.GAME_ROOM.getByName(room.toUpperCase());
      const phaseRes = await stub.fetch(new Request('https://internal/phase'));
      const { gameId } = await phaseRes.json<{ phase: string | null; gameId: string | null }>();

      if (!gameId) return Response.json({ bet: null });

      const bet = await getUserBet(env.DB, gameId, `tg_${claims.sub}`);
      return Response.json({ bet });
    }

    // POST /api/betting/place
    if (url.pathname === '/api/betting/place' && request.method === 'POST') {
      const claims = await getAuthClaims(request, env.JWT_SECRET);
      if (!claims) return Response.json({ error: 'Login required to bet' }, { status: 401 });

      const body = await request.json<{ room?: unknown; prediction?: unknown; watchedSeat?: unknown } | null>().catch(() => null);
      if (typeof body?.room !== 'string' || !body.room || !body.prediction) {
        return Response.json({ error: 'Missing room or prediction' }, { status: 400 });
      }
      if (body.prediction !== 'win' && body.prediction !== 'lose') {
        return Response.json({ error: 'prediction must be "win" or "lose"' }, { status: 400 });
      }

      const room = body.room.toUpperCase();
      const stub = env.GAME_ROOM.getByName(room);
      const phaseRes = await stub.fetch(new Request(`https://internal/phase?playerId=tg_${claims.sub}`));
      const { phase, gameId, seated } = await phaseRes.json<{ phase: string | null; gameId: string | null; seated: boolean }>();

      // Bets are for spectators: a player can influence the result.
      if (seated) return Response.json({ error: 'Players cannot bet on their own hand' }, { status: 403 });
      if (phase !== 'bidding') {
        return Response.json({ error: 'Bets can only be placed during the bidding phase' }, { status: 409 });
      }
      if (!gameId) {
        return Response.json({ error: 'Game not found' }, { status: 404 });
      }

      const displayName = claims.name ?? `tg_${claims.sub}`;
      const result = await placeBet(
        env.DB,
        gameId,
        `tg_${claims.sub}`,
        displayName,
        Number.isInteger(body.watchedSeat) ? body.watchedSeat as number : -1,
        body.prediction,
      );

      if (!result.ok) return Response.json({ error: result.reason }, { status: 409 });
      return Response.json({ ok: true, gameId });
    }

    return new Response(null, { status: 404 });
  },
};
