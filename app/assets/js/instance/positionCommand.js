import { Chess } from '../../engines/libraries/chessjs/chess.js';

// Already installed desktop servers silently drop longer commands, so older moves are left out.
export const MAX_POSITION_COMMAND_LENGTH = 512;

const fields = fen => fen.trim().split(/\s+/);

// Piece placement and side to move, enough to tell consecutive board updates apart.
const positionKey = fen => fields(fen).slice(0, 2).join(' ');

function toSquares(placement) {
    const squares = {};

    placement.split('/').forEach((row, rowIndex) => {
        let file = 0;

        for(const char of row) {
            if(/\d/.test(char)) file += Number(char);
            else squares[`${'abcdefgh'[file++]}${8 - rowIndex}`] = char;
        }
    });

    return squares;
}

// The move history only holds board positions, so the move between two of them is
// reconstructed and accepted only if chess.js agrees it is legal and reaches the next one.
function findMove(chess, prevFen, nextFen) {
    const [prevPlacement, turn, castling, enPassant, ...counters] = fields(prevFen);
    if(!prevPlacement.includes('K') || !prevPlacement.includes('k')) return null;

    const before = toSquares(prevPlacement);
    const after = toSquares(fields(nextFen)[0]);
    const isMover = piece => !!piece && (turn === 'w') === (piece === piece.toUpperCase());

    const changed = Object.keys({ ...before, ...after }).filter(square => before[square] !== after[square]);
    const froms = changed.filter(square => isMover(before[square]));
    const tos = changed.filter(square => isMover(after[square]));

    for(const from of froms) {
        for(const to of tos) {
            const isPromotion = before[from].toLowerCase() === 'p' && /[18]$/.test(to);
            const promotion = isPromotion ? after[to].toLowerCase() : undefined;

            // The userscript does not report en passant squares, so chess.js has to be given the
            // target square here. The replay below only passes if the double push really happened.
            const isEnPassant = before[from].toLowerCase() === 'p' && from[0] !== to[0] && !before[to];
            const fen = [prevPlacement, turn, castling, isEnPassant ? to : enPassant, ...counters].join(' ');
            if(!chess.load(fen)) continue;

            if(!chess.move({ from, to, promotion })) continue;
            if(positionKey(chess.fen()) === positionKey(nextFen)) return { from, to, promotion };

        }
    }

    return null;
}

// Every search walks the same game again, only the newest step is unknown
const STEP_CACHE_LIMIT = 2000;
const stepCache = new Map();

function findMoveCached(chess, prevFen, nextFen) {
    const key = `${prevFen}|${positionKey(nextFen)}`;
    if(stepCache.has(key)) return stepCache.get(key);

    const move = findMove(chess, prevFen, nextFen);

    if(stepCache.size >= STEP_CACHE_LIMIT) stepCache.clear();
    stepCache.set(key, move);

    return move;
}

/**
 * Builds "position fen <base> moves ..." from the positions seen on the board, so that
 * external engines can see repetitions. Falls back to "position fen <currentFen>" whenever
 * the history cannot be proven to lead to the current position.
 *
 * @param {string} currentFen the position to be analyzed
 * @param {{ fen: string }[]} moveHistory board positions, oldest first
 */
export function buildPositionCommand(currentFen, moveHistory) {
    const fallback = `position fen ${currentFen}`;

    if(!Array.isArray(moveHistory) || !moveHistory.length) return fallback;

    try {
        const chess = new Chess();
        const currentKey = positionKey(currentFen);

        // Entries newer than the analyzed position are ignored
        let index = moveHistory.findLastIndex(x => typeof x?.fen === 'string' && positionKey(x.fen) === currentKey);
        if(index === -1) index = moveHistory.length;

        let baseFen = currentFen;
        const moves = [];
        const bases = []; // bases[i] is the position before moves[i]

        for(let i = index - 1; i >= 0; i--) {
            const fen = moveHistory[i]?.fen;
            if(typeof fen !== 'string') break;

            // Same position delivered twice
            if(positionKey(fen) === positionKey(baseFen)) continue;

            const move = findMoveCached(chess, fen, baseFen);
            if(!move) break;

            moves.unshift(move);
            bases.unshift(fen);
            baseFen = fen;

            // A UCI move takes at least five characters, no point walking further
            if(moves.length * 5 >= MAX_POSITION_COMMAND_LENGTH) break;
        }

        if(!moves.length) return fallback;

        // The side that is not to move must not be in check in the starting position
        const [placement, turn] = fields(baseFen);
        if(!chess.load(`${placement} ${turn === 'w' ? 'b' : 'w'} - - 0 1`) || chess.in_check()) return fallback;

        // Replay the whole line and compare it against the current position
        if(!chess.load(baseFen)) return fallback;
        if(!moves.every(move => chess.move(move))) return fallback;

        const [actualPlacement, actualTurn, actualCastling, actualEnPassant] = fields(chess.fen());
        const [expectedPlacement, expectedTurn, expectedCastling = '-', expectedEnPassant = '-'] = fields(currentFen);

        if(actualPlacement !== expectedPlacement || actualTurn !== expectedTurn) return fallback;
        // The replayed line must not grant a castling right which the current position denies
        if([...actualCastling].some(x => x !== '-' && !expectedCastling.includes(x))) return fallback;
        // The userscript always reports "-", only a specific square has to match
        if(expectedEnPassant !== '-' && expectedEnPassant !== actualEnPassant) return fallback;

        const uci = moves.map(x => x.from + x.to + (x.promotion ?? ''));

        for(let start = 0; start < uci.length; start++) {
            const command = `position fen ${bases[start]} moves ${uci.slice(start).join(' ')}`;

            if(command.length <= MAX_POSITION_COMMAND_LENGTH) return command;
        }

        return fallback;
    } catch(e) {
        console.warn('Could not verify move history, analyzing the current position only:', e);

        return fallback;
    }
}
