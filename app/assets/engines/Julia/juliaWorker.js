// Speaks UCI with julia.wasm. The search runs one depth at a time so that "stop" can be
// handled between steps. juliaEngine.js covers the steps which take too long for that.
let wasm = null;
let searching = false;
const queue = [];
const channel = new MessageChannel();
const encoder = new TextEncoder();
const decoder = new TextDecoder();

// Calls a wasm function which takes a UTF-8 string
function call(fn, str) {
    const bytes = encoder.encode(str);
    const ptr = wasm.julia_alloc(bytes.length);

    new Uint8Array(wasm.memory.buffer, ptr, bytes.length).set(bytes);

    try {
        return fn(ptr, bytes.length);
    } finally {
        wasm.julia_free(ptr, bytes.length);
    }
}

function drainQueue() {
    while(wasm && !searching && queue.length) {
        const command = queue.shift();

        if(command === 'go' || command.startsWith('go ')) {
            searching = !!call(wasm.julia_go_start, command);

            if(searching) channel.port2.postMessage(null);
        } else {
            call(wasm.julia_cmd, command);
        }
    }
}

channel.port1.onmessage = () => {
    searching = !!wasm.julia_go_step();

    if(searching) channel.port2.postMessage(null);
    else drainQueue();
};

self.onmessage = e => {
    const command = String(e.data).trim();

    if(!command) return;

    if(command === 'stop') {
        if(wasm) call(wasm.julia_cmd, command);
        return;
    }

    queue.push(command);
    drainQueue();
};

const imports = {
    env: {
        js_now_ms: () => performance.now(),
        js_emit: (ptr, len) => self.postMessage(decoder.decode(new Uint8Array(wasm.memory.buffer, ptr, len)))
    }
};

fetch('julia.wasm')
    .then(response => {
        if(!response.ok) throw new Error(`Failed to fetch julia.wasm: ${response.status}`);

        return response.arrayBuffer();
    })
    .then(bytes => WebAssembly.instantiate(bytes, imports))
    .then(({ instance }) => {
        wasm = instance.exports;
        wasm.julia_init();
        drainQueue();
    })
    // Rethrown outside of the promise so that the page receives it in worker.onerror
    .catch(e => setTimeout(() => { throw e; }));
