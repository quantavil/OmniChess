/* Cross-window messaging over userscript storage.

   Wire protocol, shared with assets/libraries/CommLink/CommLink.js. Old and new versions of
   both sides must keep talking to each other, so only additive changes are allowed:
   - packet: { sender, id, command, data, date, bell } stored as 'commlink-packet-<id>'.
     The receiver writes `result` back into it, the sender reads and deletes it.
   - bell: a sender that sets `packet.bell` also writes BELL_KEY after the packet, so that
     receivers with a value-change listener wake up immediately instead of polling.
     Peers without it (older versions) never set the flag and are polled for. */

export const PACKET_PREFIX = 'commlink-packet-';
export const BELL_KEY = 'commlink-bell';

export const FAST_WINDOW_MS = 500;    // back-to-back polling after real (non keep-alive) traffic
export const PEER_POLL_MS = 10;       // idle poll while the peer may not ring the bell
export const BELL_POLL_MS = 100;      // idle safety net while the bell is known to work
const LEGACY_PEER_MEMORY_MS = 60000;
const STALE_PACKET_MS = 2e4;
const CLEANUP_INTERVAL_MS = 1e4;
const KEEP_ALIVE_COMMANDS = ['createInstance', 'ping'];

// One value-change listener per listener function, shared by every handler using it
const bellHubs = new WeakMap();

function subscribeToBell(addValueChangeListener, handler) {
    let subscribers = bellHubs.get(addValueChangeListener);

    if(!subscribers) {
        subscribers = new Set();

        const result = addValueChangeListener(BELL_KEY, () => subscribers.forEach(x => x.onBell()));

        // GM.addValueChangeListener is async and may reject
        result?.catch?.(() => bellHubs.delete(addValueChangeListener));

        bellHubs.set(addValueChangeListener, subscribers);
    }

    subscribers.add(handler);

    return subscribers;
}

export class CommLinkHandler {
    constructor(commlinkID, configObj) {
        this.commlinkID = commlinkID;
        this.singlePacketResponseWaitTime = configObj?.singlePacketResponseWaitTime || 1500;
        this.maxSendAttempts = configObj?.maxSendAttempts || 3;
        this.statusCheckInterval = configObj?.statusCheckInterval || 25;
        this.silentMode = configObj?.silentMode || false;

        this.commands = {};
        this.listeners = [];

        const greasy = typeof GM === 'object' ? GM : {};
        const functions = configObj?.functions || {};

        const getValueMethod = functions.getValue || (typeof GM_getValue === 'function' ? GM_getValue : greasy.getValue);
        const setValueMethod = functions.setValue || (typeof GM_setValue === 'function' ? GM_setValue : greasy.setValue);
        const deleteValueMethod = functions.deleteValue || (typeof GM_deleteValue === 'function' ? GM_deleteValue : greasy.deleteValue);
        const listValuesMethod = functions.listValues || (typeof GM_listValues === 'function' ? GM_listValues : greasy.listValues);
        const addValueChangeListenerMethod = configObj?.functions
            ? functions.addValueChangeListener
            : (typeof GM_addValueChangeListener === 'function' ? GM_addValueChangeListener : greasy.addValueChangeListener);

        this.storage = {
            getValue: async (key) => await getValueMethod(key),
            setValue: (key, value) => setValueMethod(key, value),
            deleteValue: (key) => deleteValueMethod(key),
            listValues: async () => await listValuesMethod()
        };

        this.running = true;
        this.wakeCallback = null;
        this.pendingWake = false;
        this.bellSeen = false;
        this.hasSent = false;
        this.lastActivity = 0;
        this.legacyPeerAt = 0;
        this.bellPeerAt = 0;
        this.lastCleanup = Date.now();
        this.bellSubscribers = null;

        if(typeof addValueChangeListenerMethod === 'function') {
            try {
                this.bellSubscribers = subscribeToBell(addValueChangeListenerMethod, this);
            } catch(e) { /* polling still works */ }
        }

        this.removeOldPackets().catch(() => {});
        this.receiveLoop();
    }

    onBell() {
        this.bellSeen = true;
        this.pendingWake = true;
        this.wakeCallback?.();
    }

    ringBell() {
        this.write(BELL_KEY, `${Date.now()}-${Math.random()}`);
    }

    write(key, value) {
        try { Promise.resolve(this.storage.setValue(key, value)).catch(() => {}); } catch(e) {}
    }

    getPollDelay() {
        const now = Date.now();

        if(now - this.lastActivity < FAST_WINDOW_MS) return this.statusCheckInterval;

        // Our channel name is random: until we send something, nothing can be addressed to us
        if(!this.hasSent) return BELL_POLL_MS;

        const isLegacyPeer = this.legacyPeerAt > this.bellPeerAt
            || now - this.legacyPeerAt < LEGACY_PEER_MEMORY_MS;

        return this.bellSeen && !isLegacyPeer ? BELL_POLL_MS : PEER_POLL_MS;
    }

