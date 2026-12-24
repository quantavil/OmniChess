import { setProfileBubbleStatus } from '../gui/profiles.js';
import { updatePipData } from '../gui/pip.js';
import { incrementUserUsageStat } from '../gui/stats.js';
import { buildSearchCommand } from './searchCommand.js';
import { buildPositionCommand } from './positionCommand.js';

// Variant names which use orthodox chess rules, engines may crash on illegal positions in these
const STANDARD_VARIANTS = ['chess', 'chess960', 'standard', 'normal', 'fischerandom'];
// Extra time before an external engine which ignores "go movetime" is told to stop
const EXTERNAL_MOVETIME_GRACE_MS = 1000;

// This function is called every time a seemingly valid new board position is detected on the chess site DOM.
// The userscript tries to filter out as many weird position changes as possible, but sometimes it can miss some.
// For example when a move is played and the opponent's piece disappears from the board before the player's piece appears on the board,
// it can look like a legal position change (1 piece disappeared, 1 piece appeared) but it is not. Wrong fens like this might break OmniChess.
export default async function calculateBestMoves(currentFen, config = {}) {
    if(!currentFen) return;

    const profiles = await GET_PROFILES();
    let { skipValidityChecks, specificMovesObj, moveObj, specificProfileName } = config;

    const shouldCalculate = p => p.config.engineEnabled
        && (specificProfileName ? p.name === specificProfileName : true)
        && ((!p.config.movesOnDemand && !specificMovesObj) || (specificMovesObj && p.config.movesOnDemand));

    if(specificMovesObj) skipValidityChecks = true;

    profiles.filter(p => shouldCalculate(p)).forEach(async profile => {
        const profileName = profile.name;
        // GET_PROFILES() returns every configured profile, pV only holds loaded engines
        if(!this.pV[profileName]) return;
        if(!currentFen && this.pV[profileName].lastFen) currentFen = this.pV[profileName].lastFen;

        const onlyCalculateOwnTurn = await this.getConfigValue(this.configKeys.onlyCalculateOwnTurn, profileName);
        const isPlayerTurn = await this.isPlayerTurn(profileName);

        // Do not calculate on enemy turn if the user has enabled "only calculate own turn"
        if(onlyCalculateOwnTurn && !isPlayerTurn && !specificMovesObj && !skipValidityChecks) return;
        // Do not calculate if pawn is on promotion square, it's "not a legal position" and engines can get stuck on it
        if(this.isPawnOnPromotionSquare(currentFen)) return;
        // Engine is still calculating, do not start any new calculation since,
        // that will not give us 'bestmove' which OmniChess' logic EXPECTS.
        // The best moves will be calculated after we get the 'bestmove'.
        if(this.isEngineCalculating(profileName)) return;

        const playerColor = await this.getPlayerColor();

        const enableAdaptiveDepth = await this.getConfigValue(this.configKeys.enableAdaptiveDepth, profileName);
        if (enableAdaptiveDepth) {
            const adaptiveDepthMin = Number(await this.getConfigValue(this.configKeys.adaptiveDepthMin, profileName) ?? 6);
            const adaptiveDepthMax = Number(await this.getConfigValue(this.configKeys.adaptiveDepthMax, profileName) ?? 14);

            if(!this.pV[profileName]) return;

            let lastCp = this.pV[profileName].lastCp;
            let lastMate = this.pV[profileName].lastMate;

            let relativeScore = null;
            if (lastMate !== undefined && lastMate !== null) {
                const multiplier = playerColor.toLowerCase() === 'b' ? -1 : 1;
                relativeScore = (lastMate * multiplier) > 0 ? 5 : -5;
            } else if (lastCp !== undefined && lastCp !== null) {
                const multiplier = playerColor.toLowerCase() === 'b' ? -1 : 1;
                relativeScore = (lastCp / 100) * multiplier;
            }

            let calculatedDepth;
            if (relativeScore === null) {
                calculatedDepth = Math.round((adaptiveDepthMin + adaptiveDepthMax) / 2);
            } else {
                const clampedScore = Math.max(-5, Math.min(5, relativeScore));
                const t = (clampedScore - (-5)) / 10;
                calculatedDepth = Math.round(adaptiveDepthMax - t * (adaptiveDepthMax - adaptiveDepthMin));
            }

            this.pV[profileName].searchDepth = calculatedDepth;
        }

        const reverseSide = await this.getConfigValue(this.configKeys.reverseSide, profileName);
        const engineConfigName = await this.getEngineName(profileName);
        const movetime = await this.getConfigValue(this.configKeys.maxMovetime, profileName);

        // The engine may have been closed while the settings were being read
        if(!this.pV[profileName]) return;

        let reversedFen = null;
        let specificMoves = '';

        if(reverseSide && !specificMovesObj) reversedFen = REVERSE_FEN_TURN(currentFen);
        if(specificMovesObj?.isOpponent) reversedFen = REVERSE_FEN_TURN(currentFen);

        const analyzedFen = reversedFen || currentFen;
        const variant = this.pV[profileName].chessVariant;
        const isCustomVariant = !!variant && !STANDARD_VARIANTS.includes(variant);

        // Do not calculate when the side to be analyzed is already attacking the king, this makes
        // some engines crash! Some variants have such positions legally though.
        if(!isCustomVariant && IS_PLAYER_ATTACKING_KING(analyzedFen, analyzedFen.split(' ')[1])) return;

        // Checked again: another call may have started a search during the awaits above. A second
        // "go" without a "bestmove" in between can crash the engine. The latest position is
        // calculated once the running search reports its "bestmove".
        if(this.isEngineCalculating(profileName)) return;

        this.pV[profileName].lastCalculatedFen = currentFen;
        this.pV[profileName].lastFen = currentFen;
        // A flipped side or a restricted move list does not tell how good the position is
        const evalFen = reversedFen || specificMovesObj ? null : currentFen;

        this.pV[profileName].pendingCalculations.push({ 'fen': currentFen, evalFen, 'startedAt': Date.now(), 'finished': false });

        this.Interface.removeMarkings(profileName, 'Calculating best moves');

        this.renderMetric(currentFen, profileName);
    
        const isExternalEngine = !!IS_EXTERNAL_ENGINE_SETTING_ACTIVE?.[profileName];
        const canUseHistory = isExternalEngine && !isCustomVariant
            && variant !== 'chess960' && !this.pV[profileName].useChess960;

        this.sendMsgToEngine(canUseHistory
            ? buildPositionCommand(analyzedFen, this.moveHistory)
            : `position fen ${analyzedFen}`, profileName);

        if(specificMovesObj?.moves)
            specificMoves = ' searchmoves ' + specificMovesObj.moves.join(' ');

        let searchCommandStr;

        const rawEngineName = this.getEngineOmniChessObj(profileName)?.type;
        const engineName = GET_HUMAN_READABLE_ENGINE_NAME(rawEngineName);

        // Fusion's history command is only understood by the built-in engine
        if(engineConfigName === 'omnichess-fusion' && !isExternalEngine) {
            const calcDepth = this.pV[profileName].searchDepth || 100;

            const moveHistory = this.moveHistory
                .slice(0, -1); // remove latest the move we are calculating right now
            const historyString = GENERATE_HISTORY_STR(moveHistory, playerColor);

            searchCommandStr = `go depth ${calcDepth}${specificMoves} history ${historyString}`;

            updatePipData({ 'goalDepth': calcDepth, engineName });
        } else {
            // The search is "infinite" if the searchDepth is null. The engine's max depth seems to be 245 on 'go infinite',
            // but if it reaches that max depth on 'go infinite' it does not give 'bestmove'. OmniChess expects a bestmove, so that is no good.
            // That is why we limit the infinite search depth ourselves.
            const { command, goalDepth, goalNodes } = buildSearchCommand({
                'nodes': this.pV[profileName].engineNodes,
                'depth': this.pV[profileName].searchDepth || 100,
                movetime,
                'externalEngine': isExternalEngine,
                specificMoves
            });

            searchCommandStr = command;

            updatePipData({ goalDepth, goalNodes, engineName });
        }

        this.sendMsgToEngine(searchCommandStr, profileName);
        incrementUserUsageStat('engineCalculations');

        updatePipData({ 'startTime': Date.now(), movetime, engineName });

        const statusText = `Calculating best moves with UCI command: ${searchCommandStr}\n`
            + `Max movetime: ${movetime || 'None'}`;
        setProfileBubbleStatus('calculating', profileName, statusText);

        if(typeof movetime === 'number' && movetime !== 0) {
            const startFen = this.currentFen;
            const stopDelay = movetime + (isExternalEngine ? EXTERNAL_MOVETIME_GRACE_MS : 1);

            // A timeout left over from a finished search must not cut this one short
            clearTimeout(this.pV[profileName].currentMovetimeTimeout);

            this.pV[profileName].currentMovetimeTimeout = setTimeout(() => {
                const isFenStillSame = startFen === this.currentFen;
                const noStartFenOrFenSame = !startFen || isFenStillSame;
                const isEngineCalculating = this.isEngineCalculating(profileName);

                if(noStartFenOrFenSame && isEngineCalculating)
                    this.engineStopCalculating(profileName, 'Max movetime!');
                
            }, stopDelay);
        }
    });
}