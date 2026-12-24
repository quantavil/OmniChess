import { omnichessInstanceContainer, settingsContainerElem } from '../gui/elementDeclarations.js';
import { incrementUserUsageStat } from '../gui/stats.js';
import { setupReviewPanel } from '../gui/reviewPanel.js';

export default async function setupEnvironment(startpos, dimensions) {
    if(this.environmentSetupRun || this.instanceClosed)
        return;

    this.environmentSetupRun = true;

    try {
        let variant = 'chess';
        let warnedAboutOnlyOwnTurn = false;

        for(const profileName of Object.keys(this.pV)) {
            const profileVariant = FORMAT_VARIANT(this.pV[profileName].chessVariant);

            if(profileVariant !== 'chess')
                variant = profileVariant;

            const onlyCalculateOwnTurn = await this.getConfigValue(this.configKeys.onlyCalculateOwnTurn, profileName);

            if(!warnedAboutOnlyOwnTurn && variant !== 'chess' && onlyCalculateOwnTurn) {
                const msg = TRANS_OBJ?.ownTurnMightNotWorkVariants ?? "'Only Own Turn' setting might not work for variants!"
                toast.warning(`${msg} (todo)`, 5000);

                warnedAboutOnlyOwnTurn = true;
            }
        }

        let variantText = variant;
        let chessFont = FORMAT_CHESS_FONT(await this.getConfigValue(this.configKeys.chessFont));

        const isConcealAssistanceActive = await GET_GM_CFG_VALUE(CONCEAL_ASSISTANCE_ACTIVE_KEY);
        const formattedChessVariant = FORMAT_VARIANT(variant);
        const shouldSwitchFont = chessFont === 'staunty' && ![
            // Chess variants which don't have special pieces
            "chess", "crazyhouse", "chess960", 
            "kingofthehill", "threecheck", "3check", 
            "antichess", "atomic", "horde", 
            "racingkings", "bughouse", "doublechess",
            "loserschess", "capablanca", "shatranj", 
            "kingscourt", "reversechess", "crazychess", 
            "normal", "fischerandom", "losers", 
            "shako", "knightmate", "perfect"
        ].includes(formattedChessVariant);

        if(shouldSwitchFont)
            chessFont = 'merida';

        this.variantStartPosFen = startpos;

        const currentFen = await USERSCRIPT.instanceVars.fen.get(this.instanceID);
        const fen = currentFen || this.variantStartPosFen;

        const orientation = await this.getPlayerColor();

        // Closed while the settings above were being read, do not add the board back
        if(this.instanceClosed) return;

        const boardDimensions = { 'width': dimensions[0], 'height': dimensions[1] };
        const instanceIdQuery = `[data-instance-id="${this.instanceID}"]`;

        this.currentFen = fen;
        if(currentFen) this.gameRecord.add(currentFen);

        const boardPieceDimensions = GET_PIECE_STYLE_DIMENSIONS(boardDimensions);
        const backgroundSize = GET_BACKGROUND_STYLE_DIMENSION(boardDimensions);

        const oldInstanceElem = this.instanceElem ? this.instanceElem : null;

        const instanceWidth = `${Number(localStorage.getItem(INSTANCE_SIZE_KEY)) * Number(localStorage.getItem(BOARD_SIZE_MODIFIER_KEY))}px`;
    
        // To avoid XSS do not put data from external sites directly inside the innerHTML string using templates!
        // InstanceIdQuery, boardPieceDimensions and such are safe since they don't contain external data.
        const omnichessInstanceElem = document.createElement('div');
            omnichessInstanceElem.classList.add('omnichess-instance');
            omnichessInstanceElem.dataset.instanceId = this.instanceID;
            omnichessInstanceElem.innerHTML = `
            <div class="highlight-indicator hidden"></div>
            <div class="connection-warning hidden">
                <div class="connection-warning-title">${TRANS_OBJ?.losingConnection ?? 'Losing connection'}</div>
                <div class="connection-warning-subtitle">${TRANS_OBJ?.revisitReconnect ?? 'Revisit the page to reconnect'} 👁️</div>
            </div>
            <div class="instance-header">
                <style class="instance-styling">
                ${instanceIdQuery} .cg-wrap piece {
                    width: ${boardPieceDimensions.width}%;
                    height: ${boardPieceDimensions.height}%;
                }
                ${instanceIdQuery} cg-board square {
                    width: ${boardPieceDimensions.width}%;
                    height: ${boardPieceDimensions.height}%;
                }
                ${instanceIdQuery} cg-board {
                    background-size: ${backgroundSize}%;
                }
                </style>
                <div class="instance-basic-info">
                    <div class="instance-basic-info-title">
                        <div class="instance-variant" title="${TRANS_OBJ?.instanceVariant ?? 'Instance Chess Variant'}"></div>
                        <div class="instance-additional-info"></div>
                    </div>
                    <div class="instance-domain" title="${TRANS_OBJ?.instanceDomain ?? 'Instance Domain'}"></div>
                    <div class="instance-fen-container">
                        <div class="instance-fen-btn omnichess-fancy-button">${TRANS_OBJ?.showFenBtn ?? 'Show FEN'}</div>
                        <div class="instance-fen hidden" title="${TRANS_OBJ?.instanceFen ?? 'Instance Fen'}"></div>
                    </div>
                </div>
                <div class="instance-misc">
                    <div class="instance-settings-btn ${IS_INSTANCE_SETTING_BTN_DISABLED ? 'disabled' : ''} omnichess-fancy-button" title="${TRANS_OBJ?.openInstanceSettingsBtn ?? 'Open Instance Settings'}">${window.OmniChess_ICONS.gear}</div>
                    <div class="instance-info-text"></div>
                </div>
            </div>
            <div class="chessboard-components ${isConcealAssistanceActive ? 'assistance-concealment-active' : ''}">
                <div class="eval-bar">
                    <div class="eval-fill"></div>
                </div>
                <div class="chessground-x"></div>
            </div>
            <div><div class="pseudoground-x"></div></div>
            <div class="instance-review ${isConcealAssistanceActive ? 'assistance-concealment-active' : ''}">
                <svg class="eval-graph hidden" viewBox="0 0 1000 100" preserveAspectRatio="none" role="img" aria-label="Evaluation over the game"></svg>
                <button type="button" class="review-game-btn omnichess-fancy-button"></button>
            </div>
            `;

        omnichessInstanceElem.style.width = instanceWidth;

        const instanceChessVariantElem = omnichessInstanceElem.querySelector('.instance-variant');
        const instanceDomainElem = omnichessInstanceElem.querySelector('.instance-domain');
        const instanceFenElem = omnichessInstanceElem.querySelector('.instance-fen');
        const showFenBtn = omnichessInstanceElem.querySelector('.instance-fen-btn');
        const chessboardComponentsElem = omnichessInstanceElem.querySelector('.chessboard-components');

        showFenBtn.onclick = function() {
            instanceFenElem.classList.toggle('hidden');

            const didHide = [...instanceFenElem.classList].includes('hidden');

            if(didHide) {
                showFenBtn.innerText = TRANS_OBJ?.showFenBtn ?? 'Show FEN';
            } else {
                showFenBtn.innerText = TRANS_OBJ?.hideFenBtn ?? 'Hide FEN';
            }
        }

        this.activeVariant = FORMAT_VARIANT(variantText);
        instanceChessVariantElem.innerText = variantText;
        instanceDomainElem.innerText = this.domain;
        instanceFenElem.innerText = fen;

        this.instanceElem = omnichessInstanceElem;

        const settingsBtnElem = this.instanceElem.querySelector('.instance-settings-btn');

        settingsBtnElem.onclick = () => {
            document.querySelector(`.dropdown-item[data-instance-id="${this.instanceID}"]`)?.click();
            
            const highlightIndicator = settingsContainerElem.querySelector('.highlight-indicator');

            highlightIndicator.classList.remove('hidden');

            setTimeout(() => highlightIndicator.classList.add('hidden'), 500);
        };

        const chessgroundElem = this.instanceElem.querySelector('.chessground-x');

        chessboardComponentsElem.classList.add(chessFont);
        
        // Kept on the instance so close() can disconnect it
        this.boardResizeObserver?.disconnect();
        this.boardResizeObserver = new ResizeObserver(entries => {
            const width = entries[0].target.getBoundingClientRect().width;

            // Resizing inside the callback would loop with the board drawer's observer on the body
            requestAnimationFrame(() => {
                chessgroundElem.style.height = `${GET_BOARD_HEIGHT_FROM_WIDTH(width, boardDimensions)}px`;
            });
        });
        this.boardResizeObserver.observe(chessgroundElem);

        this.chessground = window.ChessgroundX(chessgroundElem, { 
            disableContextMenu: true,
            selectable: { enabled: false }, 
            draggable: { enabled: false }, 
            // Right click (and drag) to sketch arrows and circles on the GUI board
            drawable: { enabled: true, eraseOnClick: true },
            animation: { enabled: false },
            dimensions: boardDimensions, 
            orientation,
            fen, 
            variant
        });

        chessgroundElem.addEventListener("touchmove", () => {}, { passive: true });

        const originalCgSet = this.chessground.set;
        this.chessground.set = (...args) => {
            const allChessgroundElems = [...document.querySelectorAll('.chessground-x')];

            allChessgroundElems.forEach(x => x.dataset.isLatestUpdated = false);
            chessgroundElem.dataset.isLatestUpdated = true;

            return originalCgSet.apply(this.chessground, args);
        };

        if(this.BoardDrawer) {
            this?.BoardDrawer?.terminate();
        }

        this.BoardDrawer = new UniversalBoardDrawer(chessgroundElem, {
            'boardDimensions': [boardDimensions.width, boardDimensions.height],
            'zIndex': 500,
            'prepend': true,
            'debugMode': false,
            'parentElem': document.querySelector('#board-drawings'),
            orientation
        });

        this.BoardDrawer.boardContainerElem.dataset.instanceId = this.instanceID;

        this.Interface.updateBoardOrientation(orientation);
        
        if(oldInstanceElem) {
            omnichessInstanceContainer.replaceChild(this.instanceElem, oldInstanceElem);

            if(this.debugLogsEnabled) console.log(`Engine and GUI for variant "${variant}" updated!`);
        } else {
            omnichessInstanceContainer.appendChild(this.instanceElem);

            if(this.debugLogsEnabled) console.log(`Engine and GUI for variant "${variant}" loaded!`);

            this.onLoadCallbackFunction({ 
                'domain': this.domain, 
                'id': this.instanceID,
                'variant': variant,
                'engine': this.engines,
                'chessground': this.chessground,
                'element': this.instanceElem,
                'dimensions': boardDimensions
            });
        }

        setupReviewPanel(this);

        this.instanceReady = true;

        if(fen.includes('8/8/8/8/8/8/8/8') && this.domain === 'chess.com') {
            const msg = TRANS_OBJ?.emptyBoardChesscomWarning ?? 'Oh, the board seems to be empty. This is most likely caused by the site displaying the board as an image which OmniChess cannot parse.\n\nPlease disable "Piece Animations: Arcade" on Chess.com settings! (Set to "None")';
            toast.error(msg);
        }

        this.startInterfacePolling();

        incrementUserUsageStat('createdInstances');

        APPLY_ASSISTANCE_CONCEALMENT(isConcealAssistanceActive);
    } catch(e) { 
        console.error(e);
    }
}