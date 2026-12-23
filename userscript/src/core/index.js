import { state } from '../state.js';

import {
    getBoardElem,
    getPieceElem,
    getSquareElems,
    getChessVariant,
    getPieceElemFen,
    getPieceElemCoords,
    getBoardDimensions,
    isMutationNewMove,
    getMutationTurn,
    getSiteData,
    supportedSites,
    addSupportedChessSite,
    resetCachedValues,
    getBoardOrientation,
    getBoardMatrix,
    isPawnPromotion,
    filterInvisibleElems,
    convertPieceStrToFen,
    getBoardPiece,
    getPlayerColor,
    getSiteTurn,
    hasPendingPremove
} from '../adapters/index.js';

import {
    backendConfig,
    domain,
    pieceNameToFen,
    configKeys,
    getConfigValue,
    setConfigValue,
    setGmConfigValue,
    getGmConfigValue,
    debugModeActivated,
    runningOnDevPage,
    getUniqueID,
    commLinkInstanceID,
    instanceVars,
    config,
    runningOnBackend,
    isDevPage,
    getCurrentBackendURL,
    constructBackendURL,
    dbValues
} from '../utils/config.js';

import {
    makeMove,
    getPieceAmount
} from './autoMove.js';

import {
    lastBoardRanks,
    lastBoardFiles,
    lastBoardSize,
    lastPieceSize,
    chessBoardElem,
    setChessBoardElem,
    extractElemTransformData,
    getElemCoordinatesFromTransform,
    getElemCoordinatesFromLeftBottomPercentages,
    getElemCoordinatesFromLeftTopPixels,
    getBoardDimensionsFromSize,
    chessCoordinatesToIndex,
    chessCoordinatesToMatrixIndex,
    chessCoordinatesToDomIndex,
    indexToChessCoordinates,
    fenCoordArrToDomCoord
} from '../utils/coordinates.js';

import {
    BoardDrawer,
    setBoardDrawer,
    activeGuiMoveMarkings,
    activeMetricRenders,
    activeFeedback,
    getArrowStyle,
    clearMetricRenders,
    renderMetrics,
    clearFeedback,
    displayFeedback,
    maybeAnnounceMarkingsToPage,
    boardUtils,
    clearVisuals,
    getCanvasPixelColor,
    canvasHasPixelAt
} from '../drawing/drawing.js';

import {
    checkAndExposeSandbox
} from '../utils/sandbox.js';

import {
    createInputListener,
    applyAssistanceConcealment,
    toggleConcealAssistance
} from '../utils/input.js';

import {
    gameTracker,
    commitBoard,
    getFen,
    getPieceChangeAmount,
    getBoardSquareChangeAmount,
    getFenPieceColor,
    getFenPieceOppositeColor
} from '../utils/fen.js';

import {
    addMovesOnDemandListeners
} from '../utils/pathfinding.js';

import {
    setupCommLink
} from './comm.js';

// Parity Exports
export {
    backendConfig,
    domain,
    pieceNameToFen,
    configKeys,
    getConfigValue,
    setConfigValue,
    setGmConfigValue,
    getGmConfigValue,
    debugModeActivated,
    runningOnDevPage,
    getUniqueID,
    commLinkInstanceID,
    instanceVars,
    dbValues,
    isPawnPromotion,
    filterInvisibleElems,
    convertPieceStrToFen,
    getBoardOrientation,
    getBoardMatrix,
    getFenPieceColor,
    getFenPieceOppositeColor
};

export {
    lastPieceSize,
    extractElemTransformData,
    getElemCoordinatesFromTransform,
    getElemCoordinatesFromLeftBottomPercentages,
    getElemCoordinatesFromLeftTopPixels,
    getBoardDimensionsFromSize,
    chessCoordinatesToIndex,
    chessCoordinatesToMatrixIndex,
    indexToChessCoordinates,
    fenCoordArrToDomCoord
};

