import { speechSpec, synthesize } from './api.js';
import { joinSpeech, splitSpeech } from './speech.js';

// Keep audio out of chat files. In non-secure WebViews or private browsing,
// use a bounded memory cache if persistent storage is unavailable.
let database;
function openDB() {
    return database ??= new Promise((resolve, reject) => {
        const req = indexedDB.open('st-fish-voice-v1', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('clips').createIndex('time', 'time');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => resolve(req.result);
    });
}

async function cache(action, id, blob) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction('clips', action === 'get' ? 'readonly' : 'readwrite');
        const store = tx.objectStore('clips');
        let req;
        if (action === 'put') {
            store.put({ time: Date.now(), blob }, id);
            let size = 0, count = 0;
            const cursor = store.index('time').openCursor(null, 'prev');
            cursor.onsuccess = () => {
                const row = cursor.result;
                if (!row) return;
                size += row.value.blob.size;
                if (++count > 160 || size > 100 * 1024 * 1024) row.delete();
                row.continue();
            };
        } else if (action === 'get') req = store.get(id);
        else store.clear();
        tx.oncomplete = () => resolve(req?.result?.blob);
        tx.onabort = () => reject(tx.error);
    });
}

async function digest(value) {
    if (!globalThis.crypto?.subtle) return null;
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
    return [...new Uint8Array(bytes)].map(x => x.toString(16).padStart(2,'0')).join('');
}

export function createPlayer(settings, onSwitch, warn, onClipsChanged = () => {}) {
    const memory = new Map(), pending = new Map();
    let queue = Promise.resolve(), generation = new AbortController();
    let playing, ticket = 0, memoryBytes = 0;

    async function cached(key, signal, generate) {
        if (signal.aborted) throw new DOMException('已取消', 'AbortError');
        if (memory.has(key)) return memory.get(key);
        const id = await digest(key);
        let blob = id && await cache('get', id).catch(() => null);
        if (!blob) {
            blob = await generate();
            if (id && !signal.aborted) await cache('put', id, blob).catch(() => {});
        }
        if (signal.aborted) throw new DOMException('已取消', 'AbortError');
        memory.set(key, blob);
        memoryBytes += blob.size;
        while (memory.size > 48 || memoryBytes > 48 * 1024 * 1024) {
            const oldest = memory.keys().next().value;
            memoryBytes -= memory.get(oldest).size;
            memory.delete(oldest);
        }
        return blob;
    }

    function clip(line, referenceId) {
        const spec = speechSpec(settings, line, referenceId);
        const key = JSON.stringify(spec);
        if (memory.has(key)) return Promise.resolve(memory.get(key));
        if (pending.has(key)) return pending.get(key);
        const signal = generation.signal;
        const send = part => {
            if (spec.url !== speechSpec(settings, line, referenceId).url) throw Error('音频地址已变化，请重试');
            return synthesize(settings.fish, part, onSwitch, signal);
        };
        const job = queue.then(() => cached(key,signal,() => {
            const parts = splitSpeech(spec.body.text);
            if (parts.length === 1) return send(spec);
            const rate = spec.body.sample_rate || (spec.body.format === 'opus' ? 48000 : 44100);
            return joinSpeech(parts, text => {
                const part = { ...spec, body: { ...spec.body, text } };
                return cached(JSON.stringify(part), signal, () => send(part));
            }, rate, signal);
        })).finally(() => {
            if (pending.get(key) === job) {
                pending.delete(key);
                onClipsChanged();
            }
        });
        pending.set(key, job);
        queue = job.catch(() => {});
        onClipsChanged();
        return job;
    }

    function stop() {
        ticket++;
        if (!playing) return;
        const { audio, url, button } = playing;
        playing = null;
        audio?.pause();
        if (url) URL.revokeObjectURL(url);
        button.dataset.state = 'idle';
        button.setAttribute('aria-pressed', 'false');
    }

    async function play(button, line, preview = null) {
        const same = playing?.button === button;
        stop();
        if (same) return;
        const current = ticket;
        playing = { button };
        button.dataset.state = 'loading';
        button.setAttribute('aria-pressed', 'true');
        try {
            const source = preview?.sample || await clip(line, preview?.id);
            if (current !== ticket) return;
            if (!button.isConnected) return stop();
            const url = typeof source === 'string' ? null : URL.createObjectURL(source);
            const audio = new Audio(url || source);
            playing = { button, audio, url };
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
        play, reset, clip, stop,
        status(line) {
            // Incomplete settings should never prevent a button from rendering.
            try {
                const key = JSON.stringify(speechSpec(settings, line));
                return memory.has(key) ? 'ready' : pending.has(key) ? 'pending' : 'idle';
            } catch { return 'idle'; }
        },
        stopPreview() { if (playing?.button.closest('#fv-panel')) stop(); },
        async clear() {
            reset();
            memory.clear();
            memoryBytes = 0;
            onClipsChanged();
            if (globalThis.indexedDB) await cache('clear');
        },
    };
}
