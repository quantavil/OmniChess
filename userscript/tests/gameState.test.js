import { describe, test, expect } from 'bun:test';
import {
    createGameStateTracker, formatFen, formatCastling, parseBoard, isStartPosition, seedCastlingRights,
    isPendingEnPassant
} from '../src/utils/gameState.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';

// Feeds positions to a tracker and returns the full FEN after each one
function track(boards, context = {}) {
    const tracker = createGameStateTracker();
    let fens = boards.map(board => formatFen(board, tracker.update(board, context).state));

    return { tracker, fens, last: fens.at(-1) };
}

const tail = fen => fen.slice(fen.indexOf(' ') + 1);

describe('board parsing', () => {
    test('handles multi digit files, pockets and promoted markers', () => {
        expect(parseBoard('10/4k5 w - - 0 1')[0].length).toBe(10);
        expect(parseBoard('4k3/8/8/8/8/8/8/4K3[Qp]')[7][4]).toBe('K');
        expect(parseBoard('4k3/8/8/8/8/8/8/4K2Q~')[7][7]).toBe('Q~');
    });

    test('recognises standard and Chess960 start positions only', () => {
        expect(isStartPosition(parseBoard(START))).toBe(true);
        expect(isStartPosition(parseBoard('bbqnnrkr/pppppppp/8/8/8/8/PPPPPPPP/BBQNNRKR'))).toBe(true);
        expect(isStartPosition(parseBoard('rnbqkb1r/pppppppp/5n2/8/8/5N2/PPPPPPPP/RNBQKB1R'))).toBe(false);
        expect(isStartPosition(parseBoard('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/R1BQKBNR'))).toBe(false);
    });
});

describe('side to move, en passant and counters', () => {
    test('a normal opening', () => {
        const { fens } = track([
            START,
            'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR',
            'rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR',
            'rnbqkbnr/pp1ppppp/8/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R',
            'r1bqkbnr/pp1ppppp/2n5/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R'
        ]);

        expect(fens.map(tail)).toEqual([
            'w KQkq - 0 1', 'b KQkq e3 0 1', 'w KQkq c6 0 2', 'b KQkq - 1 2', 'w KQkq - 2 3'
        ]);
    });

    test('en passant capture and promotion', () => {
        const { fens } = track([
            '4k3/3p3P/8/4P3/8/8/8/4K3',
            '4k3/7P/8/3pP3/8/8/8/4K3',
            '4k3/7P/3P4/8/8/8/8/4K3',
            '8/3k3P/3P4/8/8/8/8/4K3',
            '7P/3k4/3P4/8/8/8/8/4K3', // the pawn reaches the last rank...
            '7Q/3k4/3P4/8/8/8/8/4K3'  // ...and is replaced afterwards
        ], { siteTurn: null, fallbackTurn: 'b' });

        expect(tail(fens[1])).toBe('w - d6 0 2');
        expect(tail(fens[2])).toBe('b - - 0 2');
        expect(tail(fens[3])).toBe('w - - 1 3');
        expect(tail(fens[4])).toBe('b - - 0 3');
        expect(tail(fens[5])).toBe('b - - 0 3');
    });

    test('two plies seen at once, including an immediate recapture', () => {
        const { tracker, last } = track([
            START,
            'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR',
            'rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR',
            'rnb1kbnr/ppp1pppp/8/3q4/8/8/PPPP1PPP/RNBQKBNR' // exd5 Qxd5
        ]);

        expect(tail(last)).toBe('w KQkq - 0 3');
        expect(tracker.current.turnSource).toBe('move');
    });

    test('a premoved recapture by the same piece type keeps the side to move', () => {
        // ...dxe5 and a premoved fxe5 seen at once: e5 holds a white pawn before and after
        const tracker = createGameStateTracker();
        const first = tracker.update('4k3/8/3p4/4P3/5P2/8/8/4K3', { fallbackTurn: 'b' }).state;
        const second = tracker.update('4k3/8/8/4P3/8/8/8/4K3', {}).state;

        expect(first.turn).toBe('b');
        expect(second.turn).toBe('b');
    });

    test('takeback restores what was known about the earlier position', () => {
        const positions = [
            'r3k3/8/8/8/8/8/8/4K2R',
            'r3k3/8/8/8/8/8/8/5RK1' // O-O
        ];
        const { tracker } = track(positions, { siteTurn: 'w' });

        expect(tracker.current.rights.map(x => x.letter).join('')).toBe('q');
        expect(tail(formatFen(positions[0], tracker.update(positions[0]).state))).toBe('w Kq - 0 1');
    });
});

