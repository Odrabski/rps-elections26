import {
  BATTLE_SEQUENCE_MS,
  CLASH_REVEAL_DELAY_MS,
  KING_CAPTURE_SEQUENCE_MS,
  SETUP_INTRO_MS,
  SETUP_SECONDS,
  TRAP_SEQUENCE_MS,
  TURN_SECONDS,
} from 'shared';
import type {
  BotDifficulty,
  ClientMessage,
  GameEvent,
  GamePhase,
  GameState,
  Position,
  ServerMessage,
  Team,
} from 'shared';
import { generateToken } from '../util/idgen.js';
import {
  autoFinalizeTeam,
  createInitialSetupData,
  initializeTeamPieces,
  markReady,
  placeSpecial,
  resetSpecials,
  shuffleHands,
  type TeamSetupData,
} from '../game/setup.js';
import { findRandomLegalMove, legalMovesFor, validateMove } from '../game/movement.js';
import { applyMove, revealEveryone } from '../game/combat.js';
import {
  autoFillTiePicks,
  startTieBreak,
  submitTiePick,
  tryResolveTieBreak,
  TIE_BREAK_FIRST_WINDOW_MS,
  TIE_BREAK_REPEAT_WINDOW_MS,
} from '../game/tiebreak.js';
import { chooseBotMove, chooseBotTiePick } from '../game/bot.js';
import { recordGameEnded, recordGameStarted } from '../stats/counters.js';
import { toClientView } from '../game/view.js';

/** The slice of a WebSocket a room needs. Both `ws` (Node) and Cloudflare's WebSocket fit it, so
 *  the same Room runs on either host. */
export interface PlayerSocket {
  readonly readyState: number;
  send(data: string): void;
}
/** WHATWG WebSocket.OPEN — the same value on every implementation. */
const SOCKET_OPEN = 1;

interface PlayerSlot {
  team: Team;
  token: string;
  socket: PlayerSocket | null;
  isBot?: boolean;
}

const OTHER_TEAM: Record<Team, Team> = { red: 'blue', blue: 'red' };

/** Randomized "thinking" delay before a bot acts — purely for pacing, so its moves don't feel
 * instant/robotic. Well under TURN_SECONDS (20s), so it always beats the human turn timer. */
const BOT_MIN_DELAY_MS = 900;
const BOT_MAX_DELAY_MS = 1800;
function botThinkingDelay(): number {
  return BOT_MIN_DELAY_MS + Math.random() * (BOT_MAX_DELAY_MS - BOT_MIN_DELAY_MS);
}

export class Room {
  readonly code: string;
  state: GameState;
  private setupData: Record<Team, TeamSetupData>;
  private players: Record<Team, PlayerSlot>;
  private setupTimer: ReturnType<typeof setTimeout> | null = null;
  private turnTimer: ReturnType<typeof setTimeout> | null = null;
  private tieBreakTimer: ReturnType<typeof setTimeout> | null = null;
  /** Bot moves and the post-battle/post-trap resolves used to be fire-and-forget. They're tracked
   * so `destroy()` can stop every one of them — an evicted room must not keep waking up. */
  private botTimer: ReturnType<typeof setTimeout> | null = null;
  private resolveTimer: ReturnType<typeof setTimeout> | null = null;
  private bot: { team: Team; difficulty: BotDifficulty } | null = null;
  private destroyed = false;
  /** The last phase counted for stats, and when play began — see `countPhase` below. */
  private countedPhase: GamePhase | null = null;
  private playingSince: number | null = null;

  constructor(code: string) {
    this.code = code;
    this.state = freshState(code);
    this.setupData = { red: createInitialSetupData(), blue: createInitialSetupData() };
    this.players = {
      red: { team: 'red', token: generateToken(), socket: null },
      blue: { team: 'blue', token: generateToken(), socket: null },
    };
  }

  get isFull(): boolean {
    return this.players.red.socket !== null && this.players.blue.socket !== null;
  }

  /**
   * Assigns the next open seat to a newly-connecting socket. `preferredTeam` (the room's host
   * choosing their side before the code is shared) is honored when that seat is still open;
   * otherwise falls back to a random pick among whatever's left, same as a plain joiner.
   */
  addPlayer(socket: PlayerSocket, preferredTeam?: Team): PlayerSlot | null {
    const openTeams = (['red', 'blue'] as Team[]).filter((t) => this.players[t].socket === null && !this.players[t].isBot);
    if (openTeams.length === 0) return null;

    const team =
      preferredTeam && openTeams.includes(preferredTeam)
        ? preferredTeam
        : openTeams[Math.floor(Math.random() * openTeams.length)];
    this.players[team].socket = socket;

    if (this.isFull && this.state.phase === 'lobby') this.startSetupPhase();
    return this.players[team];
  }

