import { describe, expect, it } from 'vitest';
import type { PlayerSocket } from './Room.js';
import type { ServerMessage } from 'shared';
import { Room } from './Room.js';

/** Just enough of the `ws` surface for Room to talk to — `send` records what it was given rather
 *  than doing anything with it, `readyState`/`OPEN` are what `sendTo` checks before calling send. */
class FakeSocket {
  readyState = 1;
  OPEN = 1;
  received: ServerMessage[] = [];
  send(data: string): void {
    this.received.push(JSON.parse(data) as ServerMessage);
  }
  lastState(): Extract<ServerMessage, { type: 'state' }>['view'] | undefined {
    const states = this.received.filter((m): m is Extract<ServerMessage, { type: 'state' }> => m.type === 'state');
    return states.at(-1)?.view;
  }
}

/** A room with both human seats filled and the game already resigned into 'gameover' — the
 *  simplest way to reach the phase rematch negotiation only runs in, without playing a full match. */
function readyGameOverRoom(): { room: Room; red: FakeSocket; blue: FakeSocket } {
  const room = new Room('TEST');
  const red = new FakeSocket();
  const blue = new FakeSocket();
  room.addPlayer(red as unknown as PlayerSocket, 'red');
  room.addPlayer(blue as unknown as PlayerSocket, 'blue');
  room.handleMessage('red', { type: 'resign' });
  red.received = [];
  blue.received = [];
  return { room, red, blue };
}

describe('Room rematch negotiation (human vs human)', () => {
  it('the first rematch click proposes and waits, without resetting the game', () => {
    const { room, red, blue } = readyGameOverRoom();
    room.handleMessage('blue', { type: 'rematch' });

    expect(room.state.phase).toBe('gameover');
    expect(room.state.rematchOffer).toBe('blue');
    expect(red.lastState()?.rematchOffer).toBe('blue');
    expect(blue.lastState()?.rematchOffer).toBe('blue');
  });

  it('the other side accepting actually starts the rematch', () => {
    const { room, red, blue } = readyGameOverRoom();
    room.handleMessage('blue', { type: 'rematch' });
    room.handleMessage('red', { type: 'rematch' });

    expect(room.state.phase).toBe('setup');
    expect(room.state.rematchOffer).toBeNull();
    expect(red.lastState()?.rematchOffer).toBeNull();
    expect(blue.lastState()?.rematchOffer).toBeNull();
  });

  it('a repeat click from the same side that already offered is a no-op', () => {
    const { room, blue } = readyGameOverRoom();
    room.handleMessage('blue', { type: 'rematch' });
    blue.received = [];
    room.handleMessage('blue', { type: 'rematch' });

    expect(room.state.phase).toBe('gameover');
    expect(room.state.rematchOffer).toBe('blue');
  });

  it('the offering side leaving cancels the offer, and the other side is told', () => {
    const { room, red, blue } = readyGameOverRoom();
    room.handleMessage('blue', { type: 'rematch' });
    red.received = [];

    room.detach('blue', blue as unknown as PlayerSocket);

    expect(room.state.phase).toBe('gameover');
    expect(room.state.rematchOffer).toBeNull();
    expect(red.lastState()?.rematchOffer).toBeNull();
  });

  it('the invited side leaving also cancels a pending offer', () => {
    const { room, red, blue } = readyGameOverRoom();
    room.handleMessage('blue', { type: 'rematch' });
    blue.received = [];

    room.detach('red', red as unknown as PlayerSocket);

    expect(room.state.rematchOffer).toBeNull();
    expect(blue.lastState()?.rematchOffer).toBeNull();
  });

  it('ignores a stale close from a socket that no longer holds the seat', () => {
    const { room } = readyGameOverRoom();
    room.handleMessage('blue', { type: 'rematch' });
    const staleSocket = { readyState: 1, OPEN: 1, send: () => {} } as unknown as PlayerSocket;

    room.detach('red', staleSocket); // 'red's real socket is a different object — ignored

    expect(room.state.rematchOffer).toBe('blue');
  });
});

describe('Room rematch (vs bot)', () => {
  it('resolves immediately — a bot has nobody to ask', () => {
    const room = new Room('BOTROOM');
    const red = new FakeSocket();
    room.addPlayer(red as unknown as PlayerSocket, 'red');
    room.setBot('blue', 'medium');
    room.handleMessage('red', { type: 'resign' });

    room.handleMessage('red', { type: 'rematch' });

    expect(room.state.phase).toBe('setup');
    expect(room.state.rematchOffer).toBeNull();
  });
});
