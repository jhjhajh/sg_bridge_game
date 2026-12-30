import { afterEach, describe, it, expect, vi } from 'vitest';
import { parseUpdate, parseGameSelection, getGroupName, getMemberName, sendGameMenu, answerGameSelection, setBotCommands, BOT_COMMANDS, escapeHtml } from '../src/telegram';
import { GAME_CATALOG } from '../src/games';

const update = (text: string, chatType = 'supergroup') => ({
  message: { chat: { id: -100123, type: chatType, title: 'Card Club' }, from: { id: 42, username: 'ana' }, text },
});

describe('parseUpdate', () => {
  it('selects Hong Kong only for a Mahjong command with the explicit argument', () => {
    const update = (text: string) => parseUpdate({ message: {
      chat: { id: -100123, type: 'supergroup' }, from: { id: 42 }, text,
    } });
    expect(update('/newmahjong@funCentral_bot HK')).toMatchObject({ command: 'newmahjong', mahjongProfile: 'hk' });
    expect(update('/newbridge hk')).not.toHaveProperty('mahjongProfile');
    expect(update('/newmahjong')).not.toHaveProperty('mahjongProfile');
  });
  it.each([
    ['/newgame', 'newgame'], // the original entry point now opens the game chooser
    ['/newgame@funCentral_bot', 'newgame'],
    ['/newbridge', 'newbridge'],
    ['/newregicide', 'newregicide'],
    ['/newregicidegame', 'newregicide'],
    ['/newtaidi', 'newtaidi'],
    ['/newtaidigame', 'newtaidi'],
    ['/newomok', 'newomok'],
    ['/newmahjong', 'newmahjong'],
    ['/NewMahjongGame@funCentral_bot', 'newmahjong'],
    ['/NewFlip7@funCentral_bot', 'newflip7'],
    ['/newflip7game', 'newflip7'],
    ['/NewSlowLeak@funCentral_bot', 'newslowleak'],
    ['/newslowleakgame', 'newslowleak'],
    ['/newomokgame', 'newomok'],
    ['/NewOmok@funCentral_bot', 'newomok'],
    ['/NewTaiDi@funCentral_bot', 'newtaidi'],
    ['/leaderboard', 'leaderboard'],
    ['/help', 'help'],
    ['/start', 'help'],
    ['/NewRegicide@funCentral_bot', 'newregicide'],
    ['/leaderboard now please', 'leaderboard'],
  ])('%s → %s', (text, command) => {
    // Exactly these fields: names in an update may be forged, so they are not passed on.
    expect(parseUpdate(update(text))).toEqual({ command, chatId: '-100123', fromUserId: 42 });
  });

  it('ignores private chats, plain text, unknown commands and prototype keys', () => {
    expect(parseUpdate(update('/newregicide', 'private'))).toBeNull();
    expect(parseUpdate(update('/newtaidi', 'private'))).toBeNull();
    expect(parseUpdate(update('newregicide'))).toBeNull();
    expect(parseUpdate(update('/poker'))).toBeNull();
    expect(parseUpdate(update('/constructor'))).toBeNull();
    expect(parseUpdate({})).toBeNull();
  });

  it.each(['-100123', '-100123" data-x="1', 1.5, 0, 42, Number.NaN, null, undefined, {}, [-100123]])('ignores a chat id that is not a Telegram group: %s', (id) => {
    const forged = update('/newbridge');
    (forged.message.chat as { id: unknown }).id = id;
    expect(parseUpdate(forged)).toBeNull();
    const choice = selection('newgame:bridge');
    (choice.callback_query.message.chat as { id: unknown }).id = id;
    expect(parseGameSelection(choice)?.command).toBeNull();
  });

  it.each(['42', 0, -42, 4.2, null, undefined])('ignores a sender id that is not a Telegram user: %s', (id) => {
    const forged = update('/newbridge');
    (forged.message.from as { id: unknown }).id = id;
    expect(parseUpdate(forged)).toBeNull();
  });

  it('menu commands follow Telegram naming rules and are all understood', () => {
    for (const { command, description } of BOT_COMMANDS) {
      expect(command).toMatch(/^[a-z0-9_]{1,32}$/);
      expect(description.length).toBeLessThanOrEqual(256);
      expect(parseUpdate(update(`/${command}`))).not.toBeNull();
    }
  });

  it('escapes names for HTML messages', () => {
    expect(escapeHtml('<b>Tom & Jerry</b>')).toBe('&lt;b&gt;Tom &amp; Jerry&lt;/b&gt;');
  });
});

const selection = (data: unknown, chatType = 'supergroup') => ({
  callback_query: {
    id: 'query-123', data,
    from: { id: 81, username: 'chooser' },
    message: { message_id: 9, chat: { id: -100123, type: chatType, title: 'Card Club' } },
  },
});

