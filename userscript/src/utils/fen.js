import { state } from '../state.js';
import {
    getBoardMatrix,
    getBoardOrientation,
    getChessVariant,
    getSiteTurn,
    getLastMoveSquares,
    hasPendingPremove
} from '../adapters/index.js';
import { getConfigValue, configKeys } from './config.js';
import { createGameStateTracker, formatFen, isPendingEnPassant } from './gameState.js';

export const gameTracker = createGameStateTracker();

export function getFenPieceColor(pieceFenStr) {
    return pieceFenStr == pieceFenStr.toUpperCase() ? 'w' : 'b';
}

export function getFenPieceOppositeColor(pieceFenStr) {
    return getFenPieceColor(pieceFenStr) == 'w' ? 'b' : 'w';
}

function squeezeEmptySquares(fenStr) {
    return fenStr.replace(/1+/g, match => match.length);
}

export function getBasicFen() {
    const boardMatrix = getBoardMatrix();

    return squeezeEmptySquares(boardMatrix.map(x => x.join('')).join('/'));
}

function getVariantRules() {
    const variant = getChessVariant() || '';

    return {
        chess960: Boolean(getConfigValue(configKeys.useChess960)) || /960|fischerandom/i.test(variant),
        noCastling: /antichess|racingkings|nocastl|giveaway|suicide/i.test(variant),
        atomic: /atomic/i.test(variant)
    };
}

function getTrackerContext(fallbackTurn) {
    const { chess960, atomic } = getVariantRules();

    return {
        chess960,
        atomic,
        siteTurn: getSiteTurn(),
        lastMoveSquares: getLastMoveSquares(),
        fallbackTurn: fallbackTurn || getBoardOrientation()
    };
}

// Records the board as the current position. Returns null while the board does not show the
// real position: pieces still moving, premoves displayed as if they had been played, or a pawn
// taken en passant not removed yet (chess.com removes it after the capturing pawn has arrived).
export function commitBoard(fallbackTurn) {
    const basicFen = getBasicFen();

    if(state.boardUnsettled || hasPendingPremove()) return null;
    if(gameTracker.current && isPendingEnPassant(gameTracker.current.basic, basicFen)) return null;

    return gameTracker.update(basicFen, getTrackerContext(fallbackTurn));
}

export function getFen(onlyBasic) {
    const basicFen = getBasicFen();

    if(onlyBasic) return basicFen;

    const positionState = gameTracker.current?.basic === basicFen
        ? gameTracker.current
        : gameTracker.peek(basicFen, getTrackerContext());

    // FEN structure: [fen] [side to move] [castling rights] [en passant target] [halfmove clock] [fullmove number]
    return formatFen(basicFen, positionState, getVariantRules());
}

export const countTotalPieces = fen => (fen.split(' ')[0].match(/[rnbqkp]/gi) || []).length;

export function getPieceChangeAmount(lastFen, newFen) {
    if(!lastFen || !newFen) return 0;

    const lastPieceCount = countTotalPieces(lastFen);
    const newPieceCount = countTotalPieces(newFen);

    const countChange = newPieceCount - lastPieceCount;

    return countChange;
}

export function getBoardSquareChangeAmount(lastFen, newFen) {
    if(!lastFen || !newFen) return 0;

    let board1 = lastFen.split(' ')[0].replace(/\d/g, d => ' '.repeat(d)).split('/').join('');
    let board2 = newFen.split(' ')[0].replace(/\d/g, d => ' '.repeat(d)).split('/').join('');

    let diff = 0;

    for(let i = 0; i < board1.length; i++) {
        if(board1[i] !== board2[i]) {
            diff += 1;
        }
    }

    return diff;
}