  findTeamByToken(token: string): Team | null {
    for (const team of ['red', 'blue'] as Team[]) {
      if (this.players[team].token === token) return team;
    }
    return null;
  }

  reattach(team: Team, socket: PlayerSocket): void {
    this.players[team].socket = socket;
  }

  /**
   * `socket` is the connection whose 'close' fired. A player who reconnects fast enough can have
   * the *new* socket already in the seat by the time the old one's close event lands — clearing
   * the seat then would silently cut off the very connection that just replaced it, so a close
   * from a socket that no longer holds the seat is ignored.
   */
  detach(team: Team, socket?: PlayerSocket): void {
    if (socket && this.players[team].socket !== socket) return;
    this.players[team].socket = null;
    this.sendTo(OTHER_TEAM[team], { type: 'opponent-disconnected' });
    // A pending rematch offer can't be left standing once either side is gone — the game-over
    // screen's "לך הביתה" is just this same socket close, not a distinct message, so this is the
    // only place that ever learns the offer needs cancelling. Broadcast (not sendTo) even though
    // only one seat can still be listening: the departing side's own socket is already null, so
    // sendTo would no-op for them anyway, and broadcast is what actually updates state.rematchOffer
    // for whoever's left.
    if (this.state.rematchOffer !== null) {
      this.state.rematchOffer = null;
      this.broadcast();
    }
  }

  /**
   * Both sides are told, not just the one already sitting there: the player who *just* joined
   * needs to know their opponent is present too, or their client sits under a permanent
   * "opponent disconnected" banner for the whole game.
   */
  notifyBothConnected(justJoinedTeam: Team): void {
    this.sendTo(OTHER_TEAM[justJoinedTeam], { type: 'opponent-connected' });
    if (this.players[OTHER_TEAM[justJoinedTeam]].socket || this.players[OTHER_TEAM[justJoinedTeam]].isBot) {
      this.sendTo(justJoinedTeam, { type: 'opponent-connected' });
    }
  }

  /**
   * Fills the other seat with a bot instead of waiting for a second human to join. Marks the
   * slot so `addPlayer` never seats a stray human into it, tells the human side "opponent
   * connected" (there's no real socket to ever emit that on its own), and starts setup directly
   * — `isFull` is gated on both sockets being non-null, which a bot's (permanently null) socket
   * would never satisfy.
   */
  setBot(team: Team, difficulty: BotDifficulty): void {
    this.players[team].isBot = true;
    this.bot = { team, difficulty };
    this.notifyBothConnected(team);
    if (this.state.phase === 'lobby') this.startSetupPhase();
  }

  // ─── Setup phase ──────────────────────────────────────────────────────

  private startSetupPhase(): void {
    this.state.phase = 'setup';
    for (const team of ['red', 'blue'] as Team[]) {
      initializeTeamPieces(this.state, team);
    }
    // Pushed back by SETUP_INTRO_MS on top of the usual window: the client plays a one-time
    // "soldiers march onto the board" intro before the setup screen is interactive at all (board
    // locked, no tile taps land — see SetupScreen.tsx), so the countdown shouldn't burn any of the
    // player's actual think time on an animation they couldn't have acted on regardless.
    this.state.setupDeadline = Date.now() + SETUP_INTRO_MS + SETUP_SECONDS * 1000;
    this.setupTimer = setTimeout(() => this.forceFinalizeSetup(), SETUP_INTRO_MS + SETUP_SECONDS * 1000);
    // A bot is instantly "ready" — random king/trap placement and hand shuffle carry no
    // strategic signal the opponent could ever see, so there's nothing for difficulty to change
    // here. Play only actually begins once the human also readies up.
    if (this.bot) autoFinalizeTeam(this.state, this.setupData, this.bot.team);
    this.broadcast();
  }

  private forceFinalizeSetup(): void {
    for (const team of ['red', 'blue'] as Team[]) {
      autoFinalizeTeam(this.state, this.setupData, team);
    }
    this.beginPlayIfBothReady();
    this.broadcast();
  }

