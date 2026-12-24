import { setProfileBubbleStatus } from '../gui/profiles.js';
import { createJuliaEngine } from '../../engines/Julia/juliaEngine.js';

export default async function loadEngine(profileName, engineName, attempt = 0) {
    const profileObj = await GET_PROFILE(profileName);

    if(this.instanceClosed) return;

    const profileChessEngine = engineName || profileObj.config.chessEngine;
    const isReload = attempt > 0;
    let alreadyRestarted = false;

    if(isReload) {
        setProfileBubbleStatus('error', profileName, 'Engine crashed and engine is trying to reload...');

        console.warn('RELOAD ATTEMPT', attempt, '-> Loading engine', engineName, profileName);
    }

    if(engineName && attempt > 10) {
        toast.warning(`Restarting the engine ${engineName} failed despite many attempts :(\n\nRefresh OmniChess!`);
        
        setProfileBubbleStatus('error', profileName, 'Engine crashed, could not restart it.');

        return;
    }

    const processEngineMessage = msg => {
        try {
            this.engineMessageProcessor(msg, profileName);
        } catch(e) {
            console.error('Engine', this.instanceID, profileName, 'error:', e);
        }
    };

    // Engines which finish loading later are tracked so that their worker and
    // poller can be disposed of when loading fails or the engine is closed
    const trackLoad = (worker, poll) => {
        const load = { worker, profileName, 'intervalId': poll ? setInterval(poll, 100) : null };

        this.pendingEngineLoads.add(load);

        return () => {
            clearInterval(load.intervalId);
            this.pendingEngineLoads.delete(load);
        };
    };

    function restartEngine(name, e) {
        this.abandonEngineLoads(profileName);

        if(alreadyRestarted) return;
        alreadyRestarted = true;

        setProfileBubbleStatus('warning', profileName, `Restarting the instance due to the error: ${e?.message}`);
        console.error(`Restarting the instance "${name}" due to the error:`, e);

        this.close(); // closing whole instance!
    }

    async function startGame(variant = 'chess') {
        const currentFen = await USERSCRIPT.instanceVars.fen.get(this.instanceID);
        const fen = currentFen || this.variantStartPosFen;

        await this.engineStartNewGame(variant, profileName);
        await WAIT_UNTIL_VAR(() => this.instanceReady || this.instanceClosed);

        if(this.instanceClosed) return;

        this.calculateBestMoves(fen, { 'skipValidityChecks': true, 'specificProfileName': profileName });
    }
    
    function loadStockfish(folderName, fileName = folderName) {
        const stockfish = new Worker(`../app/assets/engines/${folderName}/${fileName}.js`);

        this.engines.push({
            'type': profileChessEngine,
            'engine': (method, a) => stockfish[method](...a),
            'sendMsg': msg => stockfish.postMessage(msg),
            'worker': stockfish,
            profileName
        });

        stockfish.onmessage = e => {
            processEngineMessage(e.data);
        };

        startGame.bind(this)();

        stockfish.onerror = e => {
            restartEngine.bind(this)(folderName, e);
        };
    }

    function loadFairyStockfish() {
        const stockfish = new Worker(`../app/assets/engines/fairy-stockfish-nnue.wasm/stockfishWorker.js`);
        let stockfish_loaded = false;

        const finishLoad = trackLoad(stockfish, () => stockfish.postMessage({ method: 'omnichess_check_loaded' }));

        stockfish.onmessage = async e => {
            if(e.data === true) {
                if(stockfish_loaded) return;
                stockfish_loaded = true;
                finishLoad();

                this.engines.push({
                    'type': profileChessEngine,
                    'engine': (method, a) => stockfish.postMessage({ method: method, args: [...a] }),
                    'sendMsg': msg => stockfish.postMessage({ method: 'postMessage', args: [msg] }),
                    'worker': stockfish,
                    profileName
                });

                startGame.bind(this)(FORMAT_VARIANT(this.pV[profileName].chessVariant));
            } else if(e.data) {
                processEngineMessage(e.data);
            }
        };

        stockfish.onerror = e => {
            restartEngine.bind(this)('fairy-stockfish-nnue-wasm', e);
        };
    }

    function loadLilaStockfish(workerName, engineName) {
        const stockfish = new Worker(`../app/assets/engines/lila-stockfish/${workerName}.js`, { type: 'module' });
        let stockfish_loaded = false;

        const finishLoad = trackLoad(stockfish, () => stockfish.postMessage({ method: 'omnichess_check_loaded' }));

        stockfish.onmessage = async e => {
            if(e.data === true) {
                if(stockfish_loaded) return;
                stockfish_loaded = true;
                finishLoad();

                this.engines.push({
                    'type': profileChessEngine,
                    'engine': (method, a) => stockfish.postMessage({ method: method, args: [...a] }),
                    'sendMsg': msg => stockfish.postMessage({ method: 'uci', args: [msg] }),
                    'worker': stockfish,
                    profileName
                });

                startGame.bind(this)('chess');
            } else if(e.data) {
                processEngineMessage(e.data);
            }
        };

        stockfish.onerror = e => {
            restartEngine.bind(this)(engineName, e);
        };
    }

    function loadLc0() {
        const lc0 = new Worker('../app/assets/engines/zerofish/zerofishWorker.js', { type: 'module' });
        let lc0_loaded = false;

        const finishLoad = trackLoad(lc0, () => lc0.postMessage({ method: 'omnichess_check_loaded' }));

        lc0.onmessage = async e => {
            if(e.data === true && !lc0_loaded) {
                lc0_loaded = true;
                finishLoad();

                this.engines.push({
                    'type': profileChessEngine,
                    'engine': (method, a) => lc0.postMessage({ method: method, args: [...a] }),
                    'sendMsg': msg => lc0.postMessage({ method: 'zero', args: [msg] }),
                    'worker': lc0,
                    profileName
                });

                await this.setEngineWeight(this.pV[profileName].lc0WeightName, profileName);
    
                startGame.bind(this)();
            } else if(e.data) {
                processEngineMessage(e.data);
            }
        };

        lc0.onerror = e => {
            restartEngine.bind(this)('lc0', e);
        };
    }

    function loadFusion() {
        const Fusion = new Worker('../app/assets/engines/Fusion/fusionWorker.js', { type: 'module' });
        let fusion_loaded = false;

        const finishLoad = trackLoad(Fusion, () => Fusion.postMessage({ method: 'omnichess_check_loaded' }));

        Fusion.onmessage = async e => {
            if(e.data === true) {
                if(fusion_loaded) return;
                fusion_loaded = true;
                finishLoad();

                this.engines.push({
                    'type': profileChessEngine,
                    'engine': (method, a) => Fusion.postMessage({ method: method, args: [...a] }),
                    'sendMsg': msg => Fusion.postMessage({ method: 'uci', args: [msg] }),
                    'worker': Fusion,
                    profileName
                });
    
                startGame.bind(this)();
            } else if (e.data) {
                processEngineMessage(e.data);
            }
        };

        Fusion.onerror = e => {
            restartEngine.bind(this)('omnichess-fusion', e);
        };
    }

    function loadLozza(version) {
        const lozza = new Worker(`../app/assets/engines/Lozza/lozza-${version}.js`);

        lozza.onmessage = e => processEngineMessage(e.data);
        lozza.onerror = e => restartEngine.bind(this)('lozza-' + version, e);

        this.engines.push({
            'type': profileChessEngine,
            'engine': (method, a) => lozza[method](...a),
            'sendMsg': msg => lozza.postMessage(msg),
            'worker': lozza,
            profileName
        });

        startGame.bind(this)();
    }

    function loadJulia() {
        const julia = createJuliaEngine({
            createWorker: () => new Worker('../app/assets/engines/Julia/juliaWorker.js'),
            onMessage: processEngineMessage,
            onError: e => restartEngine.bind(this)('julia', e)
        });

        this.engines.push({
            'type': profileChessEngine,
            'engine': (method, a) => julia[method](...a),
            'sendMsg': msg => julia.postMessage(msg),
            'worker': julia,
            profileName
        });

        startGame.bind(this)();
    }

    function loadMaia3() {
        const maia = new Worker('../app/assets/engines/Maia3/omnichessWorker.js', { type: 'module' });
        let maia_loaded = false;

        const finishLoad = trackLoad(maia);

        maia.onmessage = async e => {
            if(e.data === true) {
                if(maia_loaded) return;
                maia_loaded = true;
                finishLoad();

                this.engines.push({
                    'type': profileChessEngine,
                    'engine': (method, a) => maia.postMessage({ method: method, args: [...a] }),
                    'sendMsg': msg => maia.postMessage({ method: 'uci', args: [msg] }),
                    'worker': maia,
                    profileName
                });
    
                startGame.bind(this)();
            } else if (e.data) {
                processEngineMessage(e.data);
            }
        };

        maia.onerror = e => {
            restartEngine.bind(this)('maia3', e);
        };
    }

    // Dispose of an earlier load of this profile which has not finished yet
    this.abandonEngineLoads(profileName);

    // When using loadStockfish(folderName, fileName), make sure the folder name
    // is exactly the same as the switch case string, since otherwise reloading wont work
    // "Maia 3" is the default
    switch(profileChessEngine) {
        case 'stockfish-19-lite-single':
            loadStockfish.bind(this)('stockfish-19-lite-single');
            break;

        case 'stockfish-18-single':
            loadStockfish.bind(this)('stockfish-18-single');
            break;

        case 'stockfish-18-lite-single':
            loadStockfish.bind(this)('stockfish-18-lite-single');
            break;

        case 'stockfish-17-single':
            loadStockfish.bind(this)('stockfish-17-single');
            break;

        case 'stockfish-17-lite-single':
            loadStockfish.bind(this)('stockfish-17-lite-single');
            break;

        case 'fairy-stockfish-nnue-wasm':
            loadFairyStockfish.bind(this)();
            break;

        case 'lozza-5':
            loadLozza.bind(this)(5);
            break;

        case 'lozza-9':
            loadLozza.bind(this)(9);
            break;

        case 'lc0':
            loadLc0.bind(this)();
            break;

        case 'julia':
            loadJulia.bind(this)();
            break;

        case 'omnichess-fusion':
            loadFusion.bind(this)();
            break;

        case 'maia3':
            loadMaia3.bind(this)();
            break;

        default:
            loadStockfish.bind(this)('stockfish-18-lite-single');
            break;
    }
}