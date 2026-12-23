import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { state, stubModules } from './stubs.mjs';

stubModules({
    './main.js': `export const mainWindow = {
        isDestroyed: () => false,
        webContents: { send: (channel, payload) => globalThis.testState.sent.push({ channel, payload }) }
    };`
});

// Never collide with a server which is really running on 2800
let httpServer;
const listen = http.Server.prototype.listen;
http.Server.prototype.listen = function (_port, host) {
    httpServer = this;
    return listen.call(this, 0, host);
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnichess-test-'));
const enginePath = path.join(dir, 'fake-engine');
fs.writeFileSync(enginePath, `#!${process.execPath}
require('readline').createInterface({ input: process.stdin }).on('line', l => console.log('info string got ' + l));
`, { mode: 0o700 });

state.store.set('chessEngines', [{ title: 'Fake', name: 'fake-engine', path: enginePath, engineId: 'fake' }]);

const { default: WebSocket } = await import('ws');
const server = await import('../backend/server.js');
const engine = await import('../backend/engine.js');

let ws;
const lines = [];
const identifier = instanceId => ({ engineId: 'fake', profileName: 'default', instanceId });
const send = (command, instanceId = '1', extra = {}) =>
    ws.send(JSON.stringify({ type: 'uci', msg: { command, ...identifier(instanceId), ...extra } }));
const toasts = () => state.sent.filter(s => s.channel === 'toast').map(s => s.payload.text);
const alive = instanceId => engine.findAliveEngineObj(identifier(instanceId));

async function waitFor(check) {
    for(let i = 0; i < 300; i++) {
        if(check()) return;
        await new Promise(r => setTimeout(r, 10));
    }
    assert.fail(`timed out: ${check}`);
}

before(async () => {
    server.startLocalWSS();
    await once(httpServer, 'listening');
    ws = new WebSocket(`ws://127.0.0.1:${httpServer.address().port}`, { origin: 'http://localhost' });
    ws.on('message', m => lines.push(JSON.parse(m).msg?.line));
    await once(ws, 'open');
});

after(() => {
    engine.killAllEngines();
    ws.close();
    server.stopLocalWSS();
    fs.rmSync(dir, { recursive: true, force: true });
});

test('commands sent during startup arrive in order, moves suffix tracked', async () => {
    const fen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';

    send('uci');
    send(`position fen ${fen} moves e7e5 g1f3`);
    send('go depth 1');

    await waitFor(() => lines.includes('info string got go depth 1'));
    assert.deepEqual(lines.filter(Boolean).map(l => l.slice('info string got '.length)),
        ['uci', `position fen ${fen} moves e7e5 g1f3`, 'go depth 1']);
    assert.equal(alive('1').currentFen, fen);
    assert.deepEqual(alive('1').currentMoves, ['e7e5', 'g1f3']);
});

test('command length cap is 8192 and control characters are rejected', async () => {
    const head = 'position startpos moves ';
    const long = head + 'a'.repeat(8192 - head.length);

    send(long);
    await waitFor(() => lines.includes('info string got ' + long));

    send(long + 'a');
    await waitFor(() => toasts().some(t => t.includes('Command too long')));
    send('isready\nquit');
    await waitFor(() => toasts().some(t => t.includes('forbidden control characters')));
    ws.send('x'.repeat(16385));
    await waitFor(() => toasts().some(t => t.includes('oversized')));
});

test('a nameless profile is rejected and stop does not launch', async () => {
    send('isready', '2', { profileName: '' });
    await waitFor(() => toasts().some(t => t.includes('Profile name')));

    send('stop', '3');
    send('isready', '1');
    await waitFor(() => lines.includes('info string got isready'));
    assert.equal(alive('3'), undefined);
});

test('close waits for an engine which is still starting', async () => {
    send('isready', '4');
    ws.send(JSON.stringify({ type: 'closeEnginesByIdentifier', msg: { type: 'instanceId', identifier: '4' } }));

    await waitFor(() => toasts().some(t => t.includes('closed by client')));
    assert.equal(alive('4'), undefined);
});

test('button options are not saved and strings stay verbatim', () => {
    const id = { savedOptionsIdentifierKey: 'k' };

    assert.equal(engine.saveEngineOptions('setoption name Clear Hash', id), false);
    engine.saveEngineOptions('setoption name Book value 007', id);
    assert.deepEqual(state.store.get('savedEngineOptions').k, { Book: '007' });
});

test('directories are not accepted as engines', async () => {
    assert.match(await engine.addEngine({ path: dir, name: 'dir' }), /not a folder/);
});

test('unknown origins are refused', async () => {
    const bad = new WebSocket(`ws://127.0.0.1:${httpServer.address().port}`, { origin: 'https://evil.example' });
    await once(bad, 'error');
});
