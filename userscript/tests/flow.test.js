// Runs the built userscript end to end against a fake chess site and the real GUI CommLink.
import { describe, test, expect, afterEach } from 'bun:test';
import {
    createStorage, createGui, runUserscript, chesscomSite, lichessSite, element, until, sleep
} from './helpers/harness.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';
const E4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR';
const E5 = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR';
const NF3 = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R';
const NF3_PREMOVE_SHOWN = 'rnbqkbnr/pppp1ppp/8/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R';
const PREMOVE_PLAYED = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R';

const cleanups = [];
afterEach(() => cleanups.splice(0).forEach(x => x()));

async function connect(site, hostname, { displayMoves = false, ...options } = {}) {
    const storage = createStorage();

    if(displayMoves)
        storage.setValue('OmniChessConfig', { global: { profiles: { default: { displayMovesOnExternalSite: true } } } });

    const gui = await createGui(storage);
    const userscript = await runUserscript({ hostname, storage, document: site.document, ...options });

    cleanups.push(() => { userscript.stop(); gui.kill(); });

    return { storage, gui, userscript };
}

describe('chess.com: FEN tracking and premoves', () => {
    test('full FEN across moves, a queued premove, castling rights and restart', async () => {
        const site = chesscomSite(START);
        const { gui, userscript, storage } = await connect(site, 'www.chess.com');

        const play = async (fen, expected) => {
            site.setBoard(fen);
            userscript.mutate();
            await until(() => gui.lastFen() === expected);
        };

        await until(() => gui.lastFen() === `${START} w KQkq - 0 1`);
        await play(E4, `${E4} b KQkq e3 0 1`);
        await play(E5, `${E5} w KQkq e6 0 2`);
        await play(NF3, `${NF3} b KQkq - 1 2`);

        // Premove Bc4: chess.com shows the bishop on c4 although it has not moved
        const sent = gui.fens().length;
        site.premove(['f1', 'c4']);
        site.setBoard(NF3_PREMOVE_SHOWN);
        userscript.mutate();
        await sleep(1200);
        expect(gui.fens().length).toBe(sent);

        // The opponent moves and the premove is played in the same batch: two plies at once
        site.clearHighlights();
        await play(PREMOVE_PLAYED, `${PREMOVE_PLAYED} b KQkq - 3 3`);
        expect(gui.commands()).not.toContain('newMatchStarted');

        // White's king walks out and back: the rights stay lost
        await play('r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R',
            'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4');
        await play('r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPPKPPP/RNBQ3R',
            'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPPKPPP/RNBQ3R b kq - 5 4');
        await play('r1bqkb1r/ppp2ppp/2np1n2/4p3/2B1P3/5N2/PPPPKPPP/RNBQ3R',
            'r1bqkb1r/ppp2ppp/2np1n2/4p3/2B1P3/5N2/PPPPKPPP/RNBQ3R w kq - 0 5');
        const back = 'r1bqkb1r/ppp2ppp/2np1n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R';
        await play(back, `${back} b kq - 1 5`);

        expect(storage.getValue([...storage.data.keys()].find(x => x.startsWith('turn-temp'))).value).toBe('b');

        // The restart trigger rebuilds the state from the board and the clock
        site.clock = 'b';
        gui.link().commands.updateRestartListener('KeyR');
        await sleep(100);
        userscript.press('KeyR');
        await until(() => gui.commands().includes('forceInstanceRestart'));
        await until(() => gui.lastFen() === `${back} b KQkq - 0 1`);

        // A new game is announced before its first position
        const before = gui.packets.length;
        site.clock = null;
        site.setBoard(START);
        userscript.mutate();
        await until(() => gui.lastFen() === `${START} w KQkq - 0 1`);
        const after = gui.commands().slice(before);
        expect(after.indexOf('newMatchStarted')).toBeGreaterThan(-1);
        expect(after.indexOf('newMatchStarted')).toBeLessThan(after.indexOf('updateBoardFen'));

        expect(userscript.openedTabs).toEqual([]);
    }, 20000);

    test('loading mid-game takes turn and en passant from the last move highlight', async () => {
        const site = chesscomSite(E5);
        site.highlight(['e7', 'e5']);
        const { gui } = await connect(site, 'www.chess.com');

        await until(() => gui.lastFen() === `${E5} w KQkq e6 0 1`);
    });

    test('a guessed turn is corrected from the running clock', async () => {
        const site = chesscomSite(NF3);
        const { gui } = await connect(site, 'www.chess.com');

        await until(() => gui.lastFen() === `${NF3} w KQkq - 0 1`);
        site.clock = 'b';
        await until(() => gui.lastFen() === `${NF3} b KQkq - 0 1`, 4000);
    }, 10000);

    test('suggestions for a position that is gone are not drawn', async () => {
        const site = chesscomSite(E4);
        const { gui, userscript } = await connect(site, 'www.chess.com', { displayMoves: true });

        await until(() => gui.lastFen());
        const mark = from => gui.link().commands.markMoveToSite([{ profile: 'default', player: [from, 'e5'], opponent: [] }]);

        await mark('e7');
        expect(userscript.shapes.length).toBe(1);
        await mark('e2'); // the pawn has left e2
        expect(userscript.shapes.length).toBe(0);
    });

    test('the GUI tab is opened only once while the backend is missing', async () => {
        const site = chesscomSite(START);
        const userscript = await runUserscript({
            hostname: 'www.chess.com', storage: createStorage(), document: site.document, timeScale: 10
        });
        cleanups.push(userscript.stop);

        await sleep(2000);
        expect(userscript.openedTabs).toEqual(['https://quantavil.github.io/OmniChess/app/']);
    });
});

describe('lichess on Firefox (no cgKey)', () => {
    test('reads pieces from transforms, waits for animations and follows the orientation', async () => {
        const site = lichessSite(START, { orientation: 'black' });
        const { gui, userscript } = await connect(site, 'lichess.org');

        await until(() => gui.lastFen() === `${START} w KQkq - 0 1`);
        expect(gui.packets.find(x => x.command === 'updateBoardOrientation').data).toBe('b');

        const sent = gui.fens().length;
        site.setBoard(E4);
        site.animate('e4');
        userscript.mutate([{}]);
        await sleep(300);
        expect(gui.fens().length).toBe(sent);

        // A single mutation is below the move threshold, the settle check still picks it up fast
        site.setBoard(E4);
        const settledAt = Date.now();
        userscript.mutate([{}]);
        await until(() => gui.lastFen() === `${E4} b KQkq e3 0 1`);
        expect(Date.now() - settledAt).toBeLessThan(400);
    }, 10000);

    test('player color comes from the player list, not from a flipped board', async () => {
        const site = lichessSite(START, { orientation: 'black' });
        site.document.body = element([], { contains: () => true, dataset: { user: 'Me' } });
        site.players = [{ color: 'white', name: 'me' }, { color: 'black', name: 'them' }];
        const { gui, storage } = await connect(site, 'lichess.org');

        await until(() => gui.lastFen());
        const key = [...storage.data.keys()].find(x => x.startsWith('playerColor-temp'));
        expect(storage.getValue(key).value).toBe('w');
    });
});