export {
    getCanvasPixelColor,
    canvasHasPixelAt,
    clearVisuals,
    boardUtils,
    renderMetrics,
    displayFeedback,
    clearFeedback,
    BoardDrawer,
    activeGuiMoveMarkings
};

// Register dynamic state providers immediately
state.getBoardDimensions = getBoardDimensions;
state.getPieceElem = getPieceElem;
state.getBoardOrientation = getBoardOrientation;

// Global initialization check logic runs immediately
checkAndExposeSandbox();

const blacklistedURLs = [
    constructBackendURL(backendConfig?.hosts?.prod),
    constructBackendURL(backendConfig?.hosts?.dev),
    'https://www.chess.com/play',
    'https://lichess.org/',
    'https://chess.org/',
    'https://papergames.io/en/chess',
    'https://playstrategy.org/',
    'https://www.pychess.org/',
    'https://www.coolmathgames.com/0-chess'
];

let boardObserver = null;
let dumbBoardObservingInterval = null;
let lastMutationObservationDate = 0;
let lastBoardOrientation = null;
let lastPlayerColor = null;
let lastMutationObsProcessedTurn = null;
let isCheckingBackendReady = false;
let backendTabOpenedOnceAlready = false;
let keepAliveLoop = null;
let settleTimer = null;
let mutationSettleTimer = null;
let positionRevision = 0;
let newMatchPending = false;
let turnMismatchSince = 0;
const premove = { pending: false, awaitingClockSync: false };

const BACKEND_WAIT_MS = 5000;
const SETTLE_DELAY_MS = 100;
const TURN_MISMATCH_MS = 150;

export const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function displayImportantNotification(title, text) {
    if(typeof GM_notification === 'function') {
        GM_notification({ title: title, text: text });
    } else {
        alert(`[${title}]` + '\n\n' + text);
    }
}

async function processBoardPosition(currentFullFen = getFen(), isNewMatch = false) {
    const revision = ++positionRevision;

    state.lastCalculatedFullFen = currentFullFen;
    state.lastMoveRequestTime = Date.now();
    newMatchPending ||= isNewMatch;

    clearVisuals(true);

    boardUtils.setBoardDimensions(getBoardDimensions());

    if(!state.commLink) return;

    await checkBoardOrientationChange();

    // A newer position arrived while waiting, do not send this one after it
    if(revision !== positionRevision) return;

    if(newMatchPending) {
        newMatchPending = false;
        resetCachedValues();

        state.matchFirstSuggestionGiven = false;

        state.commLink.commands.newMatchStarted();
    }

    instanceVars.fen.set(commLinkInstanceID, currentFullFen);
    state.commLink.commands.updateBoardFen(currentFullFen);
}
state.processBoardPosition = processBoardPosition;

function publishTurn() {
    const turn = gameTracker.current?.turn;

    if(turn) instanceVars.turn.set(commLinkInstanceID, turn);
}

// Used by the restart trigger: forget the tracked game and read the board again
async function restartInstance() {
    gameTracker.reset();
    state.lastCalculatedFullFen = null;
    state.matchFirstSuggestionGiven = false;

    clearVisuals();
    commitBoard();
    publishTurn();
    instanceVars.fen.set(commLinkInstanceID, getFen());

    await state.commLink.commands.forceInstanceRestart();
}
state.restartInstance = restartInstance;

// The clock or move list corrects a guessed turn, or one that premoves left out of sync
function syncTurnWithSite(basicFen) {
    const current = gameTracker.current;
    const siteTurn = current?.basic === basicFen ? getSiteTurn() : null;

    if(siteTurn && siteTurn === current.turn) premove.awaitingClockSync = false;

    const isTrusted = current?.turnSource !== 'guess' && !premove.awaitingClockSync;

    if(!siteTurn || siteTurn === current.turn || isTrusted) {
        turnMismatchSince = 0;
        return;
    }

    // Clocks can lag behind the pieces, only act on a lasting mismatch
    turnMismatchSince ||= Date.now();

    if(Date.now() - turnMismatchSince < TURN_MISMATCH_MS) return;

    turnMismatchSince = 0;
    premove.awaitingClockSync = false;

    gameTracker.setTurn(siteTurn);
    publishTurn();
    processBoardPosition();
}

