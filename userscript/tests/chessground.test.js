// Coordinate fallback for Firefox, where content scripts cannot read `cgKey`
import { describe, test, expect, beforeEach } from 'bun:test';
import { state } from '../src/state.js';
import { getChessgroundSquare, getChessgroundCoordsFromPiece } from '../src/utils/coordinates.js';

globalThis.window = { getComputedStyle: elem => ({ transform: elem.transform || 'none' }) };
globalThis.DOMMatrix = class {
    constructor(transform) {
        [this.e, this.f] = transform.match(/matrix\((.*)\)/)[1].split(',').map(Number).slice(4);
    }
};

const piece = (x, y, extra = {}) => ({
    transform: `matrix(1, 0, 0, 1, ${x}, ${y})`,
    classList: { contains: () => false },
    ...extra
});

describe('Chessground coordinates', () => {
    let orientation;

    beforeEach(() => {
        orientation = 'w';
        state.boardUnsettled = false;
        state.cgKeyHidden = false;
        state.chessBoardElem = { clientWidth: 400, clientHeight: 400 };
        state.getBoardOrientation = () => orientation;
        state.getBoardDimensions = () => [8, 8];
    });

    test('uses cgKey when it is visible, also through wrappedJSObject', () => {
        expect(getChessgroundSquare(piece(0, 0, { cgKey: 'e2' }))).toEqual([4, 1]);
        expect(getChessgroundSquare(piece(0, 0, { wrappedJSObject: { cgKey: 'b8' } }))).toEqual([1, 7]);
        expect(state.cgKeyHidden).toBe(false);
    });

    test('falls back to the transform for both orientations', () => {
        expect(getChessgroundSquare(piece(200, 300))).toEqual([4, 1]); // e2
        orientation = 'b';
        expect(getChessgroundSquare(piece(150, 50))).toEqual([4, 1]); // e2 seen from black
        expect(state.cgKeyHidden).toBe(true);
    });

    test('non square boards', () => {
        state.getBoardDimensions = () => [10, 9];
        state.chessBoardElem = { clientWidth: 450, clientHeight: 500 };

        expect(getChessgroundSquare(piece(400, 0))).toEqual([8, 9]);
    });

    test('measures the live parent board, not a stale cached element', () => {
        state.chessBoardElem = { clientWidth: 0, clientHeight: 0 };

        expect(getChessgroundSquare(piece(400, 600, { parentElement: { clientWidth: 800, clientHeight: 800 } }))).toEqual([4, 1]);
    });

    test('marks the board unsettled instead of guessing while a piece is between squares', () => {
        expect(getChessgroundCoordsFromPiece(piece(222, 231))).toBeUndefined();
        expect(state.boardUnsettled).toBe(true);
    });

    test('ignores a fading captured piece without blocking the board', () => {
        const fading = piece(200, 300, { classList: { contains: x => x === 'fading' } });

        expect(getChessgroundCoordsFromPiece(fading)).toBeUndefined();
        expect(state.boardUnsettled).toBe(false);
    });
});
