// External engines also enforce the time budget themselves ("movetime"), so the latency between
// the GUI and the server does not eat into it. The engine stops at whichever limit comes first.
export function buildSearchCommand({ nodes, depth, movetime, externalEngine, specificMoves = '' }) {
    const limit = nodes > 0 ? `nodes ${nodes}` : `depth ${depth}`;
    const time = externalEngine && Number.isFinite(movetime) && movetime >= 1
        ? ` movetime ${Math.floor(movetime)}` : '';

    return {
        command: `go ${limit}${time}${specificMoves}`,
        goalDepth: nodes > 0 ? null : depth,
        goalNodes: nodes > 0 ? nodes : null
    };
}