function scheduleSettleCheck(turn) {
    if(settleTimer) return;

    settleTimer = setTimeout(() => {
        settleTimer = null;

        if(!state.isUserMouseDown) determineBoardPositionValidity(turn);
    }, SETTLE_DELAY_MS);
}

function determineBoardPositionValidity(mutationTurn) {
    // Queued premoves show pieces where they have not moved yet, wait for the real position
    if(hasPendingPremove()) {
        premove.pending = true;
        turnMismatchSince = 0;
        return;
    }

    if(premove.pending) {
        premove.pending = false;
        premove.awaitingClockSync = true;
    }

    // A flip changes the coordinate mapping even when the position stays the same
    checkBoardOrientationChange().catch(() => {});

    const basicFen = getFen(true);

    if(state.boardUnsettled) return scheduleSettleCheck(mutationTurn);

    if(getPieceAmount() === 0) {
        state.lastCalculatedFullFen = null;
        return;
    }

    if(basicFen === state.lastCalculatedFullFen?.split(' ', 1)[0]) return syncTurnWithSite(basicFen);

    turnMismatchSince = 0;

    const pieceAmountChange = getPieceChangeAmount(state.lastCalculatedFullFen, basicFen);
    const squareChangeAmount = getBoardSquareChangeAmount(state.lastCalculatedFullFen, basicFen);

    // A piece vanished without arriving anywhere: a half rendered capture
    if(pieceAmountChange === -1 && squareChangeAmount === 1) return;

    if(state.lastCalculatedFullFen !== null) state.moveRetryCount = 0;

    const update = commitBoard(mutationTurn);

    if(!update) return;

    publishTurn();
    processBoardPosition(getFen(), update.isNewGame);
}

function observeNewMoves() {
    if(boardObserver?.disconnect) boardObserver.disconnect();
    if(dumbBoardObservingInterval) clearInterval(dumbBoardObservingInterval);

    dumbBoardObservingInterval = setInterval(() => {
        if(state.isUserMouseDown) return;
        determineBoardPositionValidity(lastMutationObsProcessedTurn || getBoardOrientation());
    }, 1000);

    boardObserver = new MutationObserver(mutationArr => {
        if(state.isUserMouseDown) return;
        try {
            lastMutationObservationDate = Date.now();

            // Without cgKey the piece positions are only readable once animations have ended
            if(state.cgKeyHidden) {
                clearTimeout(mutationSettleTimer);
                mutationSettleTimer = setTimeout(() => {
                    if(!state.isUserMouseDown) determineBoardPositionValidity(lastMutationObsProcessedTurn);
                }, SETTLE_DELAY_MS);
            }

            const mutationMoveArr = isMutationNewMove(mutationArr); // returns [isNewMove, turn]
            const isNewMove = mutationMoveArr?.[0];
            let turn = mutationMoveArr?.[1];

            if(turn) lastMutationObsProcessedTurn = turn;

            if(!isNewMove) return;

            determineBoardPositionValidity(turn);
        } catch(e) {
            if(debugModeActivated) console.error(e);
        }
    });

    boardObserver.observe(state.chessBoardElem, { childList: true, subtree: true, attributes: true });
}

async function checkBoardOrientationChange(forceUpdate = false) {
    const boardOrientation = getBoardOrientation();
    const playerColor = getPlayerColor();

    // The player can be identified later than the board, without any flip
    if(playerColor !== lastPlayerColor) {
        lastPlayerColor = playerColor;
        instanceVars.playerColor.set(commLinkInstanceID, playerColor);
    }

    const boardOrientationChanged = lastBoardOrientation !== boardOrientation;
    const boardOrientationDiffers = state.BoardDrawer && state.BoardDrawer?.orientation !== boardOrientation;

    if(forceUpdate || boardOrientationChanged || boardOrientationDiffers) {
        lastBoardOrientation = boardOrientation;

        boardUtils.setBoardOrientation(boardOrientation);

        await state.commLink.commands.updateBoardOrientation(boardOrientation);
    }

    return boardOrientationChanged;
}

