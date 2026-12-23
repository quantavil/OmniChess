// Fake userscript storage, chess site DOM and GUI page to run the real built userscript against.
import { join } from 'node:path';

const root = join(import.meta.dir, '..', '..');

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function until(check, timeout = 3000) {
    const start = Date.now();

    while(!check()) {
        if(Date.now() - start > timeout) throw new Error('Timed out waiting for ' + check);
        await sleep(5);
    }
}

// Storage serialises like a userscript manager does and notifies value change listeners
export function createStorage() {
    const data = new Map();
    const listeners = new Map();
    const calls = { listValues: 0 };

    return {
        data,
        calls,
        getValue: key => data.has(key) ? JSON.parse(data.get(key)) : undefined,
        setValue: (key, value) => {
            data.set(key, JSON.stringify(value));
            listeners.get(key)?.forEach(callback => queueMicrotask(() => callback(key)));
        },
        deleteValue: key => { data.delete(key); },
        listValues: () => { calls.listValues++; return [...data.keys()]; },
        addValueChangeListener: (key, callback) => {
            if(!listeners.has(key)) listeners.set(key, []);
            listeners.get(key).push(callback);
        }
    };
}

// Evaluates a CommLinkHandler source with the GM globals of other test files hidden
export function evaluateGuiLibrary(source) {
    return new Function('GM', 'GM_getValue', 'GM_setValue', 'GM_deleteValue', 'GM_listValues', 'GM_getResourceText',
        source + '\nreturn CommLinkHandler;')();
}

export async function loadGuiCommLink() {
    return evaluateGuiLibrary(await Bun.file(join(root, '..', 'assets/libraries/CommLink/CommLink.js')).text());
}

let bundlePromise = null;

function getBundle() {
    bundlePromise ||= Bun.build({ entrypoints: [join(root, 'src/entry.js')], target: 'browser' })
        .then(result => result.outputs[0].text());

    return bundlePromise;
}

// The GUI side of the connection: records every packet the userscript sends
export async function createGui(storage, { bell = true } = {}) {
    const CommLinkHandler = await loadGuiCommLink();
    const functions = { ...storage };
    if(!bell) delete functions.addValueChangeListener;

    const gui = { packets: [], instances: new Map(), links: [] };
    const createLink = id => {
        const link = new CommLinkHandler(id, { functions, statusCheckInterval: 1, silentMode: true });
        gui.links.push(link);
        return link;
    };

    createLink('mum').registerListener('mum', packet => {
        if(packet.command === 'createInstance') {
            const { instanceID } = packet.data;

            if(!gui.instances.has(instanceID)) {
                const link = createLink(`backend_${instanceID}`);

                for(const command of ['markMoveToSite', 'updateRestartListener'])
                    link.registerSendCommand(command);

                link.registerListener(`frontend_${instanceID}`, p => {
                    gui.packets.push({ command: p.command, data: p.data });
                    return true;
                });

                gui.instances.set(instanceID, link);
            }
        }

        return true;
    });

    gui.fens = () => gui.packets.filter(x => x.command === 'updateBoardFen').map(x => x.data);
    gui.lastFen = () => gui.fens().at(-1);
    gui.commands = () => gui.packets.map(x => x.command);
    gui.link = () => [...gui.instances.values()][0];
    gui.kill = () => gui.links.forEach(x => x.kill());

    return gui;
}

function classList(classes) {
    const list = [...classes];
    list.contains = x => list.indexOf(x) !== -1;
    list.toString = () => list.join(' ');
    return list;
}

export function element(classes = [], props = {}) {
    return {
        nodeType: 1,
        classList: classList(classes),
        get className() { return this.classList.join(' '); },
        style: {},
        dataset: {},
        querySelector: () => null,
        querySelectorAll: () => [],
        closest: () => null,
        addEventListener: () => {},
        getBoundingClientRect: () => ({ x: 0, y: 0, width: 50, height: 50 }),
        clientWidth: 400,
        clientHeight: 400,
        ...props
    };
}