  private beginPlayIfBothReady(): void {
    if (this.state.phase === 'setup' && this.state.readiness.red && this.state.readiness.blue) {
      if (this.setupTimer) clearTimeout(this.setupTimer);
      this.setupTimer = null;
      this.state.phase = 'playing';
      this.state.turn = Math.random() < 0.5 ? 'red' : 'blue';
      this.startTurnTimer();
      this.scheduleBotTurnIfNeeded();
    }
  }

  // ─── Bot ──────────────────────────────────────────────────────────────

  private scheduleBotTurnIfNeeded(): void {
    if (this.destroyed) return;
    if (!this.bot || this.state.phase !== 'playing' || this.state.tieBreak) return;
    if (this.state.turn !== this.bot.team) return;
    this.botTimer = setTimeout(() => this.performBotMove(), botThinkingDelay());
  }

  private performBotMove(): void {
    if (!this.bot || this.state.phase !== 'playing' || this.state.tieBreak) return;
    if (this.state.turn !== this.bot.team) return; // stale timer from a since-resolved turn

    const move = chooseBotMove(this.state, this.bot.team, this.bot.difficulty);
    if (move) {
      this.performMove(move.pieceId, move.to);
    } else {
      // No legal move at all (fully boxed in) — mirrors handleTurnTimeout's own fallback.
      this.clearTurnTimer();
      this.state.turn = OTHER_TEAM[this.state.turn];
      this.startTurnTimer();
      this.scheduleBotTurnIfNeeded();
    }
    this.broadcast();
  }

  private scheduleBotTiePickIfNeeded(): void {
    if (!this.bot || !this.state.tieBreak) return;
    if (this.state.tieBreak.picks[this.bot.team] !== null) return;
    const attacker = this.state.pieces[this.state.tieBreak.attackerId];
    const defender = this.state.pieces[this.state.tieBreak.defenderId];
    if (attacker.team !== this.bot.team && defender.team !== this.bot.team) return;
    this.botTimer = setTimeout(() => this.performBotTiePick(), botThinkingDelay());
  }

  private performBotTiePick(): void {
    if (!this.bot || !this.state.tieBreak) return;
    if (this.state.tieBreak.picks[this.bot.team] !== null) return; // e.g. auto-fill beat us to it

    const hand = chooseBotTiePick(this.state, this.bot.team, this.bot.difficulty);
    // Reads the round off live state rather than closing over one: the timer that schedules this
    // is set when a round starts, and a repeat can roll the round over before it fires.
    const err = submitTiePick(this.state, this.bot.team, hand, this.state.tieBreak.round);
    if (err) return;
    this.resolveTieBreakIfReady();
    this.broadcast();
  }

  // ─── Turn timer ───────────────────────────────────────────────────────

  private startTurnTimer(): void {
    if (this.destroyed) return;
    this.clearTurnTimer();
    this.state.turnDeadline = Date.now() + TURN_SECONDS * 1000;
    this.turnTimer = setTimeout(() => this.handleTurnTimeout(), TURN_SECONDS * 1000);
  }

  private clearTurnTimer(): void {
    if (this.turnTimer) clearTimeout(this.turnTimer);
    this.turnTimer = null;
    this.state.turnDeadline = null;
  }

  private handleTurnTimeout(): void {
    if (this.state.phase !== 'playing' || this.state.tieBreak || !this.state.turn) return;
    const move = findRandomLegalMove(this.state, this.state.turn);
    if (move) {
      this.performMove(move.pieceId, move.to);
    } else {
      // No legal move at all (fully boxed in) — just pass the turn.
      this.clearTurnTimer();
      this.state.turn = OTHER_TEAM[this.state.turn];
      this.startTurnTimer();
    }
    this.broadcast();
  }

  private performMove(pieceId: string, to: Position): void {
    const piece = this.state.pieces[pieceId];
    this.state.lastMove = { team: piece.team, position: to };
    const event = applyMove(this.state, piece, to);
    this.state.lastEvent = event;
    this.applyLastMoveOverride(event);
    this.afterMoveResolved(event);
  }