async function isOmniChessBackendReady() {
    const res = await state.commLink.commands.ping();

    return res ? true : false;
}

async function refreshSettings() {
    const config = GM_getValue(dbValues.OmniChessConfig);
    const profiles = config?.global?.profiles;

    if(typeof profiles != 'object') return;

    state.isMovesOnDemandActive = Object.keys(profiles).some(profileName =>
        profiles[profileName]?.movesOnDemand === true);
}

function isBoardDrawerNeeded() {
    const config = GM_getValue(dbValues.OmniChessConfig);

    const gP = config?.global?.profiles;
    const iP = config?.instance?.[commLinkInstanceID]?.profiles;

    const isGhost = config?.global?.[configKeys.isUserscriptGhost];
    if(isGhost) return false;

    const check = cfg => Object.values(cfg || {}).some(p =>
        p[configKeys.displayMovesOnExternalSite] ||
        p[configKeys.renderOnExternalSite] ||
        p[configKeys.feedbackOnExternalSite] ||
        p[configKeys.movesOnDemand]
    );

    if(gP && check(gP)) return true;
    if(iP && check(iP)) return true;

    return false;
}

async function start() {
    const pathname = window.location.pathname;

    // Seed the player, position and turn before the backend reads them
    lastPlayerColor = getPlayerColor();
    instanceVars.playerColor.set(commLinkInstanceID, lastPlayerColor);

    if(commitBoard()?.isNewGame) newMatchPending = true;

    publishTurn();
    instanceVars.fen.set(commLinkInstanceID, getFen());

    await state.commLink.commands.createInstance(commLinkInstanceID);

    if(isBoardDrawerNeeded()) {
        if(state.BoardDrawer) state.BoardDrawer?.terminate();

        setBoardDrawer(new UniversalBoardDrawer(state.chessBoardElem, {
            'window': window,
            'boardDimensions': getBoardDimensions(),
            'playerColor': getBoardOrientation(),
            'zIndex': Math.floor(Math.random() * (99 - 10 + 1)) + 10,
            'prepend': true,
            'debugMode': debugModeActivated,
            'adjustSizeByDimensions': domain === 'chess.com' && pathname?.includes('/variants'),
            'adjustSizeConfig': {
                'noLeftAdjustment': true
            }
        }));

        let boardMatrixAttempts = 0;
        const waitForBoardMatrix = setInterval(() => {
            boardMatrixAttempts++;
            if(state.lastBoardMatrix || boardMatrixAttempts > 100) {
                clearInterval(waitForBoardMatrix);

                if(state.lastBoardMatrix) {
                    addMovesOnDemandListeners();
                }
            }
        }, 50);
    }

    await checkBoardOrientationChange(true);

    refreshSettings();
    observeNewMoves();

    keepAliveLoop?.stop();
    keepAliveLoop = state.commLink.setIntervalAsync(async () => {
        await state.commLink.commands.createInstance(commLinkInstanceID);
    }, 1000);

    createInputListener(
        'concealAssistance',
        await getGmConfigValue('concealAssistanceTriggerCode'),
        toggleConcealAssistance
    );

    createInputListener(
        'instanceRestart',
        await getGmConfigValue('instanceRestartTriggerCode'),
        restartInstance
    );
}

function startWhenBackendReady() {
    if(isCheckingBackendReady) return;
    isCheckingBackendReady = true;

    const startedAt = Date.now();

    const interval = state.commLink.setIntervalAsync(async () => {
        if(await isOmniChessBackendReady()) {
            start();

            isCheckingBackendReady = false;
            interval.stop();
        } else if(!backendTabOpenedOnceAlready && Date.now() - startedAt >= BACKEND_WAIT_MS) {
            backendTabOpenedOnceAlready = true;

            const config = GM_getValue(dbValues.OmniChessConfig);
            const isGhost = config?.global?.[configKeys.isUserscriptGhost];

            const lastForceOpen = GM_getValue('lastForceOpenTime') || 0;
            const now = Date.now();

            if(!isGhost && (now - lastForceOpen > 10000)) {
                GM_setValue('lastForceOpenTime', now);
                const url = getCurrentBackendURL();
                const finalUrl = url.endsWith('/') ? url + 'app/' : url + '/app/';
                GM_openInTab(finalUrl, true);
            }
        }
    }, 100);
}