export async function runUserscript({ hostname, pathname = '/game/1', storage, document, timeScale = 1 }) {
    const code = await getBundle();
    const timers = new Set();
    const observers = [];
    const env = { openedTabs: [], windowListeners: [] };
    const startedAt = Date.now();
    let running = true;

    const window = {
        location: { hostname, pathname, protocol: 'https:', host: hostname, href: `https://${hostname}${pathname}` },
        addEventListener: (type, fn) => env.windowListeners.push({ type, fn }),
        getComputedStyle: elem => ({ visibility: 'visible', display: 'block', opacity: '1', transform: elem.style.transform || 'none' })
    };

    const documentListeners = [];
    env.document = Object.assign({
        body: element([], { contains: () => true }),
        addEventListener: (type, fn) => documentListeners.push({ type, fn }),
        removeEventListener: () => {},
        querySelector: () => null,
        querySelectorAll: () => []
    }, document);
    env.press = code => documentListeners.filter(x => x.type === 'keydown').forEach(x => x.fn({ code }));

    const globals = {
        window,
        document: env.document,
        getComputedStyle: window.getComputedStyle,
        DOMMatrix: class {
            constructor(transform) {
                const values = transform.match(/matrix\((.*)\)/)[1].split(',').map(Number);
                [this.e, this.f] = values.slice(4);
            }
        },
        MutationObserver: class {
            constructor(callback) { this.callback = callback; observers.push(this); }
            observe() {}
            disconnect() { this.callback = () => {}; }
        },
        UniversalBoardDrawer: class {
            constructor() { env.shapes = []; }
            createShape(type, squares) {
                const shape = { type, squares, style: {}, parentElement: { appendChild() {} } };
                shape.remove = () => { env.shapes = env.shapes.filter(x => x !== shape); };
                env.shapes.push(shape);
                return shape;
            }
            addSquareListener() { return { remove() {} }; }
            setOrientation(orientation) { this.orientation = orientation; }
            setBoardDimensions() {}
            terminate() {}
        },
        GM: undefined,
        GM_getValue: storage.getValue,
        GM_setValue: storage.setValue,
        GM_deleteValue: storage.deleteValue,
        GM_listValues: storage.listValues,
        GM_addValueChangeListener: storage.addValueChangeListener,
        GM_openInTab: url => env.openedTabs.push(url),
        GM_notification: () => {},
        GM_registerMenuCommand: undefined,
        GM_setClipboard: undefined,
        unsafeWindow: undefined,
        Date: { now: () => startedAt + (Date.now() - startedAt) * timeScale },
        // Tracked so that stop() can end every loop of the userscript
        setTimeout: (fn, ms) => { if(!running) return 0; const id = setTimeout(fn, ms); timers.add(id); return id; },
        setInterval: (fn, ms) => { if(!running) return 0; const id = setInterval(fn, ms); timers.add(id); return id; },
        clearTimeout,
        clearInterval
    };

    new Function(...Object.keys(globals), `return (async () => {\n${code}\n})();`)(...Object.values(globals));

    env.mutate = (mutations = [{}, {}, {}]) => observers.at(-1)?.callback(mutations);
    env.stop = () => {
        running = false;
        timers.forEach(id => { clearTimeout(id); clearInterval(id); });
    };

    return env;
}

const PIECES = { p: 'p', n: 'n', b: 'b', r: 'r', q: 'q', k: 'k' };

function parse(fen) {
    const squares = [];

    fen.split(' ')[0].split('/').forEach((row, r) => {
        let file = 0;

        for(const char of row) {
            if(/\d/.test(char)) file += Number(char);
            else squares.push({ file: file++, rank: 7 - r, color: char === char.toUpperCase() ? 'w' : 'b', type: char.toLowerCase() });
        }
    });

    return squares;
}

// chess.com live board: pieces carry their square as a class
export function chesscomSite(fen) {
    const site = { flipped: false, clock: null };
    let pieces = [];
    let highlights = [];

    const board = element(['board'], {
        querySelector: selector => selector === '.piece' ? pieces[0] : null,
        querySelectorAll: selector => selector === '.piece' ? pieces : selector === '.highlight' ? highlights : []
    });
    board.classList.contains = x => x === 'flipped' && site.flipped;

    site.setBoard = fen => {
        pieces = parse(fen).map(x => element(['piece', x.color + PIECES[x.type], `square-${x.file + 1}${x.rank + 1}`]));
    };
    site.highlight = (squares, color = 'rgb(255, 255, 51)') => {
        highlights = squares.map(square =>
            element(['highlight', `square-${square.charCodeAt(0) - 96}${square[1]}`], { style: { backgroundColor: color } }));
    };
    site.premove = squares => site.highlight(squares, 'rgb(244, 42, 50)');
    site.clearHighlights = () => { highlights = []; };
    site.document = {
        querySelector: selector => {
            if(selector === '#board-layout-chessboard > .board') return board;
            if(site.clock && selector.includes(`clock-${site.clock === 'w' ? 'white' : 'black'}`)) return element();
            return null;
        }
    };
    site.setBoard(fen);

    return site;
}

// lichess board as a Firefox content script sees it: no cgKey, only CSS transforms
export function lichessSite(fen, { orientation = 'white' } = {}) {
    const site = { orientation, userId: null, players: [] };
    let pieces = [];

    const names = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
    const matrix = (column, row) => `matrix(1, 0, 0, 1, ${column * 50}, ${row * 50})`;
    const wrap = element(['cg-wrap'], { querySelector: () => null });
    wrap.classList.contains = x => x === `orientation-${site.orientation}`;

    const round = element(['round'], {
        querySelectorAll: () => site.players.map(({ color, name }) =>
            element(['player', color], { querySelector: () => ({ getAttribute: () => `/@/${name}` }) }))
    });

    const board = element([], {
        closest: selector => selector === '.cg-wrap' ? wrap : selector === 'main.round' ? round : null,
        querySelector: selector => selector.startsWith('piece') ? pieces[0] : null,
        querySelectorAll: selector => selector.startsWith('piece') ? pieces : []
    });

    site.setBoard = fen => {
        const white = site.orientation === 'white';

        pieces = parse(fen).map(x => element([x.color === 'w' ? 'white' : 'black', names[x.type]], {
            style: { transform: matrix(white ? x.file : 7 - x.file, white ? 7 - x.rank : x.rank) },
            square: String.fromCharCode(97 + x.file) + (x.rank + 1)
        }));
    };
    // Puts one piece between two squares, like a Chessground animation
    site.animate = square => {
        pieces.find(x => x.square === square).style.transform = 'matrix(1, 0, 0, 1, 222, 231)';
    };
    site.document = {
        querySelector: selector => selector === 'cg-board' ? board : null,
        body: element([], { contains: () => true, dataset: {} })
    };
    site.setBoard(fen);

    return site;
}
