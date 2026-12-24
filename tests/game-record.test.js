import { test, expect } from 'bun:test';
import { Chess } from '../app/assets/engines/libraries/chessjs/chess.js';
import { createGameRecord, toEval } from '../app/assets/js/instance/gameRecord.js';
import { buildReviewLink } from '../app/assets/js/gui/reviewPanel.js';

// Board positions after each move, the way the site shows them
function fens(moves) {
    const chess = new Chess();

    return [chess.fen(), ...moves.split(' ').map(move => (chess.move(move), chess.fen()))];
}

const recorded = positions => {
    const record = createGameRecord();
    positions.forEach(fen => record.add(fen));

    return record;
};

const moveText = pgn => pgn.split(/\r?\n\r?\n/).at(-1).replace(/\s+/g, ' ');

test('a game is turned into PGN, with castling, en passant and promotion', () => {
    const moves = 'e4 a6 e5 d5 exd6 Nf6 dxc7 g6 Nf3 Bg7 Be2 O-O cxb8=Q';
    const record = recorded(fens(moves));
    const replay = new Chess();

    expect(replay.load_pgn(record.pgn({ playerColor: 'w' }))).toBe(true);
    expect(replay.history().join(' ')).toBe(moves);
});

test('two moves in one update are both recorded', () => {
    const all = fens('e4 e5 Nf3 Nc6');
    const record = recorded([all[0], all[2], all[4]]);

    expect(moveText(record.pgn())).toBe('1. e4 e5 2. Nf3 Nc6 *');
});

test('looking back at earlier moves changes nothing', () => {
    const all = fens('e4 e5 Nf3 Nc6 Bb5 a6');
    const record = recorded(all);

    [all[1], all[0], all[3], all[6]].forEach(fen => record.add(fen));

    expect(record.game().positions.length).toBe(7);
});

test('a takeback replaces the move, a later side line does not replace the game', () => {
    const record = recorded(fens('e4 e5 Nf3'));
    const takeback = fens('e4 e5 Nc3');

    record.add(takeback[2]);
    record.add(takeback[3]);
    expect(moveText(record.pgn())).toBe('1. e4 e5 2. Nc3 *');

    record.add(fens('e4 e5 Nc3 Nc6 d3')[5]);
    record.add(fens('d4')[1]);
    expect(moveText(record.pgn())).not.toContain('d4');
});

test('the finished game stays reviewable until the next one has a move', () => {
    const record = recorded(fens('f3 e5 g4 Qh4#'));

    record.newGame();
    record.add(fens('e4')[0]);

    expect(record.game().isPrevious).toBe(true);
    expect(record.pgn()).toContain('[Result "0-1"]');

    record.add(fens('e4')[1]);
    expect(record.game().isPrevious).toBe(false);
    expect(moveText(record.pgn())).toBe('1. e4 *');
});

test('scores are stored from the side of White', () => {
    const all = fens('e4');
    const record = recorded(all);

    record.setEval(all[1], { cp: '50' });

    expect(record.game().positions[1].eval.text).toBe('-0.50');
    expect(toEval({ mate: '2' }, 'b')).toEqual({ chance: 0, text: '-M2' });
});

test('the review link holds the compressed PGN', async () => {
    const pgn = recorded(fens('e4 e5')).pgn();
    const link = new URL(await buildReviewLink(pgn, 'b'));
    const [, token] = link.hash.match(/z=([\w-]+)&u=black$/);
    const bytes = Uint8Array.from(atob(token.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));

    expect(await new Response(stream).text()).toBe(pgn);
});
