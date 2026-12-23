import { test, expect, beforeAll, afterEach } from 'bun:test';
import { settle } from './helpers/env.js';

let calculateBestMoves;
const instances = [];

beforeAll(async () => {
    calculateBestMoves = (await import('../app/assets/js/instance/calculateBestMoves.js')).default;
});

afterEach(() => {
    instances.forEach(i => clearTimeout(i.pV.default?.currentMovetimeTimeout));
    instances.length = 0;
    delete IS_EXTERNAL_ENGINE_SETTING_ACTIVE.default;
});

// White has just given check with Qh5, black to move
const CHECK_FEN = 'rnbqkbnr/ppppp1pp/5p2/7Q/4P3/8/PPPP1PPP/RNB1KBNR b KQkq - 1 2';

function fixture({ config = {}, variant = 'chess', engine = 'stockfish-18-lite-single', external = false, fen = CHECK_FEN, moveHistory = [] } = {}) {
    const commands = [];
    const instance = {
        configKeys: new Proxy({}, { get: (_, key) => key }),
        getConfigValue: async key => config[key],
        getPlayerColor: async () => 'w',
        isPlayerTurn: async () => false,
        isPawnOnPromotionSquare: () => false,
        isEngineCalculating: () => false,
        getEngineName: async () => engine,
        getEngineOmniChessObj: () => ({ type: engine }),
        sendMsgToEngine: msg => commands.push(msg),
        renderMetric: () => {},
        Interface: { removeMarkings: () => {} },
        currentFen: fen,
        moveHistory,
        pV: { default: { chessVariant: variant, pendingCalculations: [], searchDepth: 8, engineNodes: null } }
    };

    if(external) IS_EXTERNAL_ENGINE_SETTING_ACTIVE.default = true;
    instances.push(instance);

    globalThis.GET_PROFILES = async () => [{ name: 'default', config: { engineEnabled: true } }];

    return {
        instance,
        commands,
        run: async (runConfig) => {
            await calculateBestMoves.call(instance, fen, runConfig);
            await settle();
            return commands;
        }
    };
}

test('the opponent turn after the player gives check is analyzed', async () => {
    expect(await fixture().run()).toEqual([`position fen ${CHECK_FEN}`, 'go depth 8']);
});

test('a position where the analyzed side attacks the king is skipped', async () => {
    const fen = CHECK_FEN.replace(' b ', ' w ');

    expect(await fixture({ fen }).run()).toEqual([]);
});

test('chess960 is still standard chess, other variants are exempt', async () => {
    const fen = CHECK_FEN.replace(' b ', ' w ');

    expect(await fixture({ fen, variant: 'chess960' }).run()).toEqual([]);
    expect(await fixture({ fen, variant: 'atomic' }).run()).toHaveLength(2);
});

test('reverseSide is checked against the flipped turn', async () => {
    // Reversing makes white move while it is giving check
    expect(await fixture({ config: { reverseSide: true } }).run()).toEqual([]);
});

test('specific opponent moves are checked against the flipped turn, reverseSide is ignored', async () => {
    const config = { reverseSide: true, movesOnDemand: true };
    const run = fen => {
        const f = fixture({ config, fen });
        globalThis.GET_PROFILES = async () => [{ name: 'default', config: { engineEnabled: true, movesOnDemand: true } }];
        return f.run({ specificMovesObj: { isOpponent: true, moves: ['g7g6'] } });
    };
    const flipped = CHECK_FEN.replace(' b ', ' w ');

    expect(await run(flipped)).toEqual([`position fen ${CHECK_FEN}`, 'go depth 8 searchmoves g7g6']);
    expect(await run(CHECK_FEN)).toEqual([]);
});

test('profiles without a loaded engine are ignored', async () => {
    const f = fixture();
    f.instance.pV = {};

    expect(await f.run()).toEqual([]);
});

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const AFTER_E4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
const history = [{ fen: START }, { fen: AFTER_E4 }];

test('external engines get movetime and the verified move history', async () => {
    const f = fixture({ external: true, fen: AFTER_E4, moveHistory: history, config: { maxMovetime: 2000 } });

    expect(await f.run()).toEqual([`position fen ${START} moves e2e4`, 'go depth 8 movetime 2000']);
});

test('built-in engines keep the plain FEN and the depth limit', async () => {
    const f = fixture({ fen: AFTER_E4, moveHistory: history, config: { maxMovetime: 2000 } });

    expect(await f.run()).toEqual([`position fen ${AFTER_E4}`, 'go depth 8']);
});

test('chess960 never sends move history', async () => {
    const f = fixture({ external: true, fen: AFTER_E4, moveHistory: history });
    f.instance.pV.default.useChess960 = true;

    expect((await f.run())[0]).toBe(`position fen ${AFTER_E4}`);
});

test('an external engine does not receive the Fusion history command', async () => {
    const f = fixture({ external: true, engine: 'omnichess-fusion' });

    expect((await f.run())[1]).toBe('go depth 8');
});
