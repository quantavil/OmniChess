import { test, expect, beforeAll, mock } from 'bun:test';
import { appPath, settle } from './helpers/env.js';

let engineStartNewGame, updateSettings, renderFeedback, loadEngine, Interface, OmniChessInstance, MoveEvaluator, dynamicOptions;
const evaluated = [];

beforeAll(async () => {
    mock.module(appPath('gui/elementDeclarations.js'), () => ({
        dynamicSettingsContainer: null, dynamicEngineSettingNoResultText: null,
        omnichessInstanceContainer: null, settingsContainerElem: null
    }));
    mock.module(appPath('OmniChessWebSocketClient.js'), () => ({ sendUciToExternalEngine: () => {}, closeAllExternalEnginesWithId: () => {} }));
    mock.module(appPath('instanceManager.js'), () => ({ removeInstance: () => {} }));
    mock.module(appPath('gui/domInputs.js'), () => ({ setInputValue: () => {}, initializeSettingInputElem: () => {} }));
    mock.module(appPath('gui/settings.js'), () => ({ scheduleSettingsUpdate: () => {} }));
    mock.module(appPath('gui/domDropdown.js'), () => ({ initializeDropdown: () => {} }));
    mock.module(appPath('MoveEvaluator.js'), () => ({ default: class {
        resultLabels = [];
        eval(move) { evaluated.push(move); }
    } }));

    engineStartNewGame = (await import('../app/assets/js/instance/engineStartNewGame.js')).default;
    updateSettings = (await import('../app/assets/js/instance/updateSettings.js')).default;
    renderFeedback = (await import('../app/assets/js/instance/renderFeedback.js')).default;
    loadEngine = (await import('../app/assets/js/instance/loadEngine.js')).default;
    Interface = (await import('../app/assets/js/instance/Interface.js')).default;
    dynamicOptions = await import('../app/assets/js/gui/dynamicEngineOptions.js');
});

const configKeys = new Proxy({}, { get: (_, key) => key });

test('a new match restarts every loaded profile', async () => {
    const sent = [];
    const instance = {
        configKeys,
        pV: { a: {}, b: {} },
        getConfigValue: async key => key === 'moveSuggestionAmount' ? 3 : 2000,
        getEngineName: async () => 'stockfish-18-lite-single',
        clearHistoryVariables: () => {},
        isEngineCalculating: () => false,
        sendMsgToEngine: (msg, profile) => sent.push([profile, msg]),
        setEngineMultiPV: (amount, profile) => expect(profile).toBeString(),
        setEngineShowWDL: () => {},
        setEngineVariant: () => {},
        setEngineElo: () => {}
    };
    globalThis.GET_PROFILES = async () => [];
    instance.getConfigValue = async key => key === 'enableAdvancedElo' ? false : 3;

    await engineStartNewGame.call(instance);

    for(const profile of ['a', 'b'])
        expect(sent.filter(x => x[0] === profile).map(x => x[1])).toEqual(['isready', 'uci', 'ucinewgame', 'position startpos', 'd']);
});

test('a disabled unrelated profile does not swallow the settings update', async () => {
    const killed = [], nodes = {};
    const instance = {
        configKeys,
        pV: { off: {}, on: nodes },
        getConfigValue: async () => null,
        killEngine: name => killed.push(name)
    };
    globalThis.GET_PROFILES = async () => [
        { name: 'off', config: { engineEnabled: false } },
        { name: 'on', config: { engineEnabled: true } }
    ];

    await updateSettings.call(instance, { data: { key: 'engineNodes', value: 500, profile: { name: 'on' } } });

    expect(killed).toEqual(['off']);
    expect(nodes.engineNodes).toBe(500);

    // A profile which was never loaded has nothing to update
    await updateSettings.call(instance, { data: { key: 'engineNodes', value: 5, profile: { name: 'unloaded' } } });
});

