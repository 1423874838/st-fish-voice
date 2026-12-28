import { batchIdentity, createCheckpoints } from './checkpoints.js';
import { highlightDialogue } from './highlight.js';
import { defaults, quoteBounds, strip, withoutTalkEmo, withoutDirections, filterBody, messagesFor, annotate, marks, hasMarkers } from './core.js';
import { analyze } from './api.js';
import { createPlayer } from './audio.js';
import { settingsPanel } from './settings.js';

const context = () => globalThis.SillyTavern.getContext();
const reply = m => m && !m.is_user && !m.is_system && typeof m.mes === 'string';
const report = (msg, kind = 'warning') => {
    if (globalThis.toastr) globalThis.toastr[kind](msg, 'Fish Voice · 对白配音', { escapeHtml: true });
    else console.warn('[Fish Voice]', msg);
};

// Generation interceptors receive prompt copies. Do not modify a live chat object.
globalThis.stFishVoiceStripMarkers = chat => {
    const live = new Set(context().chat);
    chat.forEach((message, index) => {
        if (!reply(message) || !(hasMarkers(message.mes) || hasMarkers(message.original_mes))) return;
        if (live.has(message)) {
            if (chat === context().chat) return;
            message = chat[index] = { ...message };
        }
        message.mes = strip(message.mes);
        if (typeof message.original_mes === 'string') message.original_mes = strip(message.original_mes);
    });
};

