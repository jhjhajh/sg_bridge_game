// The real Bridge room in local workerd/SQLite: creating never replaces a live room, unused
// rooms are cleaned up, group invites need someone in the room, and names are escaped in
// bot posts. Outbound Bot API calls are captured; nothing reaches Telegram.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connect, createBridgeHarness, readRoom, waitFor, writeRoom } from './bridge-persistence-harness';

let harness: Awaited<ReturnType<typeof createBridgeHarness>>;
beforeAll(async () => { harness = await createBridgeHarness(); }, 60_000);
afterAll(async () => { await harness?.stop(); });

type Room = Awaited<ReturnType<typeof harness.room>>;
const GROUP = '-100';
const create = (room: Room, roomCode: string, groupId: string | null = null) => room.fetch('https://room.test/create', {
  method: 'POST', body: JSON.stringify({ roomCode, groupId, groupName: groupId && 'Test group', origin: 'https://funcentral.test' }),
});
const invite = async (room: Room, playerId: string) => {
  const response = await room.fetch('https://room.test/send-group-invite', { method: 'POST', body: JSON.stringify({ origin: 'https://funcentral.test', playerId }) });
  return { status: response.status, body: await response.json() as { ok?: boolean; error?: string } };
};
async function join(room: Room, playerId: string, name: string, joinAs?: 'spectator') {
  const ws = await connect(room, playerId);
  ws.send(JSON.stringify({ type: 'join', name, joinAs }));
  await waitFor(() => readRoom(room), ({ state }) => [...state.players, ...state.spectators].some((p: { id: string }) => p.id === playerId));
  return ws;
}
const postsWith = (text: string) => waitFor(async () => harness.telegram.filter((m) => m.text.includes(text)), (found) => found.length > 0);

describe('Bridge room creation', () => {
  it('refuses a code that is already in use and leaves that room alone', async () => {
    const room = await harness.room('TAKEN');
    expect((await create(room, 'TAKEN')).status).toBe(200);
    const ws = await join(room, 'tg_101', 'Ann');
    const before = (await readRoom(room)).state;
    expect((await create(room, 'TAKEN', GROUP)).status).toBe(409);
    expect((await readRoom(room)).state).toEqual(before);
    ws.close();
  });

  it.each([[null, 30], [GROUP, 24 * 60]] as const)('books the cleanup of a room nobody opens (group %s)', async (groupId, minutes) => {
    const room = await harness.room(`UNUSED${groupId}`);
    const start = Date.now();
    await create(room, 'UNUSED', groupId);
    const { alarm } = await readRoom(room);
    expect(alarm! - start).toBeGreaterThanOrEqual(minutes * 60_000);
    expect(alarm! - start).toBeLessThan(minutes * 60_000 + 10_000);
    await room.fetch('https://room.test/__retry'); // runs the room alarm
    expect((await readRoom(room)).state).toBeUndefined();
    expect((await create(room, 'UNUSED', groupId)).status).toBe(200); // the code is free again
  });

  it('drops that timer once someone opens the room, so leaving still allows the usual five minutes', async () => {
    const room = await harness.room('OPEN');
    await create(room, 'OPEN');
    const ws = await join(room, 'tg_101', 'Ann');
    expect((await readRoom(room)).alarm).toBeNull();
    await room.fetch('https://room.test/__retry'); // no alarm removes a room with a player in it
    expect((await readRoom(room)).state.players).toHaveLength(1);
    const left = Date.now();
    ws.close(1000);
    const { alarm } = await waitFor(() => readRoom(room), (r) => r.alarm !== null);
    expect(alarm! - left).toBeGreaterThanOrEqual(5 * 60_000);
    expect(alarm! - left).toBeLessThan(5 * 60_000 + 10_000);
  });
});

