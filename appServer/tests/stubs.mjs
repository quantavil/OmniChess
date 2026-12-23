// Replaces electron and electron-store so backend modules run under plain Node.
import { registerHooks } from 'node:module';

export const state = globalThis.testState = { store: new Map(), sent: [] };

const storeStub = `export default class {
    get(k, d) { const s = globalThis.testState.store; return s.has(k) ? structuredClone(s.get(k)) : d; }
    set(k, v) { globalThis.testState.store.set(k, structuredClone(v)); }
    delete(k) { globalThis.testState.store.delete(k); }
}`;

export function stubModules(modules) {
    const all = { 'electron-store': storeStub, ...modules };

    registerHooks({
        resolve(specifier, context, next) {
            if(specifier in all) return { url: `stub:${specifier}`, shortCircuit: true };
            return next(specifier, context);
        },
        load(url, context, next) {
            if(url.startsWith('stub:')) return { format: 'module', source: all[url.slice(5)], shortCircuit: true };
            return next(url, context);
        }
    });
}
