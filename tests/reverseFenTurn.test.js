import { test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../app/assets/js/globals.js', import.meta.url), 'utf8');
const start = source.indexOf('function REVERSE_FEN_TURN(');
const reverse = new Function(`${source.slice(start, source.indexOf('\nfunction ', start + 1))}; return REVERSE_FEN_TURN;`)();

test('flipping the side to move drops the en passant square', () => {
    expect(reverse('rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2'))
        .toBe('rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 2');
});
