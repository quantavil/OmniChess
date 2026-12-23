/* CommLink.js
 - Version: 1.1.0
 - Author: Haka
 - Description: A userscript library for cross-window communication via the userscript storage
 - GitHub: https://github.com/AugmentedWeb/CommLink
 */

/* Wire protocol, shared with userscript/src/core/commLinkHandler.js. Old and new versions of
   both sides must keep talking to each other, so only additive changes are allowed:
   - packet: { sender, id, command, data, date, bell } stored as 'commlink-packet-<id>'.
     The receiver writes `result` back into it, the sender reads and deletes it.
   - bell: a sender that sets `packet.bell` also writes the bell key after the packet, so that
     receivers with a value-change listener wake up immediately instead of polling.
     Peers without it (older versions) never set the flag and are polled for. */
const COMMLINK_BELL_KEY = 'commlink-bell';
const COMMLINK_FAST_WINDOW_MS = 500;       // back-to-back polling after real (non keep-alive) traffic
const COMMLINK_PEER_POLL_MS = 10;          // idle poll while the peer may not ring the bell
const COMMLINK_BELL_POLL_MS = 100;         // idle safety net while the bell is known to work
const COMMLINK_LEGACY_PEER_MEMORY_MS = 60000;
const COMMLINK_STALE_PACKET_MS = 2e4;
const COMMLINK_CLEANUP_INTERVAL_MS = 1e4;
const COMMLINK_KEEP_ALIVE_COMMANDS = ['createInstance', 'ping'];

// One value-change listener per listener function, shared by every handler using it
const commLinkBellHubs = new WeakMap();

class CommLinkHandler {
    constructor(commlinkID, configObj) {
        this.commlinkID = commlinkID;
        this.singlePacketResponseWaitTime = configObj?.singlePacketResponseWaitTime || 1500;
        this.maxSendAttempts = configObj?.maxSendAttempts || 3;
        this.statusCheckInterval = configObj?.statusCheckInterval || 1;
        this.silentMode = configObj?.silentMode || false;

        this.commlinkValueIndicator = 'commlink-packet-';
        this.commands = {};
        this.listeners = [];

        this.greasy = typeof GM === 'object' ? GM : {};

        const getFunction = (funcNames, methodName) => {
            for(const func of funcNames) {
                if(typeof func === 'function') {
                    return func;
                }
            }
        
            if(!this.silentMode) {
                throw new Error(`No valid method found for ${methodName}`);
            }
        };
        
        const getValueMethod = getFunction(
            [
                typeof GM_getValue !== 'undefined' ? GM_getValue : undefined,
                this.greasy?.getValue,
                configObj?.functions?.getValue
            ],
            'getValue'
        );

        const setValueMethod = getFunction(
            [
                typeof GM_setValue !== 'undefined' ? GM_setValue : undefined,
                this.greasy?.setValue,
                configObj?.functions?.setValue
            ],
            'setValue'
        );

        const deleteValueMethod = getFunction(
            [
                typeof GM_deleteValue !== 'undefined' ? GM_deleteValue : undefined,
                this.greasy?.deleteValue,
                configObj?.functions?.deleteValue
            ],
            'deleteValue'
        );

        const listValuesMethod = getFunction(
            [
                typeof GM_listValues !== 'undefined' ? GM_listValues : undefined,
                this.greasy?.listValues,
                configObj?.functions?.listValues
            ],
            'listValues'
        );
        
        this.storage = {
            getValue: async (key) => {
                return await getValueMethod(key);
            },
            setValue: (key, value) => {
                return setValueMethod(key, value);
            },
            deleteValue: (key) => {
                return deleteValueMethod(key);
            },
            listValues: async () => {
                return await listValuesMethod();
            }
        };

        if(typeof GM_info !== 'undefined') {
            const grants = (GM_info?.script?.grant) || [];
            const missingGrants = ['getValue', 'setValue', 'deleteValue', 'listValues']
                .filter(grant => !grants.some(g => g.endsWith(grant)));
    
            if(missingGrants.length > 0 && !this.silentMode)
                alert(`[CommLink] The following userscript grants are missing: ${missingGrants.join(', ')}. CommLink might not work.`);
        }

        this.receiving = false;
        this.wakeCallback = null;
        this.pendingWake = false;
        this.bellSeen = false;
        this.lastActivity = 0;
        this.legacyPeerAt = 0;
        this.bellPeerAt = 0;
        this.lastCleanup = Date.now();
        this.bellSubscribers = null;

        this.subscribeToBell([
            typeof GM_addValueChangeListener !== 'undefined' ? GM_addValueChangeListener : undefined,
            this.greasy?.addValueChangeListener,
            configObj?.functions?.addValueChangeListener
        ].find(func => typeof func === 'function'));

        this.removeOldPackets().catch(() => {});
    }

    subscribeToBell(addValueChangeListener) {
        if(!addValueChangeListener) return;

        try {
            let subscribers = commLinkBellHubs.get(addValueChangeListener);

            if(!subscribers) {
                subscribers = new Set();

                const result = addValueChangeListener(COMMLINK_BELL_KEY, () => subscribers.forEach(x => x.onBell()));

                result?.catch?.(() => commLinkBellHubs.delete(addValueChangeListener));

                commLinkBellHubs.set(addValueChangeListener, subscribers);
            }

            subscribers.add(this);
            this.bellSubscribers = subscribers;
        } catch(e) { /* polling still works */ }
    }

    onBell() {
        this.bellSeen = true;
        this.pendingWake = true;
        this.wakeCallback?.();
    }

    write(key, value) {
        try { Promise.resolve(this.storage.setValue(key, value)).catch(() => {}); } catch(e) {}
    }

