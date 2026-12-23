// Loads the parts of the GUI which only exist in a browser, for tests under bun.
import { mock } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const appPath = relative => fileURLToPath(new URL(`../../app/assets/js/${relative}`, import.meta.url));

// globals.js is a classic script, evaluate it and publish its names like a <script> tag would
const source = readFileSync(appPath('globals.js'), 'utf8');
const names = [...source.matchAll(/^(?:async )?function (\w+)|^const (\w+)/gm)].map(x => x[1] || x[2]);
const storage = { getItem: () => null, setItem: () => {} };

new Function('localStorage', `${source}\nObject.assign(globalThis, { ${names.join(', ')} });`)(storage);

globalThis.TRANS_OBJ = null;
globalThis.toast = { warning: () => {}, error: () => {}, message: () => {}, success: () => {} };

export const pipUpdates = [];

mock.module(appPath('gui/profiles.js'), () => ({ setProfileBubbleStatus: () => {} }));
mock.module(appPath('gui/pip.js'), () => ({ updatePipData: data => pipUpdates.push(data) }));
mock.module(appPath('gui/stats.js'), () => ({ incrementUserUsageStat: () => {} }));

export const settle = () => new Promise(resolve => setTimeout(resolve, 10));
