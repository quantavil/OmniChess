/* Tracks what a board snapshot cannot show: side to move, castling rights, en passant target
   and move counters. Pure logic (no DOM, no storage); it is fed every accepted board position.
   Boards are arrays of rows, top rank first, with '' for an empty square. */

const STANDARD_START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';
const HISTORY_LIMIT = 512;

const colorOf = piece => piece ? (piece === piece.toUpperCase() ? 'w' : 'b') : null;
const opposite = color => color === 'w' ? 'b' : 'w';
const squareName = (board, r, c) => String.fromCharCode(97 + c) + (board.length - r);

export function parseBoard(fen) {
    return String(fen).split(' ')[0].replace(/\[[^\]]*\]$/, '').split('/').map(row =>
        (row.match(/\d+|\+?[^\d+~]~?/g) || []).flatMap(token =>
            /^\d+$/.test(token) ? Array(Number(token)).fill('') : [token]));
}

// Full mirrored back ranks behind two full pawn rows: a new standard or Chess960 game
export function isStartPosition(board) {
    if(board.length !== 8 || board.some(row => row.length !== 8)) return false;

    const back = board[0].join('');

    return board[1].every(x => x === 'p') && board[6].every(x => x === 'P')
        && board.slice(2, 6).every(row => row.every(x => !x))
        && /^[kqrbn]{8}$/.test(back) && back.toUpperCase() === board[7].join('');
}

function diffBoards(prev, next) {
    if(prev.length !== next.length || prev.some((row, r) => row.length !== next[r].length)) return null;

    const diffs = [];

    next.forEach((row, r) => row.forEach((after, c) => {
        if(prev[r][c] !== after) diffs.push({ r, c, before: prev[r][c], after });
    }));

    return diffs;
}

function applyMove(board, move) {
    const next = board.map(row => [...row]);

    if(move.type === 'castle') {
        const { kingFrom, rookFrom, kingTo, rookTo } = move;
        const king = next[kingFrom.r][kingFrom.c];
        const rook = next[rookFrom.r][rookFrom.c];

        next[kingFrom.r][kingFrom.c] = '';
        next[rookFrom.r][rookFrom.c] = '';
        next[kingTo.r][kingTo.c] = king;
        next[rookTo.r][rookTo.c] = rook;
    } else {
        if(move.from) {
            if(next[move.from.r][move.from.c] !== move.piece) return null;
            next[move.from.r][move.from.c] = '';
        }

        if(move.enPassant) next[move.enPassant.r][move.enPassant.c] = '';

        next[move.to.r][move.to.c] = move.placed;
    }

    return next;
}

// Applies the moves in order and checks that they explain the new board completely
function explains(prev, next, moves) {
    let board = prev;

    for(const move of moves) {
        board = applyMove(board, move);
        if(!board) return false;
    }

    return diffBoards(board, next)?.length === 0;
}

// A pawn that moved diagonally onto an empty square while the pawn it took is still shown
export function isPendingEnPassant(prevFen, nextFen) {
    const next = parseBoard(nextFen);
    const diffs = diffBoards(parseBoard(prevFen), next);

    if(diffs?.length !== 2) return false;

    const to = diffs.find(d => !d.before && d.after.toLowerCase() === 'p');
    const from = to && diffs.find(d => d.before === to.after && !d.after);

    return Boolean(from) && Math.abs(from.c - to.c) === 1 && Math.abs(from.r - to.r) === 1
        && next[from.r][to.c] === (to.after === 'P' ? 'p' : 'P');
}

const isForwards = (piece, from, to) =>
    piece.toLowerCase() !== 'p' || (piece === 'P' ? to.r < from.r : to.r > from.r);

