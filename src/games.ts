/** Hub game identities and Telegram choices. Keep each game's implementation isolated. */
export const GAME_CATALOG = [
  { id: 'bridge', name: 'Floating Bridge', path: '/bridge/', telegramCommand: 'newbridge', players: '4 players', emoji: '🃏' },
  { id: 'regicide', name: 'Regicide', path: '/regicide/', telegramCommand: 'newregicide', players: 'co-op, 1–4 players', emoji: '♛' },
  { id: 'taidi', name: 'Tai Di', path: '/taidi/', telegramCommand: 'newtaidi', players: '2–4 players', emoji: '🎴' },
  { id: 'connect4', name: 'Connect 4', path: '/connect4/', telegramCommand: 'newconnect4', players: '2 players', emoji: '🔴' },
  { id: 'omok', name: 'Omok', path: '/omok/', telegramCommand: 'newomok', players: '2 players', emoji: '⚫' },
  { id: 'mahjong', name: 'Singapore Mahjong', path: '/mahjong/', telegramCommand: 'newmahjong', players: '4 players', emoji: '🀄' },
  { id: 'sixnimmt', name: '6 nimmt!', path: '/sixnimmt/', telegramCommand: 'newsixnimmt', players: '2–10 players', emoji: '🐂' },
  { id: 'wordagents', name: 'Word Agents', path: '/wordagents/', telegramCommand: 'newwordagents', players: '4–12 players', emoji: '🕵️' },
  { id: 'flip7', name: 'Flip 7', path: '/flip7/', telegramCommand: 'newflip7', players: '3–12 players', emoji: '🎲' },
  { id: 'slowleak', name: 'Slow Leak', path: '/slowleak/', telegramCommand: 'newslowleak', players: '3–10 players', emoji: '💧' },
] as const;

export type GameId = typeof GAME_CATALOG[number]['id'];
export type GameCommand = typeof GAME_CATALOG[number]['telegramCommand'];
