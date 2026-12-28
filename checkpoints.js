import { digest } from './audio.js';

// Only interrupted FV batches in this tab may be resumed. Never enqueue arbitrary
// history, and never write message text or credentials into session storage.
const storageKey = 'st-fish-voice:unfinished-v1';
const maxAge = 60 * 60 * 1000;

export async function batchIdentity(chatId,id,message,settings) {
    if (!chatId) return null;
    const {keys,active,concurrency,...audio} = settings.fish;
    return digest(JSON.stringify([chatId,id,message.name,message.send_date,message.swipe_id ?? 0,
        message.mes,audio,settings.voices,settings.pronunciations]));
}

export function createCheckpoints() {
    let stored = [];
    try {
        const data = JSON.parse(sessionStorage.getItem(storageKey));
        if (Array.isArray(data)) stored = data.filter(item=>item && Date.now()-item.time < maxAge &&
            Number.isInteger(item.id) && Array.isArray(item.remaining) && item.remaining.length);
    } catch { /* A restricted WebView can still resume its in-memory requests. */ }
    const initial = [...stored];
    const active = new Map();
    function save() {
        try {
            const items = [...initial,...active.values()].filter(x=>x.remaining.length);
            if (items.length) sessionStorage.setItem(storageKey,JSON.stringify(items));
            else sessionStorage.removeItem(storageKey);
        } catch { /* best effort */ }
    }
    return {
        initial,
        take(item) {
            const i = initial.indexOf(item);
            if (i < 0) return false;
            initial.splice(i,1);
            save();
            return Date.now()-item.time < maxAge;
        },
        track(id,token,indices) {
            const item = { id, token, remaining:[...indices], time:Date.now() };
            if (token) { active.set(token,item); save(); }
            return {
                done(index) {
                    if (!token || active.get(token) !== item) return;
                    item.remaining = item.remaining.filter(i=>i!==index);
                    item.time = Date.now();
                    save();
                },
                finish() {
                    if (!token || active.get(token) !== item) return;
                    active.delete(token);
                    save();
                },
            };
        },
    };
}
