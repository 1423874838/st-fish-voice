import { speechSpec, synthesize } from './api.js';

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

export function createPlayer(settings, onSwitch, warn) {
    const memory = new Map(), pending = new Map();
    let queue = Promise.resolve(), generation = new AbortController();
    let playing, ticket = 0;

    function clip(line) {
        const spec = speechSpec(settings, line);
        const key = JSON.stringify(spec);
        if (memory.has(key)) return Promise.resolve(memory.get(key));
        if (pending.has(key)) return pending.get(key);
        const signal = generation.signal;
        const job = queue.then(async () => {
            const id = await digest(key);
            let blob = id && await cache('get', id).catch(() => null);
            if (!blob) {
                if (spec.url !== speechSpec(settings, line).url) throw Error('音频地址已变化，请重试');
                blob = await synthesize(settings.fish, spec, onSwitch, signal);
                if (id && !signal.aborted) await cache('put', id, blob).catch(() => {});
            }
            if (signal.aborted) throw new DOMException('已取消', 'AbortError');
            memory.set(key, blob);
            if (memory.size > 48) memory.delete(memory.keys().next().value);
            return blob;
        }).finally(() => { if (pending.get(key) === job) pending.delete(key); });
        pending.set(key, job);
        queue = job.catch(() => {});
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

    async function play(button, line) {
        const same = playing?.button === button;
        stop();
        if (same) return;
        const current = ticket;
        playing = { button };
        button.dataset.state = 'loading';
        button.setAttribute('aria-pressed', 'true');
        try {
            const blob = await clip(line);
            if (current !== ticket) return;
            if (!button.isConnected) return stop();
            const url = URL.createObjectURL(blob);
            const audio = new Audio(url);
            playing = { button, audio, url };
            audio.onended = () => { if (ticket === current) stop(); };
            await audio.play();
            if (current === ticket) button.dataset.state = 'playing';
        } catch (err) {
            if (current !== ticket) return;
            stop();
            if (err.name !== 'AbortError') warn(err.name === 'NotAllowedError' ? '语音已就绪，请再点击一次播放' : err.message);
        }
    }

    function reset() {
        stop();
        generation.abort();
        generation = new AbortController();
        pending.clear();
    }

    return {
        play, reset, clip, stop,
        async clear() {
            reset();
            memory.clear();
            if (globalThis.indexedDB) await cache('clear');
        },
    };
}