// The single move of one color that fits the changed squares, if any
function parseColorMove(prev, diffs, color) {
    const came = diffs.filter(d => colorOf(d.after) === color);
    const left = diffs.filter(d => colorOf(d.before) === color);
    const king = color === 'w' ? 'K' : 'k';
    const rook = color === 'w' ? 'R' : 'r';
    const pawn = color === 'w' ? 'P' : 'p';

    const kingTo = came.find(d => d.after === king);
    const rookTo = came.find(d => d.after === rook);

    if(came.length === 2) {
        const kingFrom = left.find(d => d.before === king);
        const rookFrom = left.find(d => d.before === rook);

        if(!kingTo || !rookTo || !kingFrom || !rookFrom) return null;
        if([kingFrom, rookFrom, rookTo].some(d => d.r !== kingTo.r)) return null;

        return { type: 'castle', color, kingFrom, kingTo, rookFrom, rookTo };
    }

    if(came.length !== 1) return null;

    const to = came[0];
    let placed = to.after;
    let sources = left.filter(d => d !== to && d.before === placed && colorOf(d.after) !== color);

    if(!sources.length && to.r === (color === 'w' ? 0 : prev.length - 1) && placed !== pawn) {
        sources = left.filter(d => d.before === pawn && Math.abs(d.c - to.c) <= 1 && Math.abs(d.r - to.r) === 1);
    }

    if(!sources.length) {
        const isDrop = !to.before && !left.length;

        return isDrop ? { type: 'drop', color, to, piece: placed, placed } : null;
    }

    if(sources.length > 1) return null;

    const from = sources[0];
    const piece = from.before;

    if(!isForwards(piece, from, to)) return null;

    const move = { type: 'move', color, from, to, piece, placed, capture: Boolean(to.before) };

    if(piece === pawn && from.c !== to.c && !to.before) {
        const enemyPawn = color === 'w' ? 'p' : 'P';
        const taken = diffs.find(d => d.r === from.r && d.c === to.c && d.before === enemyPawn && !d.after);

        if(taken) {
            move.enPassant = taken;
            move.capture = true;
        }
    }

    return move;
}

function findSingleMove(prev, next, diffs, color) {
    const move = parseColorMove(prev, diffs, color);

    return move && explains(prev, next, [move]) ? [move] : null;
}

// Two plies in one observation (premoves, fast games). `first` is the side that was to move.
function findTwoMoves(prev, next, diffs, first) {
    for(const color of [first, opposite(first)]) {
        const reply = opposite(color);
        const replyMove = parseColorMove(prev, diffs, reply);

        if(!replyMove) continue;

        let move = parseColorMove(prev, diffs, color);

        // The first piece was captured right away: only its origin square shows that it moved
        if(!move && replyMove.type === 'move' && !diffs.some(d => colorOf(d.after) === color)) {
            const vacated = diffs.filter(d => colorOf(d.before) === color && !d.after && d !== replyMove.enPassant);
            const to = replyMove.to;

            if(vacated.length === 1 && isForwards(vacated[0].before, vacated[0], to)) {
                const piece = vacated[0].before;

                move = { type: 'move', color, from: vacated[0], to, piece, placed: piece };
            }
        }

        if(move && explains(prev, next, [move, replyMove])) return [move, replyMove];
    }

    return null;
}

export function seedCastlingRights(board, chess960) {
    if(board.length !== 8 || board.some(row => row.length !== 8)) return [];

    const rights = [];

    for(const color of ['w', 'b']) {
        const white = color === 'w';
        const row = white ? 7 : 0;
        const king = white ? 'K' : 'k';
        const rook = white ? 'R' : 'r';
        const kingFile = chess960 ? board[row].indexOf(king) : 4;

        if(board[row][kingFile] !== king) continue;

        const rooks = [...board[row].keys()].filter(c => board[row][c] === rook);

        // Outermost rook on each side of the king; Shredder-FEN letters for Chess960
        const sides = chess960
            ? [rooks.filter(c => c > kingFile).pop(), rooks.find(c => c < kingFile)]
            : [7, 0].map(c => rooks.includes(c) ? c : undefined);

        sides.forEach((rookFile, side) => {
            if(rookFile === undefined) return;

            const fileLetter = String.fromCharCode(97 + rookFile);
            const letter = chess960 ? fileLetter : 'kq'[side];

            rights.push({ letter: white ? letter.toUpperCase() : letter, color, row, kingFile, rookFile });
        });
    }

    return rights;
}

