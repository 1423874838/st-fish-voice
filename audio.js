import { speechSpec, synthesize } from './api.js';
import { joinSpeech, splitSpeech } from './speech.js';

// Keep audio out of chat files. In non-secure WebViews or private browsing,
// use a bounded memory cache if persistent storage is unavailable.
let database;
function openDB() {
    if (!globalThis.indexedDB) return Promise.reject(Error('IndexedDB unavailable'));
    return database ??= new Promise((resolve, reject) => {
        const fail = err => { database = null; reject(err); };
        let req;
        try { req = indexedDB.open('st-fish-voice-v1', 1); } catch (err) { return fail(err); }
        req.onupgradeneeded = () => {
            if (!req.result.objectStoreNames.contains('clips')) {
                req.result.createObjectStore('clips').createIndex('time', 'time');
            }
        };
        req.onerror = () => fail(req.error);
        req.onblocked = () => fail(Error('IndexedDB blocked'));
        req.onsuccess = () => {
            const db = req.result;
            db.onversionchange = () => { db.close(); if (database) database = null; };
            db.onclose = () => { if (database) database = null; };
            resolve(db);
        };
    });
}

function restoreBlob(record) {
    if (!record) return null;
    if (record.data instanceof ArrayBuffer || ArrayBuffer.isView(record.data)) {
        const bytes = record.data instanceof ArrayBuffer ? record.data : record.data.buffer.slice(record.data.byteOffset, record.data.byteOffset + record.data.byteLength);
        return bytes.byteLength ? new Blob([bytes], { type: record.type || 'audio/mpeg' }) : null;
    }
    if (record.blob instanceof Blob && record.blob.size > 0) return record.blob;
    return null;
}

async function cache(action, id, blob) {
    // Convert Blob to ArrayBuffer before opening the IDB transaction so it never
    // auto-commits mid-await and avoids WebView/WebKit Blob deserialization bugs.
    let entry;
    if (action === 'put') {
        const data = await blob.arrayBuffer();
        if (!data.byteLength) return;
        entry = { time: Date.now(), data, type: blob.type || 'audio/mpeg', size: data.byteLength };
    }
    const db = await openDB();
    return new Promise((resolve, reject) => {
        let settled = false;
        const done = (fn, val) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            fn(val);
        };
        const timer = setTimeout(() => done(reject, Error('IndexedDB timeout')), 5000);
        let tx;
        try { tx = db.transaction('clips', action === 'get' || action === 'has' ? 'readonly' : 'readwrite'); }
        catch (err) { database = null; return done(reject, err); }
        const store = tx.objectStore('clips');
        let req;
        if (action === 'put') {
            store.put(entry, id);
            let size = 0, count = 0;
            const cursor = store.index('time').openCursor(null, 'prev');
            cursor.onsuccess = () => {
                const row = cursor.result;
                if (!row) return;
                size += row.value?.size ?? row.value?.data?.byteLength ?? row.value?.blob?.size ?? 0;
                if (++count > 160 || size > 100 * 1024 * 1024) row.delete();
                row.continue();
            };
        } else if (action === 'get') req = store.get(id);
        else if (action === 'has') req = store.getKey(id);
        else store.clear();
        if (req) req.onerror = () => done(reject, req.error);
        tx.oncomplete = () => {
            if (action === 'get') done(resolve, restoreBlob(req?.result));
            else if (action === 'has') done(resolve, req?.result !== undefined);
            else done(resolve, undefined);
        };
        tx.onabort = () => done(reject, tx.error || Error('IndexedDB aborted'));
        tx.onerror = () => done(reject, tx.error || Error('IndexedDB error'));
    });
}

// Pure-JS SHA-256 fallback so IndexedDB caching works on non-HTTPS LAN origins
// and WebViews where crypto.subtle is unavailable.
const SHA256_K = new Uint32Array([
    0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
    0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
    0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
    0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
    0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
    0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
    0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
    0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2,
]);

