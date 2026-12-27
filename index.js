import { defaults, strip, filterBody, messagesFor, annotate, marks } from './core.js';
import { analyze } from './api.js';
import { createPlayer } from './audio.js';
import { settingsPanel } from './settings.js';

const context = () => globalThis.SillyTavern.getContext();
const reply = m => m && !m.is_user && !m.is_system && typeof m.mes === 'string';
const report = (msg, kind = 'warning') => {
    if (globalThis.toastr) globalThis.toastr[kind](msg, '对白配音', { escapeHtml: true });
    else console.warn('[Fish Voice]', msg);
};

// Generation interceptors receive prompt copies. Do not modify a live chat object.
globalThis.stFishVoiceStripMarkers = chat => {
    const live = new Set(context().chat);
    chat.forEach((message, index) => {
        if (!reply(message) || !message.mes.includes('⟦FV1：')) return;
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
    if (globalThis.__TAURITAVERN__) initial.fish.proxy = initial.llm.proxy = true;
    const settings = ctx.extensionSettings.stFishVoice ??= initial;
    let ui;
    function save() {
        context().saveSettingsDebounced();
        ui?.saved();
    }
    const player = createPlayer(settings, i => {
        save();
        ui.switched(i);
        report('已使用 Key ' + (i + 1) + ' 合成语音', 'info');
    }, report);
    ui = settingsPanel(settings, save, player);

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

    const pending = new Map();
    const timers = new Map();
    const rowFor = id => document.querySelector('#chat .mes[mesid="' + id + '"]');
    function playControl(line, numbered = false) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'fv-play';
        const title = line.speaker + ' · ' + line.text;
        button.title = title;
        button.setAttribute('aria-label', '播放或停止 ' + title);
        button.setAttribute('aria-pressed', 'false');
        button.dataset.state = 'idle';
        if (numbered) button.textContent = line.speaker;
        button.onclick = e => {
            e.preventDefault();
            e.stopPropagation();
            player.play(button, line);
        };
        return button;
    }

    function renderText(box, message) {
        if (box.querySelector('textarea, .edit_textarea') || !message.mes.includes('⟦FV1：')) return;
        if (typeof message.extra?.display_text === 'string' && !message.extra.display_text.includes('⟦FV1：')) {
            if (!box.querySelector('.fv-translated')) {
                const group = document.createElement('div');
                group.className = 'fv-translated';
                for (const line of marks(message.mes)) group.append(playControl(line, true));
                box.append(group);
            }
            return;
        }
        // Only change marker text nodes. Leave host formatting, widgets and existing listeners intact.
        const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
        const nodes = [];
        while (walker.nextNode()) {
            const node = walker.currentNode;
            if (node.data.includes('⟦FV1：') && !node.parentElement.closest('button,textarea,style,script')) nodes.push(node);
        }
        for (const node of nodes) {
            const lines = marks(node.data);
            if (!lines.length) continue;
            const fragment = document.createDocumentFragment();
            let pos = 0;
            for (const line of lines) {
                fragment.append(node.data.slice(pos,line.start), playControl(line));
                pos = line.end;
            }
            fragment.append(node.data.slice(pos));
            node.replaceWith(fragment);
        }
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
                button.tabIndex = 0;
                button.setAttribute('role','button');
                button.onclick = e => {
                    e.stopPropagation();
                    run(Number(row.getAttribute('mesid')), false);
                };
                button.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); button.click(); } };
                menu.append(button);
            }
            const job = pending.get(message);
            button.className = 'fv-analyze mes_button fa-solid ' + (job ? 'fa-spinner fa-spin' : 'fa-microphone-lines');
            button.title = job ? job.progress : message.mes.includes('⟦FV1：') ? '重新分析对白' : '分析对白';
            button.setAttribute('aria-label',button.title);
        }
        const box = row.querySelector('.mes_text');
        if (box) renderText(box, message);
    }

    async function run(id, automatic) {
        const start = context();
        const message = start.chat[id];
        if (!reply(message) || pending.has(message)) return;
        clearTimeout(timers.get(message));
        timers.delete(message);
        const { mes, swipe_id } = message;
        const editing = () => !!rowFor(id)?.querySelector('.edit_textarea');
        if (editing()) return report('请先保存正在编辑的回复');
        const ctl = new AbortController();
        const valid = expected => !ctl.signal.aborted && context().chatId === start.chatId &&
            context().chat[id] === message && message.mes === expected && message.swipe_id === swipe_id && !editing();
        const job = { ctl, progress:'正在分析对白' };
        pending.set(message,job);
        draw(rowFor(id));
        try {
            const source = strip(mes);
            const filtered = filterBody(source, settings.rules);
            if (!filtered.text.trim()) throw Error('过滤后没有可分析的正文');
            const lines = await analyze(settings.llm, messagesFor(settings, start, filtered.text), ctl.signal);
            if (!valid(mes)) return;
            const { body, accepted, skipped } = annotate(source, filtered, lines);
            if (body !== mes) {
                player.stop();
                message.mes = body;
                if (Array.isArray(message.swipes)) message.swipes[swipe_id ?? 0] = body;
                context().updateMessageBlock(id,message);
                draw(rowFor(id));
                await context().saveChat();
            }
            if (!valid(body)) return;
            if (!automatic || skipped) report('已识别 ' + accepted.length + ' 句对白' +
                (skipped ? '，跳过 ' + skipped + ' 条无法匹配的结果' : ''), skipped ? 'warning' : 'info');
            if (!settings.autoAudio || !accepted.length) return;
            let failed = 0;
            for (const [i,line] of accepted.entries()) {
                if (!valid(body) || !settings.autoAudio) return;
                job.progress = '生成语音 ' + (i+1) + ' / ' + accepted.length;
                draw(rowFor(id));
                try {
                    await player.clip(line);
                } catch (err) {
                    if (![400,404,422].includes(err.status) || !/reference|voice[_ ]?id|音色/i.test(err.message)) throw err;
                    failed++;
                }
            }
            if (failed && valid(body)) report(failed + ' 句合成失败，请检查对应角色的音色 ID');
            else if (!automatic && valid(body)) report('该层语音已就绪','success');
        } catch (err) {
            if (err.name !== 'AbortError' && !ctl.signal.aborted) report(err.message, 'error');
        } finally {
            if (pending.get(message) === job) pending.delete(message);
            draw(rowFor(id));
        }
    }

    function received(id,type) {
        const message = context().chat[id];
        if (!settings.autoAnalyze || !reply(message) || ['first_message','quiet','impersonate'].includes(type)) return;
        clearTimeout(timers.get(message));
        const swipe = message.swipe_id;
        timers.set(message, setTimeout(() => {
            timers.delete(message);
            if (settings.autoAnalyze && context().chat[id] === message && message.swipe_id === swipe) run(Number(id), true);
        }, 300));
    }
    function cancelAll() {
        for (const timer of timers.values()) clearTimeout(timer);
        timers.clear();
        for (const job of pending.values()) job.ctl.abort();
        pending.clear();
        player.reset();
    }

    const scan = () => {
        mountMenu();
        document.querySelectorAll('#chat .mes[mesid]').forEach(draw);
    };
    const events = ctx.eventTypes ?? ctx.event_types;
    const on = (key, fn) => { if (events[key]) ctx.eventSource.on(events[key],fn); };
    on('MESSAGE_RECEIVED',received);
    on('CHAT_CHANGED', () => { cancelAll(); scan(); });
    on('APP_READY',scan);
    for (const event of ['MESSAGE_SWIPED','MESSAGE_EDITED','MESSAGE_DELETED']) {
        on(event, id => {
            player.stop();
            const m = context().chat[id];
            pending.get(m)?.ctl.abort();
            pending.delete(m);
            clearTimeout(timers.get(m));
            timers.delete(m);
            draw(rowFor(Number(id)));
        });
    }
    const observer = new MutationObserver(records => {
        const rows = new Set();
        for (const { target, addedNodes } of records) {
            const parent = target.closest?.('.mes[mesid]');
            if (parent) rows.add(parent);
            else for (const node of addedNodes) {
                if (node.matches?.('.mes[mesid]')) rows.add(node);
                else node.querySelectorAll?.('.mes[mesid]').forEach(r => rows.add(r));
            }
        }
        rows.forEach(draw);
    });
    observer.observe(document.getElementById('chat'), { childList: true, subtree: true, attributes:true, attributeFilter:['mesid'] });
    scan();
    if (!document.getElementById('fv-wand')) {
        const late = new MutationObserver(() => { mountMenu(); if (document.getElementById('fv-wand')) late.disconnect(); });
        late.observe(document.body, { childList:true, subtree:true });
    }
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initialize, {once:true});
else initialize();
