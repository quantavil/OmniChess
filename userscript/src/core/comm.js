import { state } from '../state.js';
import {
    commLinkInstanceID,
    instanceVars,
    domain,
    configKeys,
    getConfigValue,
    dbValues
} from '../utils/config.js';
import {
    getChessVariant,
    getBoardOrientation,
    getPlayerColor,
    getBoardMatrix,
    hasPendingPremove
} from '../adapters/index.js';
import { getFen } from '../utils/fen.js';
import { chessCoordinatesToMatrixIndex } from '../utils/coordinates.js';
import { boardUtils, renderMetrics, displayFeedback } from '../drawing/drawing.js';
import { makeMove } from './autoMove.js';
import { createInputListener, toggleConcealAssistance, applyAssistanceConcealment } from '../utils/input.js';
import { CommLinkHandler } from './commLinkHandler.js';

// Suggestions for an older position can arrive after the board moved on
function withoutStaleMoves(markings) {
    if(!markings?.length || hasPendingPremove()) return markings;

    const board = getBoardMatrix();

    if(state.boardUnsettled || !board.some(row => row.some(x => x !== 1))) return markings;

    return markings.filter(marking => {
        const from = marking?.player?.[0];

        if(!from || from.includes('@')) return true;

        const [x, y] = chessCoordinatesToMatrixIndex(from);

        return board[y]?.[x] !== 1;
    });
}

export function setupCommLink() {
    const CommLink = new CommLinkHandler(`frontend_${commLinkInstanceID}`, {
        'singlePacketResponseWaitTime': 250,
        'maxSendAttempts': 3,
        'statusCheckInterval': 1,
        'silentMode': true
    });

    CommLink.commands['createInstance'] = async () => {
        return await CommLink.send('mum', 'createInstance', {
            'domain': domain,
            'instanceID': commLinkInstanceID,
            'chessVariant': getChessVariant(),
            'playerColor': getPlayerColor()
        });
    }

    CommLink.registerSendCommand('ping', { commlinkID: 'mum', data: 'ping' });
    CommLink.registerSendCommand('pingInstance', { data: 'ping' });
    CommLink.registerSendCommand('log');
    CommLink.registerSendCommand('updateBoardOrientation');
    CommLink.registerSendCommand('updateBoardFen');
    CommLink.registerSendCommand('newMatchStarted');
    CommLink.registerSendCommand('calculateBestMoves');
    CommLink.registerSendCommand('calculateSpecificMoves');
    CommLink.registerSendCommand('forceInstanceRestart');
    CommLink.registerSendCommand('toggleConcealAssistance');

    CommLink.registerListener(`backend_${commLinkInstanceID}`, packet => {
        try {
            switch(packet.command) {
                case 'ping':
                    return `pong (took ${Date.now() - packet.date}ms)`;
                case 'getFen':
                    return getFen();
                case 'removeSiteMoveMarkings':
                    boardUtils.removeMarkings();
                    return true;
                case 'markMoveToSite':
                    const profile = packet.data?.[0]?.profile;
                    const markings = withoutStaleMoves(packet.data);

                    boardUtils.removeMarkings(profile);

                    if(packet.data?.length && !markings.length) return true;

                    boardUtils.markMoves(markings);

                    const isAutoMove = getConfigValue(configKeys.autoMove, profile);
                    const isAutoMoveAfterUser = getConfigValue(configKeys.autoMoveAfterUser, profile);
                    const turn = instanceVars.turn.get(commLinkInstanceID) || getBoardOrientation();
                    const isMyTurn = turn === getPlayerColor();

                    if(isAutoMove && isMyTurn && (!isAutoMoveAfterUser || state.matchFirstSuggestionGiven)) {
                        const existingAutomoves = state.activeAutomoves.filter(x => x.move.active);

                        for(const x of existingAutomoves) {
                            x.move.stop();
                        }

                        const isLegit = getConfigValue(configKeys.autoMoveLegit, profile);
                        const isRandom = getConfigValue(configKeys.autoMoveRandom, profile);

                        const move = isRandom
                            ? markings[Math.floor(Math.random() * markings.length)]?.player
                            : markings[0]?.player;

                        makeMove(profile, move, isLegit);
                    }

                    state.matchFirstSuggestionGiven = true;

                    return true;
                case 'renderMetricsToSite':
                    renderMetrics(packet.data);
                    return true;
                case 'feedbackToSite':
                    displayFeedback(packet.data);
                    return true;
                case 'updateRestartListener':
                    createInputListener('instanceRestart', packet.data, () => state.restartInstance());
                    return true;
                case 'updateConcealAssistanceListener':
                    createInputListener('concealAssistance', packet.data, toggleConcealAssistance);
                    return true;
                case 'applyAssistanceConcealment':
                    applyAssistanceConcealment(packet.data);
                    return true;
            }
        } catch(e) {
            return null;
        }
    });

    state.commLink = CommLink;
}