  /**
   * A move's destination tile is normally credited to whoever moved there — but if combat then
   * hands the tile to the other side instead (the defender wins a battle, or a trap claims the
   * attacker), the highlight should follow the tile's actual new owner, not the mover.
   */
  private applyLastMoveOverride(event: GameEvent | null): void {
    const position = this.state.lastMove?.position;
    if (!position) return;
    if (event?.type === 'battle' && event.outcome === 'defender-wins') {
      this.state.lastMove = { team: this.state.pieces[event.defenderId].team, position };
    } else if (event?.type === 'trap-triggered') {
      this.state.lastMove = { team: this.state.pieces[event.trapId].team, position };
    }
  }

  /** Common continuation after any move resolves, whether player-initiated or timeout-driven. */
  /**
   * @param cloudAlreadyUp The battle is the one settling a tie-break, so its clash cloud has been
   * on the board since the tie started. The client skips straight to the fight in that case (see
   * GameBoard's `clashEventRef` branch) instead of replaying the jump-into-the-cloud beat, so the
   * lock has to be shorter by exactly that beat or the board sits dead after every tie-break.
   */
  private afterMoveResolved(event: GameEvent | null, cloudAlreadyUp = false): void {
    if (event?.type === 'tie-break-started') {
      startTieBreak(this.state, event.attackerId, event.defenderId);
      this.clearTurnTimer();
      this.scheduleTieBreakTimeout(true);
      this.scheduleBotTiePickIfNeeded();
      return;
    }
    this.clearTurnTimer();

    if (event?.type === 'king-captured') {
      // The capture is already decided (combat.ts set the winner and took the king off the board),
      // but the phase is held at 'playing' so the winning soldier's jump onto the tile plays out
      // on both clients first. `resolvingUntil` locks the board for exactly that window, the same
      // way it does for a battle.
      this.state.resolvingUntil = Date.now() + KING_CAPTURE_SEQUENCE_MS;
      if (this.resolveTimer) clearTimeout(this.resolveTimer);
      this.resolveTimer = setTimeout(() => {
        if (this.destroyed || this.state.phase !== 'playing') return;
        this.state.resolvingUntil = null;
        this.state.phase = 'gameover';
        this.broadcast();
      }, KING_CAPTURE_SEQUENCE_MS);
      return;
    }

    if (this.state.phase !== 'playing') return;

    this.state.turn = OTHER_TEAM[this.state.turn as Team];

    // A battle or a trap has a cinematic to play out before anything else happens. Crucially the
    // "no legal moves" check is deferred into that timer rather than run here: when the fight that
    // just resolved was the one that emptied a side's board, running it now ends the game in the
    // same broadcast as the move, and the result screen replaces the board before the fight the
    // player is waiting on has played at all.
    const cinematicMs =
      event?.type === 'battle'
        ? BATTLE_SEQUENCE_MS - (cloudAlreadyUp ? CLASH_REVEAL_DELAY_MS : 0)
        : event?.type === 'trap-triggered'
          ? TRAP_SEQUENCE_MS
          : 0;

    if (cinematicMs > 0) {
      // The next turn's clock only starts once the cinematic + board resolve has finished playing
      // on both clients — otherwise it'd be ticking down while the outcome is still animating in.
      // `resolvingUntil` makes that same window authoritative: no move is accepted from anyone
      // until it has actually finished. For a trap that matters even though the tile is never
      // actually vacated — the trap survives being sprung — because the client draws a hole there
      // for most of the sequence, and a move accepted into that window would leave the client's
      // position-keyed override painting the wrong piece on the tile.
      this.state.resolvingUntil = Date.now() + cinematicMs;
      if (this.resolveTimer) clearTimeout(this.resolveTimer);
      this.resolveTimer = setTimeout(() => {
        if (this.destroyed || this.state.phase !== 'playing') return;
        this.state.resolvingUntil = null;
        if (!this.endIfNoLegalMoves()) {
          this.startTurnTimer();
          this.scheduleBotTurnIfNeeded();
        }
        this.broadcast();
      }, cinematicMs);
      return;
    }

    if (this.endIfNoLegalMoves()) return;

    this.startTurnTimer();
    this.scheduleBotTurnIfNeeded();
  }

  /**
   * Ends the game if the side to move has no legal move left. King and Trap never move, so a side
   * with no living soldiers has no move ever again — there's nothing to wait for.
   *
   * Returns whether it ended the game, so callers can skip starting a turn that can't be taken.
   */
  private endIfNoLegalMoves(): boolean {
    if (legalMovesFor(this.state, this.state.turn as Team).length > 0) return false;
    const winner = OTHER_TEAM[this.state.turn as Team];
    this.state.phase = 'gameover';
    this.state.winner = winner;
    this.state.lastEvent = { type: 'no-moves-left', winner };
    revealEveryone(this.state);
    return true;
  }