    sleep(ms) {
        return new Promise(resolve => {
            const timer = setTimeout(done, ms);
            const self = this;

            function done() {
                clearTimeout(timer);
                self.wakeCallback = null;
                resolve();
            }

            this.wakeCallback = done;
        });
    }

    async receiveLoop() {
        while(this.running) {
            let delay = 50; // back off on errors, never a hot loop

            try {
                this.pendingWake = false;

                if(await this.receivePackets()) this.lastActivity = Date.now();

                delay = this.getPollDelay();
            } catch(e) {}

            if(this.pendingWake) continue;

            await this.sleep(delay);
        }
    }

    setIntervalAsync(callback, interval = this.statusCheckInterval) {
        let running = true;
        (async () => {
            while(running) {
                try { await callback(); } catch (e) {}
                await new Promise((resolve) => setTimeout(resolve, interval));
            }
        })();
        return { stop: () => running = false };
    }

    getCommKey(packetID) {
        return PACKET_PREFIX + packetID;
    }

    async getStoredPackets() {
        const keys = await this.storage.listValues();
        const packets = await Promise.all(
            keys.filter(k => k.includes(PACKET_PREFIX)).map(k => this.storage.getValue(k).catch(() => undefined))
        );
        // Oldest first, so that e.g. newMatchStarted is handled before the following updateBoardFen
        return packets.filter(x => x && typeof x === 'object').sort((a, b) => a.date - b.date);
    }

    async removeOldPackets(packets) {
        packets = packets || await this.getStoredPackets();

        packets.filter(packet => Date.now() - packet.date > STALE_PACKET_MS)
            .forEach(packet => this.removePacketByID(packet.id));
    }

    removePacketByID(packetID) {
        try { Promise.resolve(this.storage.deleteValue(this.getCommKey(packetID))).catch(() => {}); } catch(e) {}
    }

    async findPacketByID(packetID) {
        return await this.storage.getValue(this.getCommKey(packetID));
    }

    async editPacket(packet) {
        // The sender may have given up already; do not re-create a packet nobody will delete
        if(!await this.findPacketByID(packet.id)) return;

        this.write(this.getCommKey(packet.id), packet);
    }

    async send(platform, cmd, d) {
        for(let attempts = 1; attempts <= this.maxSendAttempts; attempts++) {
            const packetID = crypto.randomUUID();
            const attemptStartDate = Date.now();
            const packet = { sender: platform, id: packetID, command: cmd, data: d, date: attemptStartDate, bell: true };

            if(!this.silentMode)
                console.log(`[CommLink Sender] Sending packet! (#${attempts} attempt):`, packet);

            this.hasSent = true;
            if(!KEEP_ALIVE_COMMANDS.includes(cmd)) this.lastActivity = Date.now();

            this.write(this.getCommKey(packetID), packet);
            this.ringBell();

            let elapsed = 0;

            while(elapsed <= this.singlePacketResponseWaitTime) {
                const poolPacket = await this.findPacketByID(packetID).catch(() => undefined);

                if(poolPacket?.result !== undefined && poolPacket.result !== null) {
                    if(!this.silentMode)
                        console.log(`[CommLink Sender] Got result for a packet (${packetID}):`, poolPacket.result);
                    this.removePacketByID(packetID);
                    return poolPacket.result;
                }

                // Quick replies are picked up quickly, a missing peer is not hammered
                await new Promise(res => setTimeout(res, Math.min(50, Math.max(this.statusCheckInterval, elapsed / 8))));

                elapsed = Date.now() - attemptStartDate;
            }

            this.removePacketByID(packetID);
        }
        return null;
    }

    registerSendCommand(name, obj) {
        this.commands[name] = async data => await this.send(obj?.commlinkID || this.commlinkID , name, obj?.data || data);
    }

    registerListener(sender, commandHandler) {
        this.listeners.push({ sender, commandHandler });
    }

    // Returns true when anything other than keep-alive traffic was handled
    async receivePackets() {
        const packets = await this.getStoredPackets();
        let wasActive = false;

        if(Date.now() - this.lastCleanup > CLEANUP_INTERVAL_MS) {
            this.lastCleanup = Date.now();
            this.removeOldPackets(packets).catch(() => {});
        }

        for(const packet of packets) {
            for(const listener of this.listeners) {
                if(packet.sender !== listener.sender || packet.hasOwnProperty('result')) continue;

                if(packet.bell) this.bellPeerAt = Date.now();
                else this.legacyPeerAt = Date.now();

                let result = null;

                try {
                    result = await listener.commandHandler(packet);
                } catch(error) {
                    console.error('[CommLink Receiver] Error handling packet:', error);
                }

                // An undefined result is dropped by JSON storage, which would replay the packet forever
                packet.result = result === undefined ? null : result;
                await this.editPacket(packet);

                if(!KEEP_ALIVE_COMMANDS.includes(packet.command)) wasActive = true;

                if(!this.silentMode)
                    console.log('[CommLink Receiver] Handled a packet:', packet);
            }
        }

        return wasActive;
    }

    kill() {
        this.running = false;
        this.bellSubscribers?.delete(this);
        this.wakeCallback?.();
    }
}
