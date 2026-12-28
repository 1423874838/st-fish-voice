// Trial audio has a separate lifetime from the evictable dialogue cache.
// Only the local database namespace goes into the host's extension settings.
const capacity = 10;

function openTrials(id) {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open('st-fish-voice-trials-' + id, 1);
        req.onupgradeneeded = () => req.result.createObjectStore('recent', { autoIncrement:true });
        req.onblocked = req.onerror = () => reject(Error('试听记录存储不可用'));
        req.onsuccess = () => resolve(req.result);
    });
}

async function transact(id, action, item) {
    const record = item && {
        time:item.time, speaker:item.speaker, text:item.text, model:item.model,
        data:await item.blob.arrayBuffer(), type:item.blob.type,
    };
    const db = await openTrials(id);
    try {
        return await new Promise((resolve,reject) => {
            const tx = db.transaction('recent', action === 'read' ? 'readonly' : 'readwrite');
            const store = tx.objectStore('recent');
            let result;
            tx.oncomplete = () => resolve(result?.result);
            tx.onabort = () => reject(tx.error || Error('无法更新试听记录'));
            if (action === 'read') result = store.getAll();
            else if (action === 'clear') store.clear();
            else {
                // Insert and evict in one transaction, including concurrent tabs.
                store.add(record);
                const request = store.openKeyCursor(null,'prev');
                let count = 0;
                request.onsuccess = () => {
                    const cursor = request.result;
                    if (!cursor) return;
                    if (++count > capacity) store.delete(cursor.primaryKey);
                    cursor.continue();
                };
            }
        });
    } finally { db.close(); }
}

export function createTrialHistory(settings, save) {
    const entries = [];
    let ready, writes = Promise.resolve(), temporary = false;
    async function load() {
        if (!settings.trialHistoryId) return;
        try {
            const records = await transact(settings.trialHistoryId,'read');
            for (const {data,type,...meta} of records.reverse().slice(0,capacity)) {
                if (data?.byteLength) entries.push({...meta,blob:new Blob([data],{type})});
            }
        } catch { temporary = true; }
    }
    const init = () => ready || (ready = load());
    function update(item) {
        writes = writes.then(async () => {
            await init();
            if (item) {
                entries.unshift(item);
                if (entries.length > capacity) entries.pop();
            } else entries.length = 0;
            try {
                if (!settings.trialHistoryId) {
                    if (!item) return;
                    if (!globalThis.indexedDB) throw Error('IndexedDB unavailable');
                    settings.trialHistoryId = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
                    save();
                }
                await transact(settings.trialHistoryId,item ? 'add' : 'clear',item);
                if (!item) temporary = false;
            } catch { temporary = true; }
        });
        return writes;
    }
    return { init, entries, add:update, clear:() => update(null), get temporary(){ return temporary; } };
}