describe('castling rights', () => {
    const open = 'r3k2r/8/8/8/8/8/8/R3K2R';

    test('kings that return home do not regain them', () => {
        const { fens } = track([
            open,
            'r3k2r/8/8/8/8/8/4K3/R6R',
            'r6r/4k3/8/8/8/8/4K3/R6R',
            'r6r/4k3/8/8/8/8/8/R3K2R',
            open // same placement as the first position, rights stay lost
        ]);

        expect(fens.map(x => x.split(' ')[2])).toEqual(['KQkq', 'kq', '-', '-', '-']);
    });

    test('a rook move or capture only drops its own side', () => {
        const { fens } = track([
            open,
            'r3k2r/8/8/8/8/8/8/1R2K2R',  // a1 rook leaves
            '4k2r/8/8/8/8/8/8/rR2K2R',   // black rook takes something on the way
            '4k2r/8/8/8/8/8/8/R3K2R'     // and a white rook comes back to a1
        ]);

        expect(fens.map(x => x.split(' ')[2])).toEqual(['KQkq', 'Kkq', 'Kk', 'Kk']);
    });

    test('loading mid-game seeds from the pieces that are still at home', () => {
        expect(formatCastling(seedCastlingRights(parseBoard('r3k3/8/8/8/8/8/8/4K2R'), false))).toBe('Kq');
        expect(formatCastling(seedCastlingRights(parseBoard('r3k2r/8/8/8/8/8/3K4/R6R'), false))).toBe('kq');
        expect(formatCastling(seedCastlingRights(parseBoard('4k3/8/8/8/8/8/8/R2K3R'), false))).toBe('-');
    });

    test('Chess960 uses file letters and detects rook-only castling', () => {
        const { fens } = track([
            '1r3kr1/8/8/8/8/8/8/1R4KR',
            '1r3kr1/8/8/8/8/8/8/1R3RK1' // king stays on g1, rook jumps over it
        ], { chess960: true, siteTurn: null, fallbackTurn: 'w' });

        expect(fens.map(x => x.split(' ')[2])).toEqual(['HBgb', 'gb']);
        expect(fens[1].split(' ')[1]).toBe('b');
    });

    test('Chess960 castling with the king and rook swapping squares', () => {
        const { tracker } = track(['5kr1/8/8/8/8/8/8/5KR1', '5kr1/8/8/8/8/8/8/5RK1'],
            { chess960: true, fallbackTurn: 'w' });

        expect(formatCastling(tracker.current.rights)).toBe('g');
        expect(tracker.current.turn).toBe('b');
    });

    test('variants without castling', () => {
        const tracker = createGameStateTracker();

        expect(formatFen(START, tracker.update(START).state, { noCastling: true })).toBe(`${START} w - - 0 1`);
    });
});

describe('mid-game seeding and new games', () => {
    test('after the first move, from the site turn, or from the last move highlight', () => {
        expect(tail(track(['rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR']).last)).toBe('b KQkq d3 0 1');

        const middle = '4k3/8/8/8/4p3/8/8/4K3';

        expect(tail(track([middle], { siteTurn: 'b' }).last)).toBe('b - - 0 1');
        expect(tail(track([middle], { lastMoveSquares: ['e5', 'e4'], fallbackTurn: 'b' }).last)).toBe('w - - 0 1');
        expect(tail(track([middle], { lastMoveSquares: ['e4', 'e6'] }).last)).toBe('w - - 0 1');
    });

    test('a new game resets rights and counters', () => {
        const tracker = createGameStateTracker();

        tracker.update('r3k3/8/8/8/8/8/8/4K3', { siteTurn: 'b' });

        const { state, isNewGame } = tracker.update(START);

        expect(isNewGame).toBe(true);
        expect(formatFen(START, state)).toBe(`${START} w KQkq - 0 1`);
    });

    test('an unexplained change keeps only what is still certain', () => {
        const tracker = createGameStateTracker();

        tracker.update('r3k2r/8/8/8/8/8/8/R3K2R', { siteTurn: 'w' });

        // Three plies were missed
        const { state, isNewGame } = tracker.update('r3k2r/8/8/8/8/8/R7/4KR2');

        expect(isNewGame).toBe(false);
        expect(formatCastling(state.rights)).toBe('kq');
    });

    test('peek does not record the position', () => {
        const tracker = createGameStateTracker();

        tracker.update(START);
        tracker.peek('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR');

        expect(tracker.current.basic).toBe(START);
    });
});

describe('en passant rendered in two steps', () => {
    const before = 'rnbqkb1r/ppp1pppp/5n2/3pP3/8/8/PPPP1PPP/RNBQKBNR';

    test('the board still showing the captured pawn is recognised', () => {
        expect(isPendingEnPassant(before, 'rnbqkb1r/ppp1pppp/3P1n2/3p4/8/8/PPPP1PPP/RNBQKBNR')).toBe(true);
        // black takes on c3
        expect(isPendingEnPassant('4k3/8/8/8/2Pp4/8/8/4K3', '4k3/8/8/8/2P5/2p5/8/4K3')).toBe(true);
    });

    test('the finished capture and ordinary moves are not held back', () => {
        expect(isPendingEnPassant(before, 'rnbqkb1r/ppp1pppp/3P1n2/8/8/8/PPPP1PPP/RNBQKBNR')).toBe(false);
        expect(isPendingEnPassant(before, 'rnbqkb1r/ppp1pppp/4Pn2/3p4/8/8/PPPP1PPP/RNBQKBNR')).toBe(false);
        // diagonal capture of a piece next to an enemy pawn
        expect(isPendingEnPassant('4k3/8/3n4/3pP3/8/8/8/4K3', '4k3/8/3P4/3p4/8/8/8/4K3')).toBe(false);
    });
});
