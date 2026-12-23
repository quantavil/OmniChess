import { toast } from './util.js';
import { mainWindow } from './main.js';
import { WebSocketServer, WebSocket } from 'ws';
import http from 'http';
import CommandQueue from './commandQueue.js';

import { findAliveEngineObj, updateAliveEngineObjFen, killAllBy,
    saveEngineOptions, sendToProcess, startEngine, savedEngines } from './engine.js';

const PORT = 2800;
// The GUI sends 'position fen <fen> moves <m1> ...', which grows with the game
const MAX_COMMAND_LENGTH = 8192;
// Room for that command plus the JSON envelope and launch parameters
const MAX_PAYLOAD_LENGTH = 16384;
const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const ALLOWED_ORIGIN = [
    'http://localhost',
    'https://quantavil.github.io'
];

const clients = new Set();
let wssRef = null;
let warnedAboutMultipleClients = false;
const commandQueue = new CommandQueue();

function broadcastToClients(payloadObj) {
    const data = JSON.stringify(payloadObj);

    if(clients.size > 1 && !warnedAboutMultipleClients) {
        warnedAboutMultipleClients = true;
        toast('error', `Multiple GUI tabs connected! Please only use one at a time.`, 60000);
    }

    for(const ws of clients) {
        if(ws.readyState === WebSocket.OPEN) {
            try {
                ws.send(data);
            } catch (e) {
                console.error('Failed to send to a client:', e?.message);
            }
        }
    }
}

function getIdentifierKey(identifierObj) {
    // Straight concatenation collides: {profileName:'a', instanceId:'b1'} and
    // {profileName:'ab', instanceId:'1'} produced the same key, which made two
    // instances share an engine start lock and a console view.
    return JSON.stringify([identifierObj.engineId, identifierObj.profileName, identifierObj.instanceId]);
}

async function handleClientUciCommand(cmdObj) {
    const { engineId, profileName, instanceId, command, launchParams } = cmdObj;

    if(typeof engineId !== 'string')
        throw new Error('Invalid engine ID! Must be a string.');
    if(typeof instanceId !== 'string')
        throw new Error('Instance ID must be a string');
    if(typeof profileName !== 'string' || !profileName)
        throw new Error('Profile name must be a nonempty string');
    if(typeof command !== 'string')
        throw new Error('Command must be a string');
    if(/[\n\r&;|]/.test(command))
        throw new Error('Command contains forbidden control characters');
    if(command.length > MAX_COMMAND_LENGTH)
        throw new Error('Command too long');

    // savedEngineObj = e.g. { "title": "custom", "name": "lc0.exe", "path": "...", "engineId": "<sha256 hex>" }
    // Different from aliveEngineObj!
    const savedEngineObj = savedEngines.find(e => e.engineId === engineId);

    if(!savedEngineObj) {
        console.warn(`[server] Unknown engineId received from client: "${engineId}"`);
        toast('warning', `Web command ignored, such engine does not exist!\n(EngineID: "${engineId}")`, 1000);
        return;
    }

    const identifierObj = { engineId, profileName, instanceId };
          identifierObj.identifierKey = getIdentifierKey(identifierObj);
          identifierObj.savedOptionsIdentifierKey = `${identifierObj.profileName}_${engineId}`;
          identifierObj.launchParams = launchParams;

    const engineProcess = findAliveEngineObj(identifierObj)?.engineProcess;

    saveEngineOptions(command, identifierObj);

    if(!engineProcess?.stdin?.writable) {
        // A stop for an engine which isn't running must not launch a new process
        if(command.trim() === 'stop') return;

        const process = await startEngine(savedEngineObj.path, identifierObj); // includes logic to avoid spamming

        if(!process) {
            toast('error', `Something went wrong while starting the engine ID ${engineId}!`, 10000);
            return;
        }
    }

    // Only after startup, a not yet registered engine has nowhere to store this
    trackPosition(command, identifierObj);

    sendToProcess(command, identifierObj);
}

// currentFen stays a valid FEN: the base position. Moves played from it are kept apart,
// applying them would need move generation the server doesn't have.
function trackPosition(command, identifierObj) {
    const match = /^position\s+(?:startpos|fen\s+(.+?))(?:\s+moves(?:\s+(.*))?)?\s*$/.exec(command);
    if(!match) return;

    const moves = match[2]?.trim().split(/\s+/).filter(Boolean) ?? [];

    updateAliveEngineObjFen(match[1] ?? START_FEN, identifierObj, moves);
}

// Expects e.g. { "type": "uci", "msg": { "engineId": 12345, "profileName": "default", "command": "position startpos" } }
function onCommandReceived(remoteCommand) {
    if(typeof remoteCommand !== 'string' || remoteCommand.length > MAX_PAYLOAD_LENGTH) {
        toast('error', 'Rejected oversized or non-string payload', 10000);
        return;
    }

    try {
        const parsed = JSON.parse(remoteCommand);
        const { type, msg } = parsed;

        if(!type) throw new Error('Missing type field');

        switch (type) {
            case 'uci':
                // Async, so its throws land as rejections that this try/catch can't see.
                // Every input validation in handleClientUciCommand went unreported before.
                commandQueue.run(getIdentifierKey(msg), () => handleClientUciCommand(msg))
                    .catch(e => reportCommandFailure(remoteCommand, e));
                break;

            case 'getEngines':
                sendEnginesList();
                break;

            case 'closeEnginesByIdentifier': {
                const { identifier, type: field } = msg;
                // Waits for queued launches, so an engine still starting is closed too
                commandQueue.barrier(() => killAllBy(field, identifier, `All engines with ${field} "${identifier}" were closed by client`))
                    .catch(e => reportCommandFailure(remoteCommand, e));
                break;
            }

            default:
                throw new Error(`Unknown type: ${type}`);
        }

    } catch (e) {
        reportCommandFailure(remoteCommand, e);
    }
}

