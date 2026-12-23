import { test, expect } from 'bun:test';
import { Chess } from '../app/assets/engines/libraries/chessjs/chess.js';
import { buildPositionCommand, MAX_POSITION_COMMAND_LENGTH } from '../app/assets/js/instance/positionCommand.js';
import { buildSearchCommand } from '../app/assets/js/instance/searchCommand.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

// The userscript never reports an en passant square or move counters
function userscriptFen(chess, rights) {
    const [placement, turn, castling] = chess.fen().split(' ');

    return `${placement} ${turn} ${rights ?? castling} - 0 1`;
}

function play(moves, start = START) {
    const chess = new Chess(start);
    const history = [{ fen: start }];

    for(const uci of moves) {
        expect(chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] })).toBeTruthy();
        history.push({ fen: userscriptFen(chess) });
    }

    return history;
}

const moveList = command => command.split(' moves ')[1];

test('rebuilds captures, castling and en passant', () => {
    const moves = ['e2e4', 'g8f6', 'e4e5', 'd7d5', 'e5d6', 'e7d6', 'g1f3', 'f8e7', 'f1e2', 'e8g8', 'e1g1'];
    const history = play(moves);

    expect(buildPositionCommand(history.at(-1).fen, history)).toBe(`position fen ${START} moves ${moves.join(' ')}`);
});

test('rebuilds promotions, including under-promotion', () => {
    const start = '7k/P7/8/8/8/8/7p/K7 w - - 0 1';
    const history = play(['a7a8n', 'h2h1q'], start);

    expect(moveList(buildPositionCommand(history.at(-1).fen, history))).toBe('a7a8n h2h1q');
});

test('keeps repetitions', () => {
    const moves = ['g1f3', 'g8f6', 'f3g1', 'f6g8', 'g1f3', 'g8f6', 'f3g1', 'f6g8'];
    const history = play(moves);

    expect(moveList(buildPositionCommand(history.at(-1).fen, history))).toBe(moves.join(' '));
});

test('ignores duplicate deliveries and entries newer than the analyzed position', () => {
    const history = play(['e2e4', 'e7e5', 'g1f3']);
    const withDuplicate = [history[0], history[1], { ...history[1] }, history[2], history[3]];

    expect(moveList(buildPositionCommand(history[2].fen, withDuplicate))).toBe('e2e4 e7e5');
});

test('works when the current position is not in the history yet', () => {
    const history = play(['e2e4', 'e7e5']);

    expect(moveList(buildPositionCommand(history[2].fen, history.slice(0, 2)))).toBe('e2e4 e7e5');
});

test('starts after a gap in the history', () => {
    const history = play(['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5']);
    const gapped = [history[0], history[1], history[3], history[4], history[5]];

    expect(buildPositionCommand(history[5].fen, gapped))
        .toBe(`position fen ${history[3].fen} moves b8c6 f1b5`);
});

test('falls back to the FEN when nothing can be verified', () => {
    const history = play(['e2e4', 'e7e5']);
    const reversed = history[2].fen.replace(' w ', ' b ');

    expect(buildPositionCommand(START, [])).toBe(`position fen ${START}`);
    expect(buildPositionCommand(START, undefined)).toBe(`position fen ${START}`);
    expect(buildPositionCommand(reversed, history)).toBe(`position fen ${reversed}`);
    expect(buildPositionCommand(history[2].fen, [{ fen: 'garbage' }])).toBe(`position fen ${history[2].fen}`);
});

test('does not grant a castling right which the current position denies', () => {
    const history = play(['e2e4', 'e7e5']);
    const current = history[2].fen.replace('KQkq', 'kq');

    expect(buildPositionCommand(current, [history[0], history[1], { fen: current }])).toBe(`position fen ${current}`);
});

test('keeps only the newest moves when the command would be too long', () => {
    const moves = [];
    for(let i = 0; i < 450; i++) moves.push('g1f3', 'g8f6', 'f3g1', 'f6g8');

    const cycle = play(moves.slice(0, 4));
    const history = [cycle[0]];
    for(let i = 0; i < 450; i++) history.push(...cycle.slice(1));

    const command = buildPositionCommand(history.at(-1).fen, history);

    expect(MAX_POSITION_COMMAND_LENGTH).toBe(512);
    expect(command).toContain(' moves ');
    expect(command.length).toBeLessThanOrEqual(512);
    // the newest move is kept
    expect(command.endsWith(' f6g8')).toBe(true);
});

test('search command', () => {
    const base = { nodes: 5000, depth: 18, movetime: 2500, specificMoves: ' searchmoves e2e4' };

    expect(buildSearchCommand({ ...base, externalEngine: true }))
        .toEqual({ command: 'go nodes 5000 movetime 2500 searchmoves e2e4', goalDepth: null, goalNodes: 5000 });
    expect(buildSearchCommand({ ...base, externalEngine: false }).command).toBe('go nodes 5000 searchmoves e2e4');
    expect(buildSearchCommand({ nodes: 0, depth: 18, movetime: 0, externalEngine: true }).command).toBe('go depth 18');
    expect(buildSearchCommand({ nodes: null, depth: 18, movetime: null, externalEngine: true }).command).toBe('go depth 18');
    expect(buildSearchCommand({ nodes: 0, depth: 18, movetime: 900, externalEngine: true }).command).toBe('go depth 18 movetime 900');
});

test('does not invent an en passant capture without the double push before it', () => {
    // exd6 played from a position where d5 has been on the board for longer
    const history = play(['e2e4', 'a7a6', 'e4e5', 'd7d5', 'h2h3', 'a6a5']);
    const forged = 'rnbqkbnr/1pp1pppp/3P4/p7/8/7P/PPPP1PP1/RNBQKBNR b KQkq - 0 1';

    expect(buildPositionCommand(forged, [...history, { fen: forged }])).toBe(`position fen ${forged}`);
});
