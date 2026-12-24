// Worker-like wrapper around juliaWorker.js. Julia reads "stop" only between depths, and a
// deep one can take many seconds, so a worker which does not answer in time is replaced
// and the best move found so far is reported.
export function createJuliaEngine({ createWorker, onMessage, onError, stopGraceMs = 150 }) {
    const options = new Map();
    const queue = []; // commands which arrived during a search
    let worker;
    let searching = false;
    let stopRequested = false;
    let stopTimeout = null;
    let bestSoFar = null;

    function spawn() {
        worker = createWorker();
        worker.onmessage = e => receive(e.data);
        worker.onerror = onError;

        options.forEach(command => worker.postMessage(command));
    }

    function dispatch(command) {
        if(command.startsWith('setoption name ')) {
            options.set(command.split(' value ')[0], command);
        } else if(command === 'go' || command.startsWith('go ')) {
            searching = true;
            stopRequested = false;
            bestSoFar = null;
        }

        worker.postMessage(command);
    }

    function finishSearch(bestmove) {
        clearTimeout(stopTimeout);
        stopTimeout = null;
        searching = false;

        while(queue.length && !searching) dispatch(queue.shift());

        onMessage(bestmove);
    }

    // Waits for the first line of the search, a worker still loading is not replaced
    function stopSearch() {
        if(stopTimeout || !bestSoFar) return;

        worker.postMessage('stop');

        stopTimeout = setTimeout(() => {
            worker.terminate();
            spawn();
            finishSearch(`bestmove ${bestSoFar}`);
        }, stopGraceMs);
    }

    function receive(line) {
        if(line.startsWith('bestmove')) return finishSearch(line);

        const best = line.match(/ multipv 1 .* pv (\S+)/);

        if(best) {
            bestSoFar = best[1];

            if(stopRequested) stopSearch();
        }

        onMessage(line);
    }

    spawn();

    return {
        postMessage(command) {
            if(command === 'stop') {
                if(searching) {
                    stopRequested = true;
                    stopSearch();
                }
            } else if(searching) {
                queue.push(command);
            } else {
                dispatch(command);
            }
        },
        terminate() {
            clearTimeout(stopTimeout);
            worker.terminate();
        }
    };
}
