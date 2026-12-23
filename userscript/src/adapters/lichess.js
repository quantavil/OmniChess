import {
    addSupportedChessSite,
    getMutationTurn,
    getBoardElem,
    getChessgroundOrientation
} from './index.js';
import { pieceNameToFen } from '../utils/config.js';
import { getChessgroundSquare, getChessgroundCoordsFromPiece } from '../utils/coordinates.js';

addSupportedChessSite('lichess.org', {
    'boardElem': obj => {
        return document.querySelector('.main-board cg-board')
            || document.querySelector('cg-board');
    },

    'pieceElem': obj => {
        return obj.boardQuerySelector('piece:not(.ghost)');
    },

    'chessVariant': obj => {
        const variantLinkElem = document.querySelector('.variant-link');

        if(variantLinkElem) {
            let variant = variantLinkElem?.innerText?.toLowerCase()?.replaceAll(' ', '-');

            const replacementTable = {
                'correspondence': 'chess',
                'koth': 'kingofthehill',
                'three-check': '3check'
            };

            return replacementTable[variant] || variant;
        }
    },

    'boardOrientation': obj => {
        const filesElem = document.querySelector('coords.files');

        return getChessgroundOrientation()
            || (filesElem?.classList?.contains('black') ? 'b' : 'w');
    },

    'playerColor': obj => {
        const round = getBoardElem()?.closest('main.round');
        const userId = document.body?.dataset?.user?.toLowerCase();

        if(!round || !userId) return null;

        // The sidebar labels each player by actual color, independent of board flips
        for(const player of round.querySelectorAll('.game__meta__players .player')) {
            const href = player.querySelector('a[href]')?.getAttribute('href');

            if(href?.match(/^\/@\/([^/?#]+)/)?.[1]?.toLowerCase() !== userId) continue;
            if(player.classList.contains('white')) return 'w';
            if(player.classList.contains('black')) return 'b';
        }

        return null;
    },

    'turn': obj => {
        const round = getBoardElem()?.closest('.round__app');

        if(!round) return null;

        // Prefer the selected move (also correct while replaying): it follows its move number
        const previous = round.querySelector('.a1t')?.previousElementSibling;
        const isMoveNumber = elem => /^\d+\.?$/.test(elem?.textContent?.trim() || '');

        if(isMoveNumber(previous)) return 'b';
        if(previous && isMoveNumber(previous.previousElementSibling)) return 'w';

        const clocks = round.querySelectorAll('.rclock.running');

        if(clocks.length !== 1) return null;
        if(clocks[0].classList.contains('rclock-white')) return 'w';
        if(clocks[0].classList.contains('rclock-black')) return 'b';

        return null;
    },

    'lastMoveSquares': obj => {
        const squares = [...(getBoardElem()?.querySelectorAll('square.last-move') || [])]
            .map(getChessgroundSquare)
            .filter(Boolean)
            .map(([x, y]) => String.fromCharCode(97 + x) + (y + 1));

        return squares.length === 2 ? squares : null;
    },

    'pieceElemFen': obj => {
        const pieceElem = obj.pieceElem;

        const pieceColor = pieceElem?.classList?.contains('white') ? 'w' : 'b';
        const elemPieceName = [...pieceElem?.classList]?.find(className => Object.keys(pieceNameToFen).includes(className));

        if(pieceColor && elemPieceName) {
            const pieceName = pieceNameToFen[elemPieceName];

            return pieceColor == 'w' ? pieceName.toUpperCase() : pieceName.toLowerCase();
        }
    },

    'pieceElemCoords': obj => {
        const pieceElem = obj.pieceElem;

        return getChessgroundCoordsFromPiece(pieceElem);
    },

    'boardDimensions': obj => {
        return [8, 8];
    },

    'getMutationTurn': obj => {
        const mutationArr = obj.mutationArr;

        let blacks = 0;
        let whites = 0;

        mutationArr.forEach(mutation => {
            const classList = mutation.target?.classList;

            if(classList?.contains('black')) blacks += 1;
            if(classList?.contains('white')) whites += 1;
        });

        if(blacks === 0 && whites === 0) return null;

        const turn = blacks > whites ? 'w' : 'b';

        return turn || null;
    },

    'isMutationNewMove': obj => {
        const mutationArr = obj.mutationArr;

        const isNewMove = mutationArr.length >= 3;

        if(isNewMove) return [isNewMove, getMutationTurn(mutationArr)];
        return [isNewMove, null];
    }
});
