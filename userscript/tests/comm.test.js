// The userscript and GUI CommLink implementations talking over fake userscript storage,
// including mixed old and new versions.
import { describe, test, expect, afterEach } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { CommLinkHandler as UserscriptLink, BELL_KEY } from '../src/core/commLinkHandler.js';
import { createStorage, loadGuiCommLink, evaluateGuiLibrary, sleep, until } from './helpers/harness.js';

const GuiLink = await loadGuiCommLink();
const repo = join(import.meta.dir, '..', '..');

// The implementations released before the bell was added, taken from git history
function loadPrevious() {
    try {
        const show = path => execFileSync('git', ['-C', repo, 'show', `8d122f8:${path}`], { stdio: ['ignore', 'pipe', 'ignore'] }).toString();
        const gui = evaluateGuiLibrary(show('assets/libraries/CommLink/CommLink.js'));
        const userscript = show('userscript/src/core/comm.js')
            .match(/class CommLinkHandler \{[\s\S]*?\n\}\n/)[0];

        return { gui, userscript: evaluateGuiLibrary(userscript) };
    } catch(e) {
        return null;
    }
}

const previous = loadPrevious();
const links = [];

afterEach(() => links.splice(0).forEach(link => {
    link.kill?.();
    link.listeners.forEach(x => x.intervalObj?.stop());
}));

function connect(UserscriptClass, GuiClass, { bell = true } = {}) {
    const storage = createStorage();
    const functions = { ...storage };
    if(!bell) delete functions.addValueChangeListener;

    const options = { functions, statusCheckInterval: 1, silentMode: true, singlePacketResponseWaitTime: 250 };
    const userscript = new UserscriptClass('frontend_x', options);
    const gui = new GuiClass('backend_x', options);
    const received = { userscript: [], gui: [] };

    links.push(userscript, gui);

    userscript.registerListener('backend_x', packet => { received.userscript.push(packet.command); return `fen for ${packet.command}`; });
    gui.registerListener('frontend_x', packet => {
        received.gui.push(packet.data);
        if(packet.command === 'silent') return; // a handler without a return value
        return true;
    });

    for(const command of ['updateBoardFen', 'silent']) userscript.registerSendCommand(command);
    gui.registerSendCommand('getFen');

    return { storage, userscript, gui, received };
}

async function exchange({ userscript, gui, received, storage }) {
    expect(await userscript.commands.updateBoardFen('a')).toBe(true);
    expect(await gui.commands.getFen()).toBe('fen for getFen');
    expect(await userscript.commands.updateBoardFen('b')).toBe(true);
    await sleep(30);

    expect(received.gui).toEqual(['a', 'b']);
    expect(received.userscript).toEqual(['getFen']);
    expect([...storage.data.keys()].filter(x => x.startsWith('commlink-packet-'))).toEqual([]);
}

describe('current userscript and GUI', () => {
    test('exchange packets and clean up', async () => {
        await exchange(connect(UserscriptLink, GuiLink));
    });

    test('work without a value change listener', async () => {
        await exchange(connect(UserscriptLink, GuiLink, { bell: false }));
    });

    test('a handler returning nothing runs once and still answers', async () => {
        const link = connect(UserscriptLink, GuiLink);

        await link.userscript.commands.silent('x');
        await sleep(100);

        expect(link.received.gui.filter(x => x === 'x').length).toBeLessThanOrEqual(3); // one per send attempt
        expect([...link.storage.data.keys()].filter(x => x.startsWith('commlink-packet-'))).toEqual([]);
    });

    test('the bell slows idle polling and still delivers quickly', async () => {
        const link = connect(UserscriptLink, GuiLink);

        await exchange(link);
        await sleep(600); // past the fast window

        const before = link.storage.calls.listValues;
        await sleep(1000);

        // Two receivers at 100ms; polling every 10ms would be close to 200
        expect(link.storage.calls.listValues - before).toBeLessThan(40);

        const start = Date.now();
        await link.userscript.commands.updateBoardFen('c');
        expect(Date.now() - start).toBeLessThan(60);
        expect(link.storage.data.has(BELL_KEY)).toBe(true);
    }, 10000);

    test('keeps polling quickly for a peer that never rings', async () => {
        const link = connect(UserscriptLink, GuiLink);
        const { storage } = link;

        await sleep(600);
        // A packet as written by an older version: no bell flag, no bell
        storage.data.set('commlink-packet-old', JSON.stringify(
            { sender: 'frontend_x', id: 'old', command: 'updateBoardFen', data: 'legacy', date: Date.now() }));
        await until(() => link.received.gui.includes('legacy'));

        expect(link.gui.getPollDelay()).toBeLessThanOrEqual(10);
    });

    test('does not re-create a packet its sender has removed', async () => {
        const link = connect(UserscriptLink, GuiLink);

        await link.gui.editPacket({ id: 'gone', result: true });
        await link.userscript.editPacket({ id: 'gone', result: true });

        expect(link.storage.data.has('commlink-packet-gone')).toBe(false);
    });
});

describe.skipIf(!previous)('mixed versions', () => {
    test('old userscript with the new GUI', async () => {
        await exchange(connect(previous.userscript, GuiLink));
    });

    test('new userscript with the old GUI', async () => {
        await exchange(connect(UserscriptLink, previous.gui));
    });
});
