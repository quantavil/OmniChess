import { Chess } from '../../engines/libraries/chessjs/chess.js';

// A takeback discards at most your move and the reply, a wider jump back is browsing
const MAX_TAKEBACK_PLIES = 2;
// Premoves and fast games can deliver two moves in one board update
const MAX_MISSED_PLIES = 2;

const placement = fen => fen.split(' ')[0];
const turnOf = fen => fen.split(' ')[1] ?? 'w';
const positionKey = fen => `${placement(fen)} ${turnOf(fen)}`;

function toSquares(fen) {
    const squares = {};

    placement(fen).split('/').forEach((row, rowIndex) => {
        let file = 0;

        for(const char of row) {
            if(/\d/.test(char)) file += Number(char);
            else squares[`${'abcdefgh'[file++]}${8 - rowIndex}`] = char;
        }
    });

    return squares;
}

// The moves which lead from the loaded position to the target, only pieces which
// stand on a changed square can have moved
function findPath(chess, target, changed, plies) {
    for(const square of changed) {
        for(const { from, to, promotion } of chess.moves({ square, verbose: true })) {
            const move = { from, to, promotion };
            chess.move(move);

            const rest = plies > 1
                ? findPath(chess, target, changed, plies - 1)
                : placement(chess.fen()) === target ? [] : null;
            const fen = chess.fen();

            chess.undo();

            if(rest) return [{ move, fen }, ...rest];
        }
    }

    return null;
}

function movesBetween(fromFen, toFen, plies) {
    const chess = new Chess();
    if(!chess.load(fromFen)) return null;

    const before = toSquares(fromFen);
    const after = toSquares(toFen);
    const changed = Object.keys(before).filter(square => before[square] !== after[square]);

    return findPath(chess, placement(toFen), changed, plies);
}

// White's chance of winning (0..1) from a score given for the side to move
export function toEval({ cp, mate }, turn) {
    const sign = turn === 'w' ? 1 : -1;

    if(mate != null) {
        const whiteWins = mate === 0 ? turn === 'b' : mate * sign > 0;

        return { chance: whiteWins ? 1 : 0, text: `${whiteWins ? '+' : '-'}M${Math.abs(mate)}` };
    }

    const pawns = Number(cp) * sign / 100;

    return {
        chance: 1 / (1 + Math.exp(-0.368208 * pawns)),
        text: `${pawns > 0 ? '+' : ''}${pawns.toFixed(2)}`
    };
}

function finalEval(fen) {
    const chess = new Chess();
    chess.load(fen);

    if(chess.in_checkmate()) {
        const winner = turnOf(fen) === 'w' ? 'b' : 'w';

        return { chance: winner === 'w' ? 1 : 0, text: winner === 'w' ? '1-0' : '0-1' };
    }

    return chess.in_stalemate() ? { chance: 0.5, text: '1/2-1/2' } : null;
}

// Keeps the positions of the running game and of the one before it, for the eval graph and
// the game review. Each entry is { fen, move, eval }, the first one has no move.
export function createGameRecord() {
    let current = [];
    let previous = [];

    function append(steps) {
        steps.forEach(({ fen, move }) => current.push({ fen, move, eval: finalEval(fen) }));

        return true;
    }

    const record = {
        newGame() {
            if(current.length > 1) previous = current;
            current = [];
        },

        // A position seen on the board, returns whether the record changed
        add(fen) {
            if(!fen) return false;

            const last = current.at(-1);

            if(!last) {
                current = [{ fen, move: null, eval: null }];
                return true;
            }

            if(placement(last.fen) === placement(fen)) return false;

            const next = movesBetween(last.fen, fen, 1);
            if(next) return append(next);

            // The side to move of the first position may have been a guess
            if(current.length === 1) {
                const [board, turn, castling] = last.fen.split(' ');
                const flipped = [board, turn === 'w' ? 'b' : 'w', castling ?? '-', '-', 0, 1].join(' ');
                const steps = movesBetween(flipped, fen, 1);

                if(steps) {
                    current = [{ fen: flipped, move: null, eval: null }];
                    return append(steps);
                }
            }

            // Already recorded: the user is looking at an earlier move
            if(current.some(x => placement(x.fen) === placement(fen))) return false;

            for(let back = 1; back <= MAX_TAKEBACK_PLIES && back < current.length; back++) {
                const steps = movesBetween(current.at(-1 - back).fen, fen, 1);

                if(steps) {
                    current.length -= back;
                    return append(steps);
                }
            }

            for(let plies = 2; plies <= MAX_MISSED_PLIES; plies++) {
                const steps = movesBetween(last.fen, fen, plies);
                if(steps) return append(steps);
            }

            // Nothing was recorded yet, start from here instead
            if(current.length === 1) {
                current = [{ fen, move: null, eval: null }];
                return true;
            }

            return false;
        },

        // score is { cp } or { mate } as the engine reports it, for the side to move in fen
        setEval(fen, score) {
            const entry = current.findLast(x => positionKey(x.fen) === positionKey(fen));
            if(!entry) return false;

            const value = toEval(score, turnOf(fen));
            if(entry.eval?.text === value.text) return false;

            entry.eval = value;

            return true;
        },

        // The running game once it has a move, until then the finished one
        game() {
            const isPrevious = current.length < 2 && previous.length > 1;

            return { positions: isPrevious ? previous : current, isPrevious };
        },

        pgn({ site, playerColor, date = new Date() } = {}) {
            const { positions } = record.game();
            if(positions.length < 2) return null;

            const chess = new Chess();
            chess.load(positions[0].fen);

            const names = playerColor === 'b' ? ['Opponent', 'You'] : ['You', 'Opponent'];
            const result = positions.at(-1).eval?.text;

            chess.header('Event', 'OmniChess game', 'Site', site || '?', 'Date', date.toISOString().slice(0, 10).replaceAll('-', '.'),
                'White', names[0], 'Black', names[1], 'Result', /^[01]/.test(result) ? result : '*');

            positions.slice(1).forEach(({ move }) => chess.move(move));

            return chess.pgn();
        }
    };

    return record;
}
