import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { state, stubModules } from './stubs.mjs';

stubModules({
    'electron': `
        const t = globalThis.testState;
        t.handlers = new Map(); t.opened = [];
        export const app = { commandLine: { appendSwitch() {} }, on() {}, quit() {},
            requestSingleInstanceLock: () => true, whenReady: () => Promise.resolve() };
        export class BrowserWindow {
            constructor() {
                t.window = this;
                this.webContents = { mainFrame: {}, once() {}, on: (n, f) => { t['on:' + n] = f; },
                    send() {}, setWindowOpenHandler: f => { t.openHandler = f; } };
            }
            setMenu() {} loadFile() {} isDestroyed() { return false; }
        }
        export const dialog = {};
        export const ipcMain = { handle: (channel, handler) => t.handlers.set(channel, handler) };
        export const shell = { openExternal: async url => t.opened.push(url) };`,
    './server.js': `export const startLocalWSS = () => {}, stopLocalWSS = () => {}, sendEnginesList = () => {};`,
    './engine.js': `export const killAllEngines = () => {}, clearCache = () => {}, addEngine = () => {},
        getSavedEngines = () => ['ok'], renderEngineGrid = () => {}, removeEngine = () => {}, sendManualUciToEngine = () => {};`
});

await import('../backend/main.js');

const appUrl = pathToFileURL(path.join(import.meta.dirname, '..', 'ui', 'index.html')).href;
const eventFrom = url => {
    const sender = state.window.webContents;
    sender.mainFrame.url = url;
    return { sender, senderFrame: sender.mainFrame };
};

test('only the app page main frame may use IPC', () => {
    assert.equal(state.handlers.size, 9);

    for(const [channel, handler] of state.handlers) {
        assert.throws(() => handler(eventFrom('https://evil.example/')), /untrusted/, channel);
        assert.throws(() => handler({ ...eventFrom(appUrl), senderFrame: { url: appUrl } }), /untrusted/, channel);
        assert.throws(() => handler({ ...eventFrom(appUrl), sender: {} }), /untrusted/, channel);
    }

    return state.handlers.get('getSavedEngines')(eventFrom(appUrl)).then(r => assert.deepEqual(r, ['ok']));
});

test('openExternal allows only https without credentials', async () => {
    const open = url => state.handlers.get('openExternal')(eventFrom(appUrl), url);

    for(const url of ['file:///etc/passwd', 'http://example.com', 'javascript:alert(1)', 'https://a:b@example.com', 'nope', 5])
        await assert.rejects(open(url), /HTTPS/);

    await open('https://example.com/x');
    assert.deepEqual(state.opened, ['https://example.com/x']);
});

test('popups and navigation away are denied', () => {
    assert.deepEqual(state.openHandler(), { action: 'deny' });

    let prevented = 0;
    const event = { preventDefault: () => prevented++ };

    state['on:will-navigate'](event, 'https://example.com');
    state['on:will-navigate'](event, pathToFileURL('/tmp/other.html').href);
    assert.equal(prevented, 2);

    state['on:will-navigate'](event, appUrl);
    assert.equal(prevented, 2);
});