  // ─── Tie-break ────────────────────────────────────────────────────────

  /** `firstTie` gets the longer window — see TIE_BREAK_FIRST_WINDOW_MS. Kept in step with the
   * deadline the client is counting down to, or the auto-fill fires at the wrong moment. */
  private scheduleTieBreakTimeout(firstTie: boolean): void {
    this.clearTieBreakTimer();
    const window = firstTie ? TIE_BREAK_FIRST_WINDOW_MS : TIE_BREAK_REPEAT_WINDOW_MS;
    this.tieBreakTimer = setTimeout(() => this.handleTieBreakTimeout(), window);
  }

  private clearTieBreakTimer(): void {
    if (this.tieBreakTimer) clearTimeout(this.tieBreakTimer);
    this.tieBreakTimer = null;
  }

  private handleTieBreakTimeout(): void {
    if (!this.state.tieBreak) return;
    autoFillTiePicks(this.state);
    this.resolveTieBreakIfReady();
    this.broadcast();
  }

  private resolveTieBreakIfReady(): void {
    const event = tryResolveTieBreak(this.state);
    if (!event) return; // still waiting on one side
    this.state.lastEvent = event;
    if (event.type === 'tie-break-repeat') {
      // A repeat has its cloud on the board already — no jump beat to wait through.
      this.scheduleTieBreakTimeout(false);
      this.scheduleBotTiePickIfNeeded();
    } else {
      this.applyLastMoveOverride(event);
      this.clearTieBreakTimer();
      this.afterMoveResolved(event, true);
    }
  }

  // ─── Rematch ──────────────────────────────────────────────────────────

  /** True once nobody is attached — a bot seat doesn't count as someone waiting for the game. */
  get isAbandoned(): boolean {
    return (['red', 'blue'] as Team[]).every((t) => this.players[t].socket === null);
  }

  /** Stops every timer and blocks further scheduling. After this the room holds nothing that can
   * wake up on its own, so dropping the reference is enough to free it. */
  destroy(): void {
    this.destroyed = true;
    if (this.setupTimer) clearTimeout(this.setupTimer);
    this.setupTimer = null;
    this.clearTurnTimer();
    this.clearTieBreakTimer();
    if (this.botTimer) clearTimeout(this.botTimer);
    this.botTimer = null;
    if (this.resolveTimer) clearTimeout(this.resolveTimer);
    this.resolveTimer = null;
  }

  private resetForRematch(): void {
    if (this.setupTimer) clearTimeout(this.setupTimer);
    this.setupTimer = null;
    this.clearTurnTimer();
    this.clearTieBreakTimer();
    // The bot and resolve timers outlive the state they were scheduled against, so a rematch has
    // to drop them too — otherwise one fires into the brand-new game.
    if (this.botTimer) clearTimeout(this.botTimer);
    this.botTimer = null;
    if (this.resolveTimer) clearTimeout(this.resolveTimer);
    this.resolveTimer = null;
    this.state = freshState(this.code);
    this.setupData = { red: createInitialSetupData(), blue: createInitialSetupData() };
    // Otherwise the rematch's own 'playing' looks like the phase it is already on, and every game
    // after the first goes uncounted.
    this.countedPhase = null;
    this.playingSince = null;
    this.startSetupPhase();
  }

  // ─── Message dispatch ─────────────────────────────────────────────────