// A right is gone for good once its king or rook is no longer on its square
const survivingRights = (rights, board) => rights.filter(({ color, row, kingFile, rookFile }) =>
    board[row]?.[kingFile] === (color === 'w' ? 'K' : 'k')
    && board[row]?.[rookFile] === (color === 'w' ? 'R' : 'r'));

const lostByMove = (right, move) => {
    if(move.color !== right.color) return false;
    if(move.type === 'castle') return true;
    if(move.type !== 'move') return false;
    if(move.piece.toLowerCase() === 'k') return true;

    // A rook passing over its own king can only be Chess960 castling with an unmoved king
    return move.piece.toLowerCase() === 'r' && move.from.r === right.row && move.to.r === right.row
        && (move.from.c - right.kingFile) * (move.to.c - right.kingFile) < 0;
};

function enPassantTarget(board, move) {
    if(board.length !== 8 || move.type !== 'move' || move.piece.toLowerCase() !== 'p') return '-';

    const homeRow = move.color === 'w' ? 6 : 1;

    if(move.from.r !== homeRow || Math.abs(move.to.r - homeRow) !== 2) return '-';

    return squareName(board, (move.from.r + move.to.r) / 2, move.from.c);
}

// Applies parsed plies to a snapshot
function advance(state, basic, board, moves) {
    let next = { ...state, basic };
    let current = parseBoard(state.basic);

    for(const move of moves) {
        current = applyMove(current, move);

        const irreversible = move.capture || move.piece?.toLowerCase() === 'p';

        next = {
            ...next,
            turn: opposite(move.color),
            turnSource: 'move',
            rights: survivingRights(next.rights.filter(right => !lostByMove(right, move)), current),
            ep: enPassantTarget(current, move),
            halfmove: irreversible ? 0 : next.halfmove + 1,
            fullmove: move.color === 'b' ? next.fullmove + 1 : next.fullmove
        };
    }

    return next;
}

/* Context: chess960, siteTurn (clock / move list), fallbackTurn, lastMoveSquares (highlighted
   squares of the last move, e.g. ['e2', 'e4']). All optional. */
function seed(basic, context) {
    const board = parseBoard(basic);
    const state = {
        basic,
        turn: context.siteTurn || context.fallbackTurn || 'w',
        turnSource: context.siteTurn ? 'site' : 'guess',
        rights: seedCastlingRights(board, context.chess960),
        ep: '-',
        halfmove: 0,
        fullmove: 1
    };

    if(isStartPosition(board)) return { ...state, turn: 'w', turnSource: 'start' };

    // Loaded just after white's first move
    const start = parseBoard(STANDARD_START);
    const diffs = diffBoards(start, board);
    const firstMove = diffs && findSingleMove(start, board, diffs, 'w');

    if(firstMove) {
        const initial = seed(STANDARD_START, context);

        return advance(initial, basic, board, firstMove);
    }

    // Exactly one of the two highlighted squares is occupied: that piece just moved
    const squares = (context.lastMoveSquares || []).map(square => ({
        c: square.charCodeAt(0) - 97,
        r: board.length - Number(square.slice(1))
    }));
    const occupied = squares.filter(({ r, c }) => board[r]?.[c]);

    if(squares.length !== 2 || occupied.length !== 1) return state;

    const to = occupied[0];
    const from = squares.find(x => x !== to);
    const piece = board[to.r][to.c];
    const color = colorOf(piece);

    if(context.siteTurn && context.siteTurn !== opposite(color)) return state;

    return {
        ...state,
        turn: opposite(color),
        turnSource: context.siteTurn ? 'site' : 'move',
        ep: from.c === to.c ? enPassantTarget(board, { type: 'move', color, piece, from, to }) : '-'
    };
}

export const formatCastling = rights => rights.map(x => x.letter).join('') || '-';

