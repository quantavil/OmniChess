const REVIEW_URL = 'https://quantavil.github.io/chess-review/';
const SVG_NS = 'http://www.w3.org/2000/svg';
const STANDARD_VARIANTS = ['chess', 'standard', 'normal'];

// The PGN travels in the URL fragment, which browsers do not send to the server
export async function buildReviewLink(pgn, playerColor) {
    const stream = new Blob([pgn]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    const token = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

    return `${REVIEW_URL}#/import?z=${token}&u=${playerColor === 'b' ? 'black' : 'white'}`;
}

function svgElement(name, attributes, parent) {
    const element = document.createElementNS(SVG_NS, name);

    Object.entries(attributes).forEach(([key, value]) => element.setAttribute(key, value));
    parent.appendChild(element);

    return element;
}

function moveName(positions, index) {
    const { move, fen } = positions[index];
    if(!move) return 'Start';

    // The fen is the one after the move
    const [, turn, , , , fullmove] = fen.split(' ');
    const number = turn === 'b' ? `${fullmove}.` : `${fullmove - 1}...`;

    return `${number} ${move.from}-${move.to}`;
}

// Draws White's winning chance over the game, a single point is not a graph
function drawGraph(svg, positions) {
    const points = positions
        .map((position, index) => ({ index, eval: position.eval }))
        .filter(x => x.eval)
        .map(x => ({ ...x, x: x.index / Math.max(1, positions.length - 1) * 1000, y: 100 - x.eval.chance * 100 }));

    svg.replaceChildren();
    svg.classList.toggle('hidden', points.length < 2);

    if(points.length < 2) return;

    const line = points.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');

    svgElement('polygon', { class: 'eval-graph-area', points: `${points[0].x},100 ${line} ${points.at(-1).x},100` }, svg);
    svgElement('line', { class: 'eval-graph-middle', x1: 0, x2: 1000, y1: 50, y2: 50 }, svg);
    svgElement('polyline', { class: 'eval-graph-curve', points: line }, svg);

    points.forEach(p => {
        // Zero length lines with round caps stay circles when the graph is stretched
        const dot = svgElement('line', { class: 'eval-graph-point', x1: p.x, x2: p.x, y1: p.y, y2: p.y + 0.01 }, svg);

        svgElement('title', {}, dot).textContent = `${moveName(positions, p.index)}  ${p.eval.text}`;
    });
}

export function setupReviewPanel(instance) {
    const panel = instance.instanceElem.querySelector('.instance-review');

    panel.querySelector('.review-game-btn').onclick = async () => {
        const playerColor = (await instance.getPlayerColor())?.toLowerCase();
        const pgn = instance.gameRecord.pgn({ site: instance.domain, playerColor });

        if(!pgn) return;

        try {
            window.open(await buildReviewLink(pgn, playerColor), '_blank', 'noopener');
        } catch(e) {
            console.error('Could not open the game review:', e);
            toast.error(`Could not open the game review: ${e.message}`);
        }
    };

    refreshReviewPanel(instance);
}

export function refreshReviewPanel(instance) {
    const panel = instance.instanceElem?.querySelector('.instance-review');
    if(!panel) return;

    // The move rules used for the record only cover standard chess
    const isStandard = STANDARD_VARIANTS.includes(instance.activeVariant)
        && !Object.values(instance.pV).some(profile => profile.useChess960);
    const { positions, isPrevious } = instance.gameRecord.game();
    const moves = Math.ceil((positions.length - 1) / 2);
    const button = panel.querySelector('.review-game-btn');

    panel.classList.toggle('hidden', !isStandard);
    button.classList.toggle('disabled', moves < 1);
    button.textContent = `${isPrevious ? 'Review last game' : 'Review this game'}${moves > 0 ? ` · ${moves} ${moves === 1 ? 'move' : 'moves'}` : ''}`;

    drawGraph(panel.querySelector('.eval-graph'), positions);
}