function sha256Fallback(data) {
    const len = data.length;
    const bitLen = len * 8;
    const paddedLen = ((len + 9 + 63) >> 6) << 6;
    const buf = new Uint8Array(paddedLen);
    buf.set(data);
    buf[len] = 0x80;
    const view = new DataView(buf.buffer);
    view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
    view.setUint32(paddedLen - 4, bitLen >>> 0, false);
    let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    const w = new Uint32Array(64);
    for (let i = 0; i < paddedLen; i += 64) {
        for (let t = 0; t < 16; t++) w[t] = view.getUint32(i + t * 4, false);
        for (let t = 16; t < 64; t++) {
            const s0 = ((w[t-15] >>> 7) | (w[t-15] << 25)) ^ ((w[t-15] >>> 18) | (w[t-15] << 14)) ^ (w[t-15] >>> 3);
            const s1 = ((w[t-2] >>> 17) | (w[t-2] << 15)) ^ ((w[t-2] >>> 19) | (w[t-2] << 13)) ^ (w[t-2] >>> 10);
            w[t] = (w[t-16] + s0 + w[t-7] + s1) >>> 0;
        }
        let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
        for (let t = 0; t < 64; t++) {
            const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
            const ch = (e & f) ^ (~e & g);
            const t1 = (h + S1 + ch + SHA256_K[t] + w[t]) >>> 0;
            const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
            const maj = (a & b) ^ (a & c) ^ (b & c);
            const t2 = (S0 + maj) >>> 0;
            h = g; g = f; f = e; e = (d + t1) >>> 0;
            d = c; c = b; b = a; a = (t1 + t2) >>> 0;
        }
        h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
        h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }
    return [h0,h1,h2,h3,h4,h5,h6,h7].map(x => x.toString(16).padStart(8,'0')).join('');
}

export async function digest(value) {
    const encoded = new TextEncoder().encode(value);
    if (globalThis.crypto?.subtle) {
        try {
            const bytes = await crypto.subtle.digest('SHA-256', encoded);
            return [...new Uint8Array(bytes)].map(x => x.toString(16).padStart(2,'0')).join('');
        } catch { /* fall through to pure-JS SHA-256 */ }
    }
    return sha256Fallback(encoded);
}