export function createGameStateTracker() {
    let history = []; // oldest first, the last entry is the current position

    const current = () => history[history.length - 1] || null;

    function push(state) {
        history.push(state);
        if(history.length > HISTORY_LIMIT) history.shift();
    }

    // Works out the state for a new position without changing the history
    function resolve(basic, context) {
        const state = current();

        if(!state) return { state: seed(basic, context), isNewGame: false };

        const prev = parseBoard(state.basic);
        const next = parseBoard(basic);
        const diffs = diffBoards(prev, next);
        const isStart = isStartPosition(next);
        const changed = diffs ? diffs.length : Infinity;

        if(diffs) {
            // The promotion piece replaced a pawn that was already reported on the last rank
            const [only] = diffs;

            if(changed === 1 && only.before.toLowerCase() === 'p' && only.after
                && colorOf(only.before) === colorOf(only.after)
                && only.r === (only.before === 'P' ? 0 : next.length - 1))
                return { state: { ...state, basic }, isNewGame: false };

            const expected = findSingleMove(prev, next, diffs, state.turn);
            if(expected) return { state: advance(state, basic, next, expected), isNewGame: false };
        }

        // Takeback or replay navigation: restore what was known about that position
        if(!isStart) {
            for(let i = history.length - 2; i >= 0; i--) {
                if(history[i].basic === basic) return { state: history[i], isNewGame: false, restoreIndex: i };
            }

            const moves = diffs && (findTwoMoves(prev, next, diffs, state.turn)
                || findSingleMove(prev, next, diffs, opposite(state.turn)));

            if(moves) return { state: advance(state, basic, next, moves), isNewGame: false };
        }

        const count = board => board.flat().filter(Boolean).length;
        const countChange = count(next) - count(prev);
        const isNewGame = !diffs || (isStart ? changed > 1 : countChange >= 2 || changed > 8);

        if(isNewGame) return { state: seed(basic, context), isNewGame: true, isStart };

        // Unexplained change within the same game: keep only what is still certainly true
        const colorsCame = new Set(diffs.map(d => colorOf(d.after)).filter(Boolean));
        const onlyRemovals = !colorsCame.size && diffs.length > 1;
        // Both colours gone outside atomic: two plies at once, such as a premoved recapture
        const bothMoved = onlyRemovals && !context.atomic
            && new Set(diffs.map(d => colorOf(d.before))).size === 2;
        // Otherwise pieces that only vanished (atomic explosion) mean the side to move has moved
        const heuristic = colorsCame.size === 1 ? opposite([...colorsCame][0])
            : onlyRemovals ? (bothMoved ? state.turn : opposite(state.turn)) : null;
        const pawns = board => board.flat().filter(x => x.toLowerCase() === 'p').length;
        const pawnsChanged = pawns(prev) !== pawns(next)
            || diffs.some(d => d.before.toLowerCase() === 'p' || d.after.toLowerCase() === 'p');

        return {
            state: {
                ...state,
                basic,
                turn: context.siteTurn || heuristic || state.turn,
                turnSource: context.siteTurn ? 'site' : 'guess',
                rights: survivingRights(state.rights, next),
                ep: '-',
                halfmove: pawnsChanged || countChange < 0 ? 0 : state.halfmove + 1
            },
            isNewGame: false
        };
    }

    return {
        reset() { history = []; },

        get current() { return current(); },

        // Commits an accepted board position
        update(basic, context = {}) {
            if(current()?.basic === basic) return { state: current(), changed: false, isNewGame: false };

            const result = resolve(basic, context);

            if(result.restoreIndex !== undefined) history.length = result.restoreIndex + 1;
            else {
                if(result.isStart) history = [];
                push(result.state);
            }

            return { state: result.state, changed: true, isNewGame: result.isNewGame };
        },

        // State for a position, committed or not, without recording it
        peek(basic, context = {}) {
            return current()?.basic === basic ? current() : resolve(basic, context).state;
        },

        // Correct the side to move from a more reliable source
        setTurn(turn, source = 'site') {
            const state = current();

            if(!state || state.turn === turn) return;

            history[history.length - 1] = { ...state, turn, turnSource: source, ep: '-' };
        }
    };
}

export function formatFen(basic, state, { noCastling = false } = {}) {
    const castling = noCastling ? '-' : formatCastling(state.rights);

    return `${basic} ${state.turn} ${castling} ${state.ep} ${state.halfmove} ${state.fullmove}`;
}
