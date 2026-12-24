import { test, expect } from 'bun:test';
import { createJuliaEngine } from '../app/assets/engines/Julia/juliaEngine.js';

function fixture() {
    const workers = [];
    const received = [];
    const engine = createJuliaEngine({
        createWorker: () => {
            const worker = { sent: [], terminated: false };
            worker.postMessage = command => worker.sent.push(command);
            worker.terminate = () => worker.terminated = true;
            workers.push(worker);
            return worker;
        },
        onMessage: line => received.push(line),
        onError: () => {},
        stopGraceMs: 5
    });
    const say = line => workers.at(-1).onmessage({ data: line });
    const wait = () => new Promise(resolve => setTimeout(resolve, 20));

    return { engine, workers, received, say, wait };
}

const INFO = 'info depth 9 seldepth 12 multipv 1 score cp 30 nodes 9 nps 9 time 1 pv e2e4 e7e5';

test('a stop answered in time keeps the worker', async () => {
    const { engine, workers, received, say, wait } = fixture();

    engine.postMessage('go depth 100');
    say(INFO);
    engine.postMessage('stop');
    say('bestmove d2d4');
    await wait();

    expect(workers.length).toBe(1);
    expect(received).toEqual([INFO, 'bestmove d2d4']);
});

test('a stuck search is replaced, keeping options and held commands', async () => {
    const { engine, workers, received, say, wait } = fixture();

    engine.postMessage('setoption name MultiPV value 1');
    engine.postMessage('setoption name MultiPV value 3');
    engine.postMessage('go depth 100');
    say(INFO);
    engine.postMessage('stop');
    engine.postMessage('ucinewgame');
    await wait();

    expect(workers[0].terminated).toBe(true);
    expect(workers[0].sent).not.toContain('ucinewgame');
    expect(workers[1].sent).toEqual(['setoption name MultiPV value 3', 'ucinewgame']);
    expect(received.at(-1)).toBe('bestmove e2e4');
});

test('a worker which has not started searching is not replaced', async () => {
    const { engine, workers, say, wait } = fixture();

    engine.postMessage('go depth 100');
    engine.postMessage('stop');
    await wait();
    expect(workers.length).toBe(1);

    say(INFO);
    await wait();
    expect(workers[0].terminated).toBe(true);
});