test('feedback skips unloaded profiles instead of aborting', async () => {
    evaluated.length = 0;
    const lastFen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    const nextFen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
    const instance = {
        configKeys,
        pV: { loaded: { lastFen, activeFeedbackDisplays: [] } },
        getConfigValue: async key => key === 'enableMoveRatings',
        getPlayerColor: async () => 'w',
        isFenChangeLogical: () => true
    };
    globalThis.GET_PROFILES = async () => [
        { name: 'unloaded', config: { enableMoveRatings: true } },
        { name: 'loaded', config: { enableMoveRatings: true } }
    ];

    await renderFeedback.call(instance, nextFen);

    expect(evaluated).toEqual([['e2', 'e4']]);
});

test('square listeners are removed with their markings, others stay', () => {
    const other = () => {}, mine = () => {};
    const BoardDrawer = { customActivityListeners: [{ square: 'e2', cb: mine }, { square: 'e2', cb: other }] };
    const instance = { BoardDrawer, pV: { a: { activeSquareListeners: [mine], activeGuiMoveMarkings: [] } } };

    new Interface(instance).removeMarkings(null, 'test');

    expect(BoardDrawer.customActivityListeners).toEqual([{ square: 'e2', cb: other }]);
});

test('a timed out options waiter is dropped', async () => {
    await expect(dynamicOptions.onDynamicOptionsReady('p', 5)).rejects.toThrow('Timeout');
    const second = dynamicOptions.onDynamicOptionsReady('p', 50);
    dynamicOptions.setDynamicOptionsReady('p');
    await second;
});

class FakeWorker {
    static all = [];
    constructor(url) { this.url = url; this.messages = []; FakeWorker.all.push(this); }
    postMessage(msg) { this.messages.push(msg); }
    terminate() { this.terminated = true; }
}

async function engineFixture() {
    globalThis.Worker = FakeWorker;
    globalThis.USERSCRIPT = { instanceVars: { fen: { get: async () => 'fen' } } };
    FakeWorker.all.length = 0;

    const { default: Instance } = await import('../app/assets/js/OmniChessInstance.js');
    const instance = Object.create(Instance.prototype);

    Object.assign(instance, {
        engines: [], pendingEngineLoads: new Set(), pV: { default: {} }, freezeEngineKilling: {},
        Interface: { removeMarkings: () => {} },
        engineStartNewGame: async () => {}, calculateBestMoves: () => {},
        instanceReady: true
    });
    globalThis.GET_PROFILE = async () => ({ config: {} });

    return instance;
}

test('Stockfish 19 Lite loads from its own folder', async () => {
    const instance = await engineFixture();

    await loadEngine.call(instance, 'default', 'stockfish-19-lite-single');
    await settle();

    expect(FakeWorker.all.map(x => x.url)).toEqual(['../app/assets/engines/stockfish-19-lite-single/stockfish-19-lite-single.js']);
    expect(GET_HUMAN_READABLE_ENGINE_NAME('stockfish-19-lite-single')).toBe('Stockfish 19 Lite');
});

test('closing an engine during its load handshake stops the worker and poller', async () => {
    const instance = await engineFixture();

    await loadEngine.call(instance, 'default', 'fairy-stockfish-nnue-wasm');
    const worker = FakeWorker.all[0];
    instance.killEngine('default');
    const sent = worker.messages.length;
    await new Promise(resolve => setTimeout(resolve, 250));

    expect(worker.terminated).toBe(true);
    expect(worker.messages.length).toBe(sent);
    expect(instance.pendingEngineLoads.size).toBe(0);
    expect(instance.pV.default).toBeUndefined();
});

test('a second load of a profile replaces the unfinished first one', async () => {
    const instance = await engineFixture();

    await loadEngine.call(instance, 'default', 'fairy-stockfish-nnue-wasm');
    await loadEngine.call(instance, 'default', 'fairy-stockfish-nnue-wasm');

    expect(FakeWorker.all.map(x => !!x.terminated)).toEqual([true, false]);
    expect(instance.pendingEngineLoads.size).toBe(1);
    instance.abandonEngineLoads();
});

test('closing by index removes the profile variables', async () => {
    const instance = await engineFixture();
    instance.engines.push({ profileName: 'default', worker: new FakeWorker('x') });

    instance.killEngine(0);

    expect(instance.pV.default).toBeUndefined();
});

test('elo 2900 maps to the full skill level', () => {
    expect([GET_SKILL_FROM_ELO(2850), GET_SKILL_FROM_ELO(2900)]).toEqual([19, 20]);
});
