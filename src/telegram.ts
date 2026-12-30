import { GAME_CATALOG, type GameCommand } from './games';

const TG_API = 'https://api.telegram.org';

/**
 * Post a plain-text message to a Telegram chat.
 * Fire-and-forget — errors are swallowed (notifications are non-critical).
 */
export async function sendMessage(token: string, chatId: string, text: string): Promise<void> {
  try {
    await fetch(`${TG_API}/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' }),
    });
  } catch {
    // swallow — never block game flow on a failed notification
  }
}

/** Escapes text for Telegram's HTML parse mode. */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Check if a Telegram user is a member of a chat.
 * Returns false on any error (fail-safe: unknown = non-member).
 */
export async function isChatMember(
  token: string,
  chatId: string,
  userId: number,
): Promise<boolean> {
  try {
    const res = await fetch(`${TG_API}/bot${token}/getChatMember`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, user_id: userId }),
    });
    if (!res.ok) return false;
    const data = await res.json<{ ok: boolean; result?: { status: string } }>();
    if (!data.ok || !data.result) return false;
    return ['member', 'administrator', 'creator'].includes(data.result.status);
  } catch {
    return false;
  }
}

/** Asks the Bot API a question. Null when Telegram refuses or cannot be reached. */
async function askTelegram<T>(token: string, method: string, params: Record<string, unknown>): Promise<T | null> {
  try {
    const res = await fetch(`${TG_API}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    if (!res.ok) return null;
    const data = await res.json<{ ok: boolean; result?: T }>();
    return data.ok ? data.result ?? null : null;
  } catch {
    return null;
  }
}

/** A group's name, from Telegram itself. Null when the bot is not in that group. */
export async function getGroupName(token: string, chatId: string): Promise<string | null> {
  const chat = await askTelegram<{ title?: string }>(token, 'getChat', { chat_id: chatId });
  return chat && (chat.title || 'Group');
}

/** What to call someone in a group, from Telegram itself. Null when they are not known to be in it. */
export async function getMemberName(token: string, chatId: string, userId: number): Promise<string | null> {
  const member = await askTelegram<{ status: string; is_member?: boolean; user?: { username?: string; first_name?: string } }>(
    token, 'getChatMember', { chat_id: chatId, user_id: userId });
  const present = !!member && (['member', 'administrator', 'creator'].includes(member.status) || member.is_member === true);
  if (!present || !member.user) return null;
  return member.user.username ? `@${member.user.username}` : member.user.first_name ?? null;
}

/** Commands the bot handles, after aliases are resolved. */
export type CommandName = GameCommand | 'newgame' | 'leaderboard' | 'help';

/** What people can type (lowercase letters, digits, underscores — Telegram's rules). */
const ALIASES: Record<string, CommandName> = {
  newgame: 'newgame', // choose a game; direct game commands remain shortcuts
  newbridge: 'newbridge',
  newregicide: 'newregicide',
  newregicidegame: 'newregicide',
  newtaidi: 'newtaidi',
  newtaidigame: 'newtaidi',
  newconnect4: 'newconnect4',
  newconnect4game: 'newconnect4',
  newmahjong: 'newmahjong',
  newmahjonggame: 'newmahjong',
  newsixnimmt: 'newsixnimmt',
  newwordagents: 'newwordagents',
  newwordagentsgame: 'newwordagents',
  newomok: 'newomok',
  newomokgame: 'newomok',
  newflip7: 'newflip7',
  newflip7game: 'newflip7',
  newslowleak: 'newslowleak',
  newslowleakgame: 'newslowleak',
  leaderboard: 'leaderboard',
  help: 'help',
  start: 'help',
};

/**
 * The "/" menu Telegram shows in groups — registered from code, no BotFather step needed.
 * Individual game commands remain available as typed shortcuts.
 */
export const BOT_COMMANDS: { command: string; description: string }[] = [
  { command: 'newgame', description: 'Choose a game to start with your group' },
  { command: 'leaderboard', description: "This group's game leaderboards" },
  { command: 'help', description: 'funCentral games and commands' },
];

/** Sets the bot's command menu for group chats. Fire-and-forget like sendMessage. */
export async function setBotCommands(token: string): Promise<boolean> {
  try {
    const res = await fetch(`${TG_API}/bot${token}/setMyCommands`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ commands: BOT_COMMANDS, scope: { type: 'all_group_chats' } }),
    });
    const body = await res.json<{ ok?: boolean }>().catch(() => null);
    return res.ok && body?.ok === true;
  } catch {
    return false;
  }
}