function reportCommandFailure(remoteCommand, e) {
    toast('error', `Failed to process remote command;\n\n${remoteCommand?.slice(0, 500)}\n\nReason: ${e?.message}`, 20000);
}

function emitListeningState(wss) {
    if(!mainWindow || mainWindow.isDestroyed()) return;

    const addressObj = wss.httpServer?.address();

    if(!addressObj) return;

    mainWindow.webContents.send('serverListening', {
        address: addressObj.address,
        family: addressObj.family,
        port: addressObj.port
    });
}

export function startLocalWSS() {
    // A recreated window (macOS activate) missed the one-shot 'listening' event and
    // would sit on OFFLINE forever, so just re-announce instead of binding twice
    if(wssRef) {
        emitListeningState(wssRef);
        if(clients.size > 0) wssRef.onClientChange?.(true);

        return wssRef;
    }

    const server = http.createServer((req, res) => {
        req.socket.destroy();
    });

    const wss = new WebSocketServer({ noServer: true, maxPayload: 65536, perMessageDeflate: false });
    wss.httpServer = server;

    server.on('upgrade', (request, socket, head) => {
        const origin = request.headers.origin || 'unknown';

        // http drops its own listener on upgrade, a reset here would otherwise throw
        socket.on('error', err => console.error('[server] upgrade socket error:', err?.message));

        if(ALLOWED_ORIGIN?.length > 0 && !ALLOWED_ORIGIN.includes(origin)) {
            if(wss.onUnauthorized) wss.onUnauthorized(origin);

            socket.destroy();

            return;
        }

        wss.handleUpgrade(request, socket, head, (ws) => {
            wss.emit('connection', ws, request);
        });
    });

    wss.on('connection', (ws, request) => {
        clients.add(ws);

        if(wss.onClientChange) wss.onClientChange(true, request.headers.origin);

        ws.on('message', (msg) => {
            onCommandReceived(msg.toString());
        });

        ws.on('close', () => {
            clients.delete(ws);

            if(clients.size <= 1) warnedAboutMultipleClients = false;
            if(clients.size === 0) wss.onClientChange?.(false);
        });

        // ws requires this, without it a client resetting mid-frame throws
        ws.on('error', err => {
            console.error('[server] client socket error:', err?.message);
            clients.delete(ws);
        });
    });

    wss.httpServer.on('listening', () => emitListeningState(wss));

    wss.onClientChange = (isConnected, origin) => {
        if(!mainWindow || mainWindow.isDestroyed()) return;

        mainWindow.webContents.send('serverClientChange', {
            isConnected,
            origin
        });
    };

    wss.onUnauthorized = (origin) => {
        if(!mainWindow || mainWindow.isDestroyed()) return;

        mainWindow.webContents.send('serverUnauthorized', {
            origin
        });
    };

    // Emitted asynchronously, so with no listener EADDRINUSE takes the process down
    // and the window is left showing OFFLINE forever
    server.on('error', err => {
        const reason = err?.code === 'EADDRINUSE'
            ? `Port ${PORT} is already in use, is another copy of OmniChess running?`
            : `Server error: ${err?.message}`;

        console.error('[server]', reason);
        toast('error', reason, 20000);
    });

    server.listen(PORT, '127.0.0.1');

    wssRef = wss;

    return wss;
}

export function stopLocalWSS() {
    if(!wssRef) return;

    for(const ws of clients) {
        try { ws.close(); } catch (e) {}
    }

    clients.clear();
    warnedAboutMultipleClients = false;

    wssRef.close();
    wssRef.httpServer?.close();
    wssRef = null;
}

// This doesnt use instanceId, so it will be sent to every OmniChess instance
// might cause issues later on but right now doesn't seem to be a big deal!
export function sendEnginesList() {
    broadcastToClients({ type: 'enginesList', msg: savedEngines });
}

// Called from engine.js
export function sendUciLineToClient(line, engineId, profileName, instanceId) {
    if(!profileName) {
        console.error('No profileName given to send UCI line function, cannot send!'); return; }
    if(!engineId) {
        console.error('No engineId given to send UCI line function, cannot send!'); return; }
    if(!instanceId) {
        console.error('No instanceId given to send UCI line function, cannot send!'); return; }

    // Expects e.g. { "type": "uci", "msg": { "line": "info depth 12...", "engineId": 12345, "profileName": "default", "instanceId": "100" } }
    broadcastToClients({
        type: 'uci', msg: { line, engineId, profileName, instanceId }
    });
}

// Called from engine.js
// Expected death certificate includes reason, fen, profileName, engineId and instanceId
export function sendEngineDeathCertificateToClient(reason = 'not given', fen, engineId, profileName, instanceId) {
    if(!profileName) {
        console.error('No profileName given to sendEngineDeathCertificate function, cannot send!'); return; }
    if(!instanceId){
        console.error('No instanceId given to sendEngineDeathCertificate function, cannot send!'); return; }

    broadcastToClients({
        'type': 'engineStatusUpdate',
        'msg': {
            'statusType': 'engineDeathCertificate',
            reason, fen, engineId, profileName, instanceId
        }
    });
}