function initializeIfSiteReady() {
    const boardElem = getBoardElem();
    const firstPieceElem = getPieceElem();

    const bothElemsExist = boardElem && firstPieceElem;
    const isChessComImageBoard = domain === 'chess.com' && boardElem?.className.includes('webgl-2d');
    const boardElemChanged = state.chessBoardElem != boardElem;

    if((bothElemsExist || isChessComImageBoard) && boardElemChanged) {
        setChessBoardElem(boardElem);

        state.chessBoardElem.addEventListener('pointerdown', (e) => { if (e.isTrusted) state.isUserMouseDown = true; });
        state.chessBoardElem.addEventListener('mousedown', (e) => { if (e.isTrusted) state.isUserMouseDown = true; });
        state.chessBoardElem.addEventListener('touchstart', (e) => { if (e.isTrusted) state.isUserMouseDown = true; });

        if(!blacklistedURLs.includes(window.location.href)) {
            startWhenBackendReady();
        }
    }
}

// Side effects execution check:
if (!(runningOnBackend && !isDevPage)) {
    const releasePointer = () => { state.isUserMouseDown = false; };

    ['pointerup', 'mouseup', 'touchend', 'pointercancel', 'touchcancel']
        .forEach(type => window.addEventListener(type, releasePointer, true));
    window.addEventListener('blur', releasePointer);

    setupCommLink();

    if(typeof GM_registerMenuCommand === 'function') {
        GM_registerMenuCommand('[o] Open GUI Manually', e => {
            const url = getCurrentBackendURL();
            const finalUrl = url.endsWith('/') ? url + 'app/' : url + '/app/';
            GM_openInTab(finalUrl, true);
        }, 'o');

        GM_registerMenuCommand('[s] Start Manually', e => {
            if(state.chessBoardElem) {
                start();
            } else {
                displayImportantNotification('Failed to start manually', 'No chessboard element found!');
            }
        }, 's');

        GM_registerMenuCommand('[g] Get Moves Manually', e => {
            if(state.chessBoardElem) {
                commitBoard();
                publishTurn();
                processBoardPosition();
            } else {
                displayImportantNotification('Failed to get moves', 'No chessboard element found!');
            }
        }, 'g');

        GM_registerMenuCommand('[r] Render BoardDrawer Manually', e => {
            if(typeof state.BoardDrawer?.updateDimensions === 'function') {
                state.BoardDrawer.updateDimensions();
            } else {
                displayImportantNotification('Failed to render BoardDrawer', 'BoardDrawer not initialized or something else went wrong!');
            }
        }, 'r');

        if(typeof GM_setClipboard === 'function') {
            GM_registerMenuCommand('[c] Copy FEN to Clipboard', e => {
                if(state.chessBoardElem) {
                    GM_setClipboard(getFen());
                } else {
                    displayImportantNotification('Failed to get FEN', 'No chessboard element found!');
                }
            }, 'c');
        }
    }

    let checkIntervalTime = 100;
    let initInterval = null;

    function runInitializeLoop() {
        initializeIfSiteReady();
        const boardAttached = state.chessBoardElem && document.body.contains(state.chessBoardElem);
        const desiredInterval = boardAttached ? 1000 : 100;

        if (desiredInterval !== checkIntervalTime) {
            checkIntervalTime = desiredInterval;
            clearInterval(initInterval);
            initInterval = setInterval(runInitializeLoop, checkIntervalTime);
        }
    }
    initInterval = setInterval(runInitializeLoop, checkIntervalTime);
    setInterval(refreshSettings, 2500);
}