describe('names from Telegram', () => {
  afterEach(() => vi.restoreAllMocks());
  const answer = (body: unknown, status = 200) => vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(body, { status }));

  it('asks Telegram for the group name', async () => {
    const fetch = answer({ ok: true, result: { id: -100123, type: 'supergroup', title: 'Card Club' } });
    expect(await getGroupName('test-only', '-100123')).toBe('Card Club');
    expect(String(fetch.mock.calls[0][0])).toMatch(/\/getChat$/);
    expect(JSON.parse(fetch.mock.calls[0][1]?.body as string)).toEqual({ chat_id: '-100123' });
    answer({ ok: true, result: { id: -100123, type: 'supergroup' } });
    expect(await getGroupName('test-only', '-100123')).toBe('Group');
  });

  it.each([
    ['member', { username: 'ana', first_name: 'Ana' }, '@ana'],
    ['administrator', { first_name: 'Ana' }, 'Ana'],
    ['creator', { username: 'ana', first_name: 'Ana' }, '@ana'],
    ['left', { username: 'stranger', first_name: 'https://prize.example' }, null],
    ['kicked', { username: 'stranger', first_name: 'S' }, null],
    ['restricted', { username: 'stranger', first_name: 'S' }, null],
    ['member', undefined, null],
  ])('names a sender whose status is %s', async (status, user, expected) => {
    const fetch = answer({ ok: true, result: { status, user } });
    expect(await getMemberName('test-only', '-100123', 42)).toBe(expected);
    expect(JSON.parse(fetch.mock.calls[0][1]?.body as string)).toEqual({ chat_id: '-100123', user_id: 42 });
  });

  it('names a restricted sender who is still in the group', async () => {
    answer({ ok: true, result: { status: 'restricted', is_member: true, user: { username: 'ana', first_name: 'Ana' } } });
    expect(await getMemberName('test-only', '-100123', 42)).toBe('@ana');
  });

  it('has no name when Telegram refuses or cannot be reached', async () => {
    const names = () => Promise.all([getGroupName('test-only', '-1'), getMemberName('test-only', '-1', 42)]);
    answer({ ok: false, error_code: 400, description: 'Bad Request: chat not found' }, 400);
    expect(await names()).toEqual([null, null]);
    answer({ ok: false });
    expect(await names()).toEqual([null, null]);
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
    expect(await names()).toEqual([null, null]);
  });
});

describe('Telegram game selection', () => {
  afterEach(() => vi.restoreAllMocks());

  it('includes the Flip 7 multiplayer route in the catalog and handles its chooser button', () => {
    expect(GAME_CATALOG).toContainEqual(expect.objectContaining({ id: 'flip7', path: '/flip7/', players: '3–12 players' }));
    expect(parseGameSelection(selection('newgame:flip7'))?.command?.command).toBe('newflip7');
  });

  it('includes the Slow Leak route in the catalog and handles its chooser button', () => {
    expect(GAME_CATALOG).toContainEqual(expect.objectContaining({ id: 'slowleak', path: '/slowleak/', players: '3–10 players' }));
    expect(parseGameSelection(selection('newgame:slowleak'))?.command?.command).toBe('newslowleak');
  });

  it.each(GAME_CATALOG)('routes the $id button using the clicker and original chat', (game) => {
    expect(parseGameSelection(selection(`newgame:${game.id}`))).toEqual({
      callbackQueryId: 'query-123',
      command: { command: game.telegramCommand, chatId: '-100123', fromUserId: 81 },
    });
  });

  it.each(['newgame:unknown', 'newgame:constructor', 'newgame:__proto__', '/newbridge', null, 10])('acknowledges but never routes invalid data %s', (data) => {
    expect(parseGameSelection(selection(data))).toEqual({ callbackQueryId: 'query-123', command: null });
  });

  it('does not create rooms for private, inaccessible-context, or malformed selections', () => {
    expect(parseGameSelection(selection('newgame:bridge', 'private'))?.command).toBeNull();
    expect(parseGameSelection({ callback_query: { id: 'q', data: 'newgame:bridge' } })?.command).toBeNull();
    const malformed = selection('newgame:bridge');
    (malformed.callback_query.from as any).id = '81';
    expect(parseGameSelection(malformed)?.command).toBeNull();
    expect(parseGameSelection({ callback_query: { id: 9 } })).toBeNull();
    expect(parseGameSelection(null)).toBeNull();
  });

  it('sends one callback button per catalogued game within Telegram payload limits', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"ok":true}'));
    await sendGameMenu('test-only', '-100123');
    const body = JSON.parse(fetch.mock.calls[0][1]?.body as string);
    expect(body.chat_id).toBe('-100123');
    expect(body.text).toContain('funCentral');
    expect(body.reply_markup.inline_keyboard).toEqual(GAME_CATALOG.map((game) => [{
      text: `${game.emoji} ${game.name} (${game.players})`, callback_data: `newgame:${game.id}`,
    }]));
    expect(new Set(GAME_CATALOG.map((game) => game.id)).size).toBe(GAME_CATALOG.length);
    for (const game of GAME_CATALOG) {
      expect(new TextEncoder().encode(`newgame:${game.id}`).length).toBeLessThanOrEqual(64);
      expect(game.path).toMatch(/^\/[a-z0-9]+\/$/);
    }
  });

  it('detects Bot API failure even when Telegram returns HTTP 200', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{"ok":false}'));
    expect(await setBotCommands('test-only')).toBe(false);
    await expect(sendGameMenu('test-only', '-100123')).rejects.toThrow('could not be sent');
  });

  it('stops the button spinner and tolerates an expired acknowledgement', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"ok":true}'));
    await answerGameSelection('test-only', 'query-123', false);
    expect(JSON.parse(fetch.mock.calls[0][1]?.body as string)).toEqual({
      callback_query_id: 'query-123', text: 'This game menu is no longer available. Send /newgame to choose a game.',
    });
    fetch.mockRejectedValue(new Error('unavailable'));
    await expect(answerGameSelection('test-only', 'query-123', true)).resolves.toBeUndefined();
  });
});