/** Sends a reusable game chooser without changing shared gameplay notifications. */
export async function sendGameMenu(token: string, chatId: string): Promise<void> {
  const res = await fetch(`${TG_API}/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text: '🎪 <b>funCentral</b>\nWhich game would you like to start?',
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: GAME_CATALOG.map((game) => [{
        text: `${game.emoji} ${game.name} (${game.players})`,
        callback_data: `newgame:${game.id}`,
      }]) },
    }),
  });
  const body = await res.json<{ ok?: boolean }>().catch(() => null);
  if (!res.ok || body?.ok !== true) throw new Error('Telegram game menu could not be sent');
}

/** Always stop Telegram's button spinner, including unsupported/stale selections. */
export async function answerGameSelection(token: string, queryId: string, accepted: boolean): Promise<void> {
  try {
    await fetch(`${TG_API}/bot${token}/answerCallbackQuery`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        callback_query_id: queryId,
        ...(accepted ? {} : { text: 'This game menu is no longer available. Send /newgame to choose a game.' }),
      }),
    });
  } catch {
    // An expired acknowledgement must not prevent a valid game from starting.
  }
}

/**
 * What an update asks for. The names in it are left out, so that even a forged update sent with
 * a leaked webhook secret cannot choose what the bot says. See getGroupName and getMemberName.
 */
export interface TelegramCommand {
  command: CommandName;
  mahjongProfile?: 'hk';
  chatId: string;
  fromUserId: number;
}

export interface GameSelection {
  callbackQueryId: string;
  command: TelegramCommand | null;
}

/**
 * Telegram ids are integers: negative for groups, positive for people. Anything else is not a real
 * group update, and must not reach storage, a page or someone's private chat.
 */
const isChatId = (id: unknown): id is number => Number.isSafeInteger(id) && (id as number) < 0;
const isUserId = (id: unknown): id is number => Number.isSafeInteger(id) && (id as number) > 0;

/** Only catalogued callback data in group messages may create a room. */
export function parseGameSelection(body: unknown): GameSelection | null {
  const callback = (body as { callback_query?: {
    id?: unknown; data?: unknown;
    message?: { chat?: { id?: unknown; type?: unknown } };
    from?: { id?: unknown };
  } } | null)?.callback_query;
  if (!callback || typeof callback.id !== 'string' || !callback.id.trim()) return null;
  const selection: GameSelection = { callbackQueryId: callback.id, command: null };
  const game = GAME_CATALOG.find((entry) => callback.data === `newgame:${entry.id}`);
  const chat = callback.message?.chat;
  const from = callback.from;
  if (!game || !chat || !['group', 'supergroup'].includes(String(chat.type)) ||
      !isChatId(chat.id) || !isUserId(from?.id)) return selection;
  selection.command = {
    command: game.telegramCommand,
    chatId: String(chat.id),
    fromUserId: from.id,
  };
  return selection;
}

/**
 * Parse a Telegram Update payload.
 * Returns null for non-group messages, non-commands, or unsupported commands.
 */
export function parseUpdate(body: unknown): TelegramCommand | null {
  try {
    const update = body as {
      message?: {
        chat?: { id: number; type: string };
        from?: { id: number };
        text?: string;
      };
    };
    const msg = update?.message;
    if (!msg) return null;

    const chat = msg.chat;
    if (!chat || !['group', 'supergroup'].includes(chat.type) || !isChatId(chat.id)) return null;

    const text = msg.text?.trim() ?? '';
    if (!text.startsWith('/')) return null;

    // Strip bot mention: /newgame@BotName → newgame
    const cmdRaw = text.split(/\s/)[0].split('@')[0].slice(1).toLowerCase();
    const command = Object.prototype.hasOwnProperty.call(ALIASES, cmdRaw) ? ALIASES[cmdRaw] : null;
    if (!command) return null;

    const from = msg.from;
    if (!from || !isUserId(from.id)) return null;

    const mahjongHK = command === 'newmahjong' && /^\S+\s+hk$/i.test(text);
    return {
      command,
      ...(mahjongHK ? { mahjongProfile: 'hk' as const } : {}),
      chatId: String(chat.id),
      fromUserId: from.id,
    };
  } catch {
    return null;
  }
}