export function createPlayer(settings, onSwitch, warn, onClipsChanged = () => {}) {
    const memory = new Map(), pending = new Map();
    const knownCached = new Set(), checkedCache = new Set();
    let generation = new AbortController();
    // Chat changes abort dialogue work only. Trials still share slots and cached audio.
    const trials = new Map();
    let trialGeneration = new AbortController();
    let playing, ticket = 0, memoryBytes = 0;
    let activeSlots = 0;
    const waiters = [];
    const maxConcurrency = () => Math.min(5, Math.max(1, Math.floor(Number(settings.fish?.concurrency)) || 1));

    function drainSlots() {
        while (activeSlots < maxConcurrency() && waiters.length) {
            const next = waiters.shift();
            if (next.signal.aborted) {
                next.reject(new DOMException('已取消', 'AbortError'));
                continue;
            }
            activeSlots++;
            next.resolve();
        }
    }

    async function withSlot(signal, fn) {
        if (signal.aborted) throw new DOMException('已取消', 'AbortError');
        if (activeSlots >= maxConcurrency()) {
            await new Promise((resolve, reject) => {
                const waiter = { resolve, reject, signal };
                const onAbort = () => {
                    const i = waiters.indexOf(waiter);
                    if (i >= 0) waiters.splice(i, 1);
                    reject(new DOMException('已取消', 'AbortError'));
                };
                signal.addEventListener('abort', onAbort, { once: true });
                waiter.resolve = () => {
                    signal.removeEventListener('abort', onAbort);
                    resolve();
                };
                waiters.push(waiter);
            });
        } else {
            activeSlots++;
        }
        try {
            return await fn();
        } finally {
            activeSlots--;
            drainSlots();
        }
    }

    async function cached(key, signal, generate) {
        if (signal.aborted) throw new DOMException('已取消', 'AbortError');
        if (memory.has(key)) return memory.get(key);
        const id = await digest(key);
        let blob = id && await cache('get', id).catch(() => null);
        if (!blob) {
            knownCached.delete(key);
            blob = await generate();
            if (id && !signal.aborted) await cache('put', id, blob).catch(() => {});
        }
        if (signal.aborted) throw new DOMException('已取消', 'AbortError');
        knownCached.add(key);
        checkedCache.add(key);
        memory.set(key, blob);
        memoryBytes += blob.size;
        while (memory.size > 48 || memoryBytes > 48 * 1024 * 1024) {
            const oldest = memory.keys().next().value;
            memoryBytes -= memory.get(oldest).size;
            memory.delete(oldest);
        }
        return blob;
    }

    function clip(line, referenceId, modelOverride, isTrial = false) {
        const spec = speechSpec(settings, line, referenceId, modelOverride);
        const key = JSON.stringify(spec);
        if (memory.has(key)) return Promise.resolve(memory.get(key));
        const jobs = isTrial ? trials : pending;
        if (jobs.has(key)) return jobs.get(key);
        const signal = (isTrial ? trialGeneration : generation).signal;
        const send = part => {
            if (spec.url !== speechSpec(settings, line, referenceId, modelOverride).url) throw Error('音频地址已变化，请重试');
            return synthesize(settings.fish, part, onSwitch, signal);
        };
        const job = withSlot(signal, () => cached(key,signal,() => {
            const parts = splitSpeech(spec.body.text);
            if (parts.length === 1) return send(spec);
            const rate = spec.body.sample_rate || (spec.body.format === 'opus' ? 48000 : 44100);
            return joinSpeech(parts, text => {
                const part = { ...spec, body: { ...spec.body, text } };
                return cached(JSON.stringify(part), signal, () => send(part));
            }, rate, signal);
        })).finally(() => {
            if (jobs.get(key) === job) {
                jobs.delete(key);
                onClipsChanged();
            }
        });
        jobs.set(key, job);
        onClipsChanged();
        return job;
    }

    function warm(line) {
        if (!globalThis.indexedDB) return;
        let key;
        try { key = JSON.stringify(speechSpec(settings, line)); } catch { return; }
        if (memory.has(key) || knownCached.has(key) || checkedCache.has(key)) return;
        checkedCache.add(key);
        digest(key).then(id => id && cache('has', id)).then(found => {
            if (found) {
                knownCached.add(key);
                onClipsChanged();
            }
        }).catch(() => { checkedCache.delete(key); });
    }

    function stop() {
        ticket++;
        if (!playing) return;
        const { audio, url, button } = playing;
        playing = null;
        if (audio) {
            audio.onended = null;
            audio.onerror = null;
            audio.pause();
            audio.removeAttribute?.('src');
        }
        if (url) URL.revokeObjectURL(url);
        button.dataset.state = 'idle';
        button.setAttribute('aria-pressed', 'false');
    }

    async function play(button, line, preview = null) {
        const same = playing?.button === button;
        if (same && button.classList?.contains('fv-quote')) {
            const active = playing;
            if (button.dataset.state === 'playing') {
                active.audio.pause();
                button.dataset.state = 'paused';
                button.setAttribute('aria-pressed','false');
            } else if (button.dataset.state === 'paused') {
                button.dataset.state = 'loading';
                try {
                    await active.audio.play();
                    if (playing === active) {
                        button.dataset.state = 'playing';
                        button.setAttribute('aria-pressed','true');
                    }
                } catch (err) {
                    if (playing === active) { stop(); warn(err.message); }
                }
            }
            return;
        }
        stop();
        if (same) return;
        const current = ticket;
        // Instantiate Audio synchronously within the click gesture so mobile
        // browsers and WebViews keep autoplay activation across async IDB reads.
        const audio = new Audio();
        playing = { button, audio };
        button.dataset.state = 'loading';
        button.setAttribute('aria-pressed', 'true');
        try {
            const source = preview?.sample || await clip(line, preview?.id);
            if (current !== ticket) return;
            if (!button.isConnected) return stop();
            const url = typeof source === 'string' ? null : URL.createObjectURL(source);
            playing = { button, audio, url };
            audio.src = url || source;
            audio.onended = () => { if (ticket === current) stop(); };
            audio.onerror = () => {
                if (ticket !== current) return;
                stop();
                (preview?.warn || warn)(preview?.sample ? '样音无法播放，请检查网络或更换音色' : '音频播放失败，请检查格式');
            };
            await audio.play();
            if (current === ticket) button.dataset.state = 'playing';
        } catch (err) {
            if (current !== ticket) return;
            stop();
            if (err.name !== 'AbortError') (preview?.warn || warn)(err.name === 'NotAllowedError' ? '语音已就绪，请再点击一次播放' : err.message);
        }
    }

    function reset() {
        stop();
        generation.abort();
        generation = new AbortController();
        pending.clear();
        onClipsChanged();
    }

    return {
        play, reset, clip, stop, warm,
        trialClip: (line,id,model) => clip(line,id,model,true),
        status(line) {
            // Incomplete settings should never prevent a button from rendering.
            try {
                const key = JSON.stringify(speechSpec(settings, line));
                return memory.has(key) || knownCached.has(key) ? 'ready' : pending.has(key) ? 'pending' : 'idle';
            } catch { return 'idle'; }
        },
        stopPreview() { if (playing?.button.closest('#fv-panel')) stop(); },
        async clear() {
            reset();
            trialGeneration.abort();
            trialGeneration = new AbortController();
            trials.clear();
            memory.clear();
            knownCached.clear();
            checkedCache.clear();
            memoryBytes = 0;
            onClipsChanged();
            if (globalThis.indexedDB) await cache('clear');
        },
    };
}