    getPollDelay() {
        const now = Date.now();

        if(now - this.lastActivity < COMMLINK_FAST_WINDOW_MS) return this.statusCheckInterval;

        const isLegacyPeer = this.legacyPeerAt > this.bellPeerAt
            || now - this.legacyPeerAt < COMMLINK_LEGACY_PEER_MEMORY_MS;

        return this.bellSeen && !isLegacyPeer ? COMMLINK_BELL_POLL_MS : COMMLINK_PEER_POLL_MS;
    }

    sleep(ms) {
        return new Promise(resolve => {
            const done = () => {
                clearTimeout(timer);
                this.wakeCallback = null;
                resolve();
            };
            const timer = setTimeout(done, ms);

            this.wakeCallback = done;
        });
    }

    async receiveLoop() {
        while(this.receiving) {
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

    async removeOldPackets(packets) {
        packets = packets || await this.getStoredPackets();

        packets.filter(packet => Date.now() - packet.date > COMMLINK_STALE_PACKET_MS)
            .forEach(packet => this.removePacketByID(packet.id));
    }

    setIntervalAsync(callback, interval = this.statusCheckInterval) {
        let running = true;

        async function loop() {
            while(running) {
                try {
                    await callback();

                    await new Promise((resolve) => setTimeout(resolve, interval));
                } catch (e) {
                    // Back off, otherwise a failing callback becomes a hot loop
                    await new Promise((resolve) => setTimeout(resolve, Math.max(interval, 50)));
                }
            }
        };

        loop();

        return { stop: () => running = false };
    }

    getUniqueID() {
        return ([1e7]+-1e3+4e3+-8e3+-1e11).replace(/[018]/g, c =>
            (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16)
        )
    }

    getCommKey(packetID) {
        return this.commlinkValueIndicator + packetID;
    }

    async getStoredPackets() {
        const keys = await this.storage.listValues();
        const packets = await Promise.all(
            keys.filter(key => key.includes(this.commlinkValueIndicator))
                .map(key => this.storage.getValue(key).catch(() => undefined))
        );

        // Oldest first, so that e.g. newMatchStarted is handled before the following updateBoardFen
        return packets.filter(x => x && typeof x === 'object').sort((a, b) => a.date - b.date);
    }
    
    addPacket(packet) {
        this.storage.setValue(this.getCommKey(packet.id), packet);
    }

    removePacketByID(packetID) {
        this.storage.deleteValue(this.getCommKey(packetID));
    }

    async findPacketByID(packetID) {
        return await this.storage.getValue(this.getCommKey(packetID));
    }

    async editPacket(newPacket) {
        // The sender may have given up already; do not re-create a packet nobody will delete
        if(!await this.findPacketByID(newPacket.id)) return;

        this.write(this.getCommKey(newPacket.id), newPacket);
    }

    send(platform, cmd, d) {
        return new Promise(async resolve => {
            const packetWaitTimeMs = this.singlePacketResponseWaitTime;
            const maxAttempts = this.maxSendAttempts;

            let attempts = 0;

            for(;;) {
                attempts++;

                const packetID = this.getUniqueID();
                const attemptStartDate = Date.now();

                const packet = { sender: platform, id: packetID, command: cmd, data: d, date: attemptStartDate, bell: true };

                if(!this.silentMode)
                    console.log(`[CommLink Sender] Sending packet! (#${attempts} attempt):`, packet);

                if(!COMMLINK_KEEP_ALIVE_COMMANDS.includes(cmd)) this.lastActivity = Date.now();

                this.addPacket(packet);
                this.write(COMMLINK_BELL_KEY, `${Date.now()}-${Math.random()}`);

                for(;;) {
                    const poolPacket = await this.findPacketByID(packetID);
                    const packetResult = poolPacket?.result;

                    if(poolPacket && packetResult !== undefined && packetResult !== null) {
                        if(!this.silentMode)
                            console.log(`[CommLink Sender] Got result for a packet (${packetID}):`, packetResult);

                        resolve(poolPacket.result);

                        attempts = maxAttempts; // stop main loop

                        break;
                    }

                    if(!poolPacket || Date.now() - attemptStartDate > packetWaitTimeMs) {
                        break;
                    }

                    // Quick replies are picked up quickly, a missing peer is not hammered
                    const elapsed = Date.now() - attemptStartDate;

                    await new Promise(res => setTimeout(res, Math.min(50, Math.max(this.statusCheckInterval, elapsed / 8))));
                }

                this.removePacketByID(packetID);

                if(attempts == maxAttempts) {
                    break;
                }
            }

            return resolve(null);
        });
    }

    registerSendCommand(name, obj) {
        this.commands[name] = async data => await this.send(obj?.commlinkID || this.commlinkID , name, obj?.data || data);
    }

    registerListener(sender, commandHandler) {
        this.listeners.push({ sender, commandHandler });

        // One shared receive loop per handler
        if(!this.receiving) {
            this.receiving = true;
            this.receiveLoop();
        }
    }

    // Returns true when anything other than keep-alive traffic was handled
    async receivePackets() {
        const packets = await this.getStoredPackets();
        let wasActive = false;

        if(Date.now() - this.lastCleanup > COMMLINK_CLEANUP_INTERVAL_MS) {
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

                if(!COMMLINK_KEEP_ALIVE_COMMANDS.includes(packet.command)) wasActive = true;

                if(!this.silentMode) {
                    if(packet.result == null)
                        console.log('[CommLink Receiver] Possibly failed to handle packet:', packet);
                    else
                        console.log('[CommLink Receiver] Successfully handled a packet:', packet);
                }
            }
        }

        return wasActive;
    }

    kill() {
        this.receiving = false;
        this.bellSubscribers?.delete(this);
        this.wakeCallback?.();
    }
}
