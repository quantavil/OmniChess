// External engines enforce the time budget themselves ("go movetime"), so the latency
// between the GUI and the server does not eat into it. Built-in engines keep node/depth limits.
export function buildSearchCommand({ nodes, depth, movetime, externalEngine, specificMoves = '' }) {
    if(externalEngine && Number.isFinite(movetime) && movetime >= 1)
        return { command: `go movetime ${Math.floor(movetime)}${specificMoves}`, goalDepth: null, goalNodes: null };

    if(nodes > 0)
        return { command: `go nodes ${nodes}${specificMoves}`, goalDepth: null, goalNodes: nodes };

    return { command: `go depth ${depth}${specificMoves}`, goalDepth: depth, goalNodes: null };
}