  handleMessage(team: Team, msg: ClientMessage): void {
    switch (msg.type) {
      case 'place-special': {
        const err = placeSpecial(this.state, this.setupData, team, msg.piece, msg.position);
        if (err) return this.sendTo(team, { type: 'error', message: err });
        break;
      }
      case 'shuffle-hands': {
        const err = shuffleHands(this.state, this.setupData, team);
        if (err) return this.sendTo(team, { type: 'error', message: err });
        break;
      }
      case 'reset-specials': {
        const err = resetSpecials(this.state, this.setupData, team);
        if (err) return this.sendTo(team, { type: 'error', message: err });
        break;
      }
      case 'ready': {
        const err = markReady(this.state, this.setupData, team);
        if (err) return this.sendTo(team, { type: 'error', message: err });
        this.beginPlayIfBothReady();
        break;
      }
      case 'move': {
        const err = validateMove(this.state, team, msg.pieceId, msg.to);
        if (err) return this.sendTo(team, { type: 'error', message: err });
        this.performMove(msg.pieceId, msg.to);
        break;
      }
      case 'tie-pick': {
        if (!this.state.tieBreak) return this.sendTo(team, { type: 'error', message: 'no-tie-break' });
        const err = submitTiePick(this.state, team, msg.hand, msg.round);
        if (err) return this.sendTo(team, { type: 'error', message: err });
        this.resolveTieBreakIfReady();
        break;
      }
      case 'resign': {
        // Leaving used to just drop the socket, which left the opponent in a game that never
        // ended — the turn timer kept auto-playing random moves for the empty seat under a
        // permanent disconnect banner. Quitting now actually concludes the game.
        if (this.state.phase !== 'playing' && this.state.phase !== 'setup') return;
        this.clearTurnTimer();
        this.clearTieBreakTimer();
        if (this.setupTimer) clearTimeout(this.setupTimer);
        this.setupTimer = null;
        if (this.botTimer) clearTimeout(this.botTimer);
        this.botTimer = null;
        if (this.resolveTimer) clearTimeout(this.resolveTimer);
        this.resolveTimer = null;
        this.state.resolvingUntil = null;
        this.state.tieBreak = null;
        this.state.phase = 'gameover';
        this.state.winner = OTHER_TEAM[team];
        this.state.lastEvent = { type: 'resigned', winner: OTHER_TEAM[team] };
        revealEveryone(this.state);
        break;
      }
      case 'rematch': {
        if (this.state.phase !== 'gameover') return this.sendTo(team, { type: 'error', message: 'not-game-over' });
        // A bot has nobody to ask — rematches immediately, same as always. Two humans negotiate:
        // the first 'rematch' proposes and waits, the second (from the *other* side) accepts and
        // actually starts it. A repeat from the same side that already offered is a no-op — the
        // button is disabled client-side the moment the offer lands, so this only guards a stale
        // click already in flight.
        if (this.isVsBot) {
          this.resetForRematch();
        } else if (this.state.rematchOffer === null) {
          this.state.rematchOffer = team;
        } else if (this.state.rematchOffer === OTHER_TEAM[team]) {
          this.resetForRematch();
        }
        break;
      }
      default:
        return;
    }
    this.broadcast();
  }

  get isVsBot(): boolean {
    return this.bot !== null;
  }

  /** Seats currently held by a live human socket — the bot's seat never counts. */
  get connectedTeams(): Team[] {
    return (['red', 'blue'] as Team[]).filter((t) => this.players[t].socket !== null);
  }

  /**
   * Counts the two transitions worth counting, exactly once each.
   *
   * Hooked into `broadcast` rather than into the places that set the phase: 'gameover' is reached
   * from three of them (king capture, no legal moves, resignation) and 'playing' from two, whereas
   * every one of those is followed by a broadcast. Watching what actually became true is one site
   * that cannot fall out of step, instead of five that can.
   */
  private countPhase(): void {
    const phase = this.state.phase;
    if (phase === this.countedPhase) return;
    this.countedPhase = phase;

    if (phase === 'playing') {
      this.playingSince = Date.now();
      recordGameStarted(this.isVsBot);
    } else if (phase === 'gameover') {
      const seconds = this.playingSince ? (Date.now() - this.playingSince) / 1000 : 0;
      recordGameEnded(this.state.winner, this.state.lastEvent?.type ?? 'unknown', seconds);
      this.playingSince = null;
    }
  }

  broadcast(): void {
    this.countPhase();
    for (const team of ['red', 'blue'] as Team[]) {
      this.sendTo(team, { type: 'state', view: toClientView(this.state, team) });
    }
  }

  private sendTo(team: Team, message: ServerMessage): void {
    const socket = this.players[team].socket;
    if (socket && socket.readyState === SOCKET_OPEN) {
      socket.send(JSON.stringify(message));
    }
  }
}

function freshState(code: string): GameState {
  return {
    roomCode: code,
    phase: 'lobby',
    pieces: {},
    turn: null,
    setupDeadline: null,
    turnDeadline: null,
    tieBreak: null,
    readiness: { red: false, blue: false },
    winner: null,
    lastEvent: null,
    lastMove: null,
    resolvingUntil: null,
    sprungTrapTiles: [],
    rematchOffer: null,
  };
}