function initialize() {
    if (document.getElementById('fv-panel')) return;
    const ctx = context();
    const initial = defaults();
    if (globalThis.__TAURITAVERN__) initial.fish.proxy = true;
    const settings = ctx.extensionSettings.stFishVoice ??= initial;
    settings.pronunciations ??= [];
    settings.fish.concurrency ??= 1;
    settings.highlightQuotes ??= false;
    let highlighted = settings.highlightQuotes;
    let ui;
    function save() {
        context().saveSettingsDebounced();
        ui?.saved();
        if (highlighted !== settings.highlightQuotes) {
            highlighted = settings.highlightQuotes;
            player.stop();
            const host = context();
            for (const row of document.querySelectorAll('#chat .mes[mesid]')) {
                const id = Number(row.getAttribute('mesid')), message = host.chat[id];
                if (!reply(message) || row.querySelector('.edit_textarea') ||
                    !hasMarkers(message.mes) && !hasMarkers(message.extra?.display_text)) continue;
                host.updateMessageBlock(id, message);
                draw(rowFor(id));
            }
        }
    }
    const controls = new WeakMap();
    const player = createPlayer(settings, i => {
        save();
        ui.switched(i);
        report('已使用 Key ' + (i + 1) + ' 合成语音', 'info');
    }, report, refreshClips);
    ui = settingsPanel(settings, save, player);
    document.getElementById('fv-panel').addEventListener('close', refreshClips);

    function lineFor(button) {
        let line = controls.get(button);
        if (line) return line;
        if (button.dataset.fvSpeaker && button.dataset.fvText) {
            line = { speaker: button.dataset.fvSpeaker, text: button.dataset.fvText };
            controls.set(button, line);
            return line;
        }
        const row = button.closest?.('.mes[mesid]');
        if (!row) return null;
        const message = context().chat?.[Number(row.getAttribute('mesid'))];
        if (!reply(message)) return null;
        const display = message.extra?.display_text;
        const source = hasMarkers(display) ? display : message.mes;
        const lines = marks(source);
        const index = [...row.querySelectorAll('.fv-play,.fv-quote')].indexOf(button);
        line = index >= 0 ? lines[index] : null;
        if (line) {
            button.dataset.fvSpeaker = line.speaker;
            button.dataset.fvText = line.text;
            controls.set(button, line);
        }
        return line;
    }

    function refreshClip(button) {
        const line = lineFor(button);
        if (!line) return;
        const state = player.status(line);
        if (state === 'idle') player.warm(line);
        if (button.dataset.clip === state) return;
        button.dataset.clip = state;
        const prefix = state === 'pending' ? '正在准备语音 · ' : state === 'ready' ? '语音已就绪 · ' : '';
        button.title = prefix + line.speaker + ' · ' + line.text;
        button.setAttribute('aria-label', (button.classList.contains('fv-quote') ? '播放或暂停 ' : '播放或停止 ') + button.title);
    }
    function refreshClips() {
        document.querySelectorAll('#chat .fv-play, #chat .fv-quote').forEach(refreshClip);
    }

    // Delegate play clicks on document so buttons keep working even if another
    // extension or host re-render clones nodes or rewrites .mes_text innerHTML.
    document.addEventListener('click', e => {
        const button = e.target?.closest?.('#chat .fv-play, #chat .fv-quote');
        if (!button) return;
        const line = lineFor(button);
        if (!line) return;
        e.preventDefault();
        e.stopPropagation();
        const group = quoteGroup(button);
        player.play(group[0] || button, line);
    });

    document.addEventListener('keydown', e => {
        if (!e.target?.matches?.('#chat .fv-quote') || !['Enter',' '].includes(e.key)) return;
        e.preventDefault();
        if (!e.repeat) e.target.click();
    });

    function quoteGroup(el) {
        const index = el.dataset.fvIndex;
        if (!index || !/^\d+$/.test(index)) return [];
        return el.closest('.mes_text')?.querySelectorAll('.fv-quote[data-fv-index="' + index + '"]') || [];
    }

    function mountMenu() {
        for (const [location, id] of [['#extensionsMenu','fv-wand'], ['#extensions_settings','fv-settings']]) {
            const root = document.querySelector(location);
            if (!root || document.getElementById(id)) continue;
            const entry = document.createElement('div');
            entry.id = id;
            entry.className = id === 'fv-wand' ? 'list-group-item flex-container flexGap5' : 'menu_button menu_button_icon';
            entry.innerHTML = '<i class="fa-solid fa-wave-square extensionsMenuExtensionButton"></i><span>对白配音</span>';
            entry.tabIndex = 0;
            entry.setAttribute('role','button');
            entry.onclick = () => ui.open();
            entry.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); entry.click(); } };
            root.append(entry);
        }
    }

    const checkpoints = createCheckpoints();
    let activeChat = ctx.chatId ?? ctx.chat;
    const pending = new Map();
    const timers = new Map();
    const rowFor = id => document.querySelector('#chat .mes[mesid="' + id + '"]');
    function playControl(line, numbered = false) {
        const button = document.createElement(highlighted ? 'span' : 'button');
        if (highlighted) {
            button.tabIndex = 0;
            button.setAttribute('role','button');
        } else button.type = 'button';
        button.className = highlighted ? 'fv-quote' : 'fv-play';
        button.dataset.fvSpeaker = line.speaker;
        button.dataset.fvText = line.text;
        controls.set(button, line);
        refreshClip(button);
        button.setAttribute('aria-pressed', 'false');
        button.dataset.state = 'idle';
        if (numbered) button.textContent = line.speaker;
        return button;
    }

    function renderText(box, message) {
        const display = message.extra?.display_text;
        const useOriginal = highlighted && hasMarkers(message.mes);
        const source = useOriginal || !hasMarkers(display) ? message.mes : display;
        if (!hasMarkers(source) || box.querySelector('.edit_textarea')) return;
        const lines = marks(source);
        if (!lines.length) return;
        if (highlighted && lines.every(line => !line.payload)) {
            const quotes = message.extra?.fvQuotes?.[message.swipe_id ?? 0] || [];
            highlightDialogue(box,source,lines,quotes,playControl);
            box.querySelectorAll('.fv-quote').forEach(refreshClip);
            return;
        }

        // Form a text index across inline markup without rebuilding the host's HTML.
        // A sentinel prevents a match from crossing another control or a code block.
        const nodes = [];
        let text = '';
        const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
            const node = walker.currentNode;
            if (node.parentElement.closest('.fv-quote,button,textarea,style,script,pre,code,.sttts-utterance')) {
                text += '\0';
                continue;
            }
            nodes.push({node, offset:text.length});
            text += node.data;
        }
        const matches = [];
        let cursor = 0;
        const quotes = message.extra?.fvQuotes?.[message.swipe_id ?? 0] || [];
        for (const [i,line] of lines.entries()) {
            const raw = source.slice(line.start,line.end);
            const variants = line.payload
                ? [raw, '<i-tts>' + line.payload + '</i-tts>', '&lt;i-tts&gt;' + line.payload + '&lt;/i-tts&gt;', line.payload]
                : [raw, withoutDirections(raw)];
            let start = -1, end;
            for (const value of variants) {
                const index = text.indexOf(value, cursor);
                if (index >= 0 && (start < 0 || index < start)) {
                    start = index;
                    end = index + value.length;
                }
            }
            if (start < 0) continue;
            const quote = quotes[i] || line.quote;
            const bounds = highlighted && quoteBounds(text.slice(cursor,start), quote, line.text);
            const selection = bounds && bounds.map(n => n + cursor);
            matches.push({start,end,line,selection});
            cursor = end;
        }
        // Work backwards to preserve earlier offsets even in a shared text node.
        for (const {start,end,line,selection} of matches.reverse()) {
            const a = nodes.find(x => x.offset + x.node.length > start);
            const b = nodes.find(x => x.offset + x.node.length >= end);
            const range = document.createRange();
            range.setStart(a.node,start-a.offset);
            range.setEnd(b.node,end-b.offset);
            const control = playControl(line);
            if (highlighted) {
                const selected = document.createRange();
                if (selection) {
                    const [from,to] = selection;
                    const first = nodes.find(x => x.offset + x.node.length > from);
                    const last = nodes.find(x => x.offset + x.node.length >= to);
                    selected.setStart(first.node,from-first.offset);
                    selected.setEnd(last.node,to-last.offset);
                }
                range.deleteContents();
                if (selection) {
                    control.append(selected.extractContents());
                    selected.insertNode(control);
                } else if (line.payload && line.quote) {
                    control.textContent = line.quote;
                    range.insertNode(control);
                }
                continue;
            }
            const element = a.node.parentElement.closest('i-tts');
            if (element && element.contains(b.node) && element.textContent === line.payload) element.replaceWith(control);
            else {
                range.deleteContents();
                range.insertNode(control);
            }
        }
        if (!highlighted && !matches.length && !box.querySelector('.fv-play,.sttts-play,pre,code')) {
            const group = document.createElement('div');
            group.className = 'fv-translated';
            for (const line of lines) group.append(playControl(line, true));
            box.append(group);
        }
        box.querySelectorAll('.fv-play,.fv-quote').forEach(refreshClip);
    }

    function draw(row) {
        if (!row?.isConnected) return;
        const id = Number(row.getAttribute('mesid'));
        const message = context().chat[id];
        const menu = row.querySelector('.extraMesButtons') || row.querySelector('.mes_buttons');
        let button = menu?.querySelector('.fv-analyze');
        if (!reply(message)) return button?.remove();
        if (menu) {
            if (!button) {
                button = document.createElement('div');
                button.dataset.fvLabel = 'FV';
                button.tabIndex = 0;
                button.setAttribute('role','button');
                button.onclick = e => {
                    e.stopPropagation();
                    run(Number(row.getAttribute('mesid')), false);
                };
                button.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); button.click(); } };
                menu.append(button);
            }
            const job = pending.get(id);
            button.className = 'fv-analyze mes_button fa-solid ' + (job ? 'fa-spinner fa-spin' : 'fa-microphone-lines');
            const describe = () => {
                const action = hasMarkers(message.mes) ? '重新分析对白' : '分析对白';
                button.title = 'Fish Voice · ' + (job ? job.progress : action + '（' + settings.presets[settings.preset].name + '）');
                button.setAttribute('aria-label',button.title);
            };
            button.onmouseenter = button.onfocus = describe;
            describe();
        }
        const box = row.querySelector('.mes_text');
        if (box) renderText(box, message);
    }

    // Chat persistence can wait on unrelated writes or fail after the host has
    // rendered our markers. Neither should block the audio queue or lock the row.
    async function persist(ctx) {
        try {
            await ctx.saveChat();
        } catch {
            if (context().chatId === ctx.chatId) report('聊天保存失败，刷新后可能丢失本次对白标记', 'error');
        }
    }

    async function run(id, automatic, resume = null) {
        const start = context();
        const message = start.chat[id];
        if (!reply(message) || pending.has(id)) return;
        clearTimeout(timers.get(id));
        timers.delete(id);
        const { mes, send_date, name:author } = message;
        const chatId = start.chatId;
        activeChat = chatId ?? start.chat;
        const swipe = message.swipe_id ?? 0;
        const editing = () => !!rowFor(id)?.querySelector('.edit_textarea');
        if (editing()) return report('请先保存正在编辑的回复');
        const ctl = new AbortController();
        // Hosts may replace the object and initialize swipe_id during a save.
        // Always target the live reply, and stop on actual edits or navigation.
        const valid = expected => {
            const ctx = context(), current = ctx.chat[id];
            return !ctl.signal.aborted && ctx.chatId === chatId && reply(current) &&
                current.send_date === send_date && current.name === author &&
                (current.swipe_id ?? 0) === swipe && current.mes === expected && !editing();
        };
        const name = settings.presets[settings.preset].name;
        const job = { ctl, progress:'正在分析对白（' + name + '）', isCurrent:() => valid(mes) };
        let checkpoint;
        pending.set(id,job);
        draw(rowFor(id));
        try {
            let body = mes, accepted;
            if (resume) {
                accepted = marks(mes);
            } else {
                const source = withoutTalkEmo(strip(mes));
                const filtered = filterBody(source, settings.rules);
                if (!filtered.text.trim()) throw Error('过滤后没有可分析的正文');
                const lines = await analyze(settings.llm, messagesFor(settings, start, filtered.text), ctl.signal);
                if (!valid(mes)) return;
                const result = annotate(source, filtered, lines);
                body = result.body;
                accepted = result.accepted;
                const { quotes, skipped } = result;
                job.isCurrent = () => valid(body);
                if (body !== mes || JSON.stringify(message.extra?.fvQuotes?.[swipe] ?? []) !== JSON.stringify(quotes)) {
                    player.stop();
                    const ctx = context(), current = ctx.chat[id];
                    current.extra ??= {};
                    current.extra.fvQuotes ??= {};
                    current.extra.fvQuotes[swipe] = quotes;
                    current.mes = body;
                    if (Array.isArray(current.swipes)) current.swipes[swipe] = body;
                    ctx.updateMessageBlock(id,current);
                    draw(rowFor(id));
                    void persist(ctx);
                }
                if (!valid(body)) return;
                if (!automatic || skipped) report('预设「' + name + '」已识别 ' + accepted.length + ' 句对白' +
                    (skipped ? '，跳过 ' + skipped + ' 条无法匹配的结果' : ''), skipped ? 'warning' : 'info');
            }
            if (!settings.autoAudio || !accepted.length) return;
            const indices = resume ? [...new Set(resume.remaining)].filter(i=>Number.isInteger(i) && i>=0 && i<accepted.length)
                : accepted.map((_,i)=>i);
            if (!indices.length) return;
            const token = resume?.token ?? await batchIdentity(chatId,id,context().chat[id],settings);
            if (!valid(body) || !settings.autoAudio) return;
            checkpoint = checkpoints.track(id,token,indices);
            const limit = Math.min(5, Math.max(1, Math.floor(Number(settings.fish?.concurrency)) || 1));
            let failed = 0, completed = accepted.length - indices.length, nextIndex = 0, fatal = null;
            const updateProgress = () => {
                job.progress = '生成语音 ' + Math.min(completed + 1, accepted.length) + ' / ' + accepted.length;
                draw(rowFor(id));
            };
            updateProgress();
            const worker = async () => {
                while (!fatal) {
                    if (!valid(body) || !settings.autoAudio) return;
                    if (nextIndex >= indices.length) return;
                    const i = indices[nextIndex++];
                    try {
                        await player.clip(accepted[i]);
                        checkpoint.done(i);
                        completed++;
                        if (!fatal && valid(body)) updateProgress();
                    } catch (err) {
                        if (err.name === 'AbortError') { fatal = err; return; }
                        const lineError = [400,404,422].includes(err.status) &&
                            /reference|voice[_ ]?id|音色|\btext\b|文本/i.test(err.message);
                        if (!lineError && !err.interruption) {
                            if (!fatal) fatal = Error('预生成在第 ' + (i+1) + ' 句停止：' + err.message);
                            return;
                        }
                        if (!failed) report('第 ' + (i+1) + ' 句预生成失败：' + err.message);
                        checkpoint.done(i);
                        failed++;
                        completed++;
                        if (!fatal && valid(body)) updateProgress();
                    }
                }
            };
            await Promise.all(Array.from({ length: Math.min(limit, indices.length) }, worker));
            if (fatal) throw fatal;
            if (failed && valid(body)) report(failed + ' 句合成失败，可点击对应按钮重试');
            else if (completed === accepted.length && valid(body)) report('该层 ' + accepted.length + ' 句语音已就绪','success');
        } catch (err) {
            if (err.name !== 'AbortError' && !ctl.signal.aborted) report(err.message, 'error');
        } finally {
            checkpoint?.finish();
            if (pending.get(id) === job) pending.delete(id);
            draw(rowFor(id));
        }
    }

    function received(id,type) {
        id = Number(id);
        const message = context().chat[id];
        if (!settings.autoAnalyze || !reply(message) || ['first_message','quiet','impersonate'].includes(type)) return;
        clearTimeout(timers.get(id));
        const swipe = message.swipe_id ?? 0;
        timers.set(id, setTimeout(() => {
            timers.delete(id);
            const current = context().chat[id];
            if (settings.autoAnalyze && reply(current) && (current.swipe_id ?? 0) === swipe &&
                (current === message || current.mes === message.mes && current.send_date === message.send_date)) run(id, true);
        }, 300));
    }
    function cancelAll() {
        for (const timer of timers.values()) clearTimeout(timer);
        timers.clear();
        for (const job of pending.values()) job.ctl.abort();
        pending.clear();
        player.reset();
    }

    async function resumeBatches() {
        if (!settings.autoAudio || document.hidden) return;
        const start = context(), chatId = start.chatId;
        if (!chatId) return;
        for (const item of [...checkpoints.initial]) {
            const message = start.chat[item.id];
            if (!reply(message) || !hasMarkers(message.mes)) continue;
            const body = message.mes;
            const token = await batchIdentity(chatId,item.id,message,settings);
            if (token !== item.token || context().chatId !== chatId ||
                context().chat[item.id]?.mes !== body || !settings.autoAudio || document.hidden) continue;
            if (checkpoints.take(item) && !pending.has(item.id)) void run(item.id,true,item);
        }
    }
    const scan = () => {
        mountMenu();
        document.querySelectorAll('#chat .mes[mesid]').forEach(draw);
    };
    const events = ctx.eventTypes ?? ctx.event_types;
    const on = (key, fn) => { if (events[key]) ctx.eventSource.on(events[key],fn); };
    on('MESSAGE_RECEIVED',received);
    function syncChat() {
        const current = context();
        const id = current.chatId ?? current.chat;
        if (id !== activeChat) {
            cancelAll();
            ui.clearLog();
        }
        activeChat = id;
        scan();
        void resumeBatches();
    }
    on('CHAT_CHANGED',syncChat);
    on('APP_READY',syncChat);
    function foreground() {
        if (document.hidden) return;
        refreshClips();
        void resumeBatches();
    }
    document.addEventListener('visibilitychange',foreground);
    window.addEventListener('pageshow',foreground);
    for (const event of ['MESSAGE_SWIPED','MESSAGE_EDITED','MESSAGE_DELETED']) {
        on(event, id => {
            id = Number(id);
            // A host can announce our own update as an edit.
            if (event === 'MESSAGE_EDITED' && pending.get(id)?.isCurrent()) return;
            player.stop();
            pending.get(id)?.ctl.abort();
            pending.delete(id);
            clearTimeout(timers.get(id));
            timers.delete(id);
            draw(rowFor(id));
        });
    }
    const observer = new MutationObserver(records => {
        const rows = new Set();
        for (const { target, addedNodes, attributeName } of records) {
            if (attributeName === 'data-state') {
                if (target.matches('.fv-quote[data-fv-index]') && target.tabIndex === 0) {
                    for (const part of quoteGroup(target)) {
                        if (part !== target && part.dataset.state !== target.dataset.state)
                            part.dataset.state = target.dataset.state;
                    }
                }
                continue;
            }
            const element = target.nodeType === 3 ? target.parentElement : target;
            const parent = element?.closest?.('.mes[mesid]');
            if (parent) rows.add(parent);
            else for (const node of addedNodes) {
                if (node.matches?.('.mes[mesid]')) rows.add(node);
                else node.querySelectorAll?.('.mes[mesid]').forEach(r => rows.add(r));
            }
        }
        rows.forEach(draw);
    });
    const observeChat = () => {
        const chatEl = document.getElementById('chat');
        if (!chatEl || chatEl.dataset.fvObserved) return !!chatEl;
        chatEl.dataset.fvObserved = '1';
        observer.observe(chatEl, { childList: true, characterData:true, subtree: true, attributes:true, attributeFilter:['mesid','data-state'] });
        return true;
    };
    observeChat();
    scan();
    void resumeBatches();
    if (!document.getElementById('fv-wand') || !document.getElementById('chat')) {
        const late = new MutationObserver(() => {
            mountMenu();
            if (observeChat()) scan();
            if (document.getElementById('fv-wand') && document.getElementById('chat')) late.disconnect();
        });
        late.observe(document.body, { childList:true, subtree:true });
    }
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initialize, {once:true});
else initialize();