describe('Bridge group invites', () => {
  it('only lets someone in the room invite the group, once per cooldown', async () => {
    const room = await harness.room('INVITE');
    await create(room, 'INVITE', GROUP);
    const player = await join(room, 'tg_102', 'Ben');
    harness.telegram.length = 0;
    expect((await invite(room, 'tg_105')).status).toBe(403);
    expect(harness.telegram).toEqual([]);

    expect(await invite(room, 'tg_102')).toEqual({ status: 200, body: { ok: true } });
    expect(await postsWith('Join the game')).toEqual([expect.objectContaining({ chat_id: GROUP, text: '🃏 Join the game → https://funcentral.test/bridge/#INVITE' })]);
    const again = await invite(room, 'tg_102');
    expect(again.status).toBe(429);
    expect(again.body.error).toMatch(/^The group was just invited\. Please wait (30|29|28|27)s\.$/);

    // A spectator counts as being in the room; the cooldown is shared and then expires.
    const spectator = await join(room, 'tg_103', 'Cat', 'spectator');
    expect((await invite(room, 'tg_103')).status).toBe(429);
    await writeRoom(room, { groupInviteAt: Date.now() - 30_001 });
    expect((await invite(room, 'tg_103')).status).toBe(200);
    player.close(); spectator.close();
  });

  it('answers clearly when the room is unknown or not linked', async () => {
    const missing = await harness.room('MISSING');
    expect((await invite(missing, 'tg_101')).status).toBe(404);
    const unlinked = await harness.room('UNLINKED');
    await create(unlinked, 'UNLINKED');
    expect((await invite(unlinked, 'tg_101')).status).toBe(404);
  });
});

describe('Bridge names in Telegram posts', () => {
  it('escapes them when joining, starting, bidding, pinging and being replaced', async () => {
    const room = await harness.room('NAMES');
    await create(room, 'NAMES', GROUP);
    harness.telegram.length = 0;
    const names: Record<string, string> = { tg_101: 'A<b>nn', tg_102: 'B&n', tg_103: '<i>Cat', tg_104: 'Dan>' };
    const sockets: Record<string, Awaited<ReturnType<typeof join>>> = {};
    for (const [id, name] of Object.entries(names)) sockets[id] = await join(room, id, name);
    expect((await postsWith('joined the lobby! (4/4)'))[0].text)
      .toContain('👤 <b>Dan&gt;</b> joined the lobby! (4/4)\nPlayers: A&lt;b&gt;nn, B&amp;n, &lt;i&gt;Cat, Dan&gt;');

    sockets.tg_101.send(JSON.stringify({ type: 'pingPlayer', seat: 2 }));
    expect((await postsWith('being pinged'))[0].text).toContain('>&lt;i&gt;Cat</a>');

    // Start straight away instead of waiting out the five-second countdown.
    const { state } = await readRoom(room);
    await writeRoom(room, { state: { ...state, gameStartAt: Date.now() - 1 } });
    await room.fetch('https://room.test/__retry');
    const started = (await postsWith('Game started!'))[0].text;
    for (const name of ['A&lt;b&gt;nn', 'B&amp;n', '&lt;i&gt;Cat', 'Dan&gt;']) expect(started).toContain(name);

    const bidding = (await waitFor(() => readRoom(room), (r) => r.state.phase === 'bidding')).state;
    const bidder = bidding.players[bidding.turn];
    sockets[bidder.id].send(JSON.stringify({ type: 'bid', bidNum: 34 }));
    expect((await postsWith('🔨'))[0].text).toBe(`🔨 ${names[bidder.id].replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')} bid 7 🚫`);

    const partner = (await waitFor(() => readRoom(room), (r) => r.state.phase === 'partner')).state;
    const away = partner.players.find((p: { id: string }) => p.id === 'tg_103');
    away.connected = false;
    await writeRoom(room, { state: { ...partner, disconnectTimers: { [away.seat]: Date.now() - 90_001 } } });
    await room.fetch('https://room.test/__retry');
    expect((await postsWith('you were away'))[0].text).toContain('>&lt;i&gt;Cat</a>');
    for (const ws of Object.values(sockets)) ws.close();
  });
});
