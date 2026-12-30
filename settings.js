import { createTrialHistory } from './trials.js';
import { defaultPreset, readPreset, filterBody, presetMessages, pronunciationEntry } from './core.js';
import { listModels, wallet, searchVoices, getVoice, readLogs, clearLogs } from './api.js';

const engines = ['s3-pro','s3-pro-free','s2.1-pro','s2.1-pro-free','s2-pro','drama-3','s1'];
const tabs = [
    ['副 API', 'plug', '连接兼容 OpenAI 对话补全的服务，识别说话人和语气。'],
    ['音频 API', 'wave-square', '配置 Fish Audio 合成参数与可轮换的密钥。'],
    ['角色音色', 'users', '为每个说话人指定 Fish Audio 音色。'],
    ['预设', 'layer-group', '启用的条目将按顺序发送，最后附上过滤后的正文。'],
    ['正则', 'filter', '按顺序剔除无需分析的文本，聊天原文会保留。'],
    ['其他设置', 'sliders', '决定何时调用服务，管理本机的语音缓存。'],
    ['读音修正', 'book', '所有预设共用这份词表。副 API 分析时会收到启用的规则，仅修正朗读文本。'],
    ['试听', 'play', '选择说话人和模型，直接合成输入的台词。试听不会改变剧情配音模型，也不会写入聊天。'],
];
const paths = {
    book:'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5Q17 3 12 6v14',
    search:'M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0m-2 6 6 6',
    play:'M6 4l13 8-13 8Z',
    back:'M20 12H4m7-7-7 7 7 7',
    'wave-square':'M3 10v4m4-9v14m5-17v20m5-16v12m4-9v6',
    plug:'M8 7V3m8 4V3M5 7h14v3a7 7 0 0 1-14 0ZM12 17v5',
    users:'M15 20v-2a6 6 0 0 0-12 0v2M12.5 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0M16 4a3 3 0 0 1 0 6m1 3q5 1 5 7',
    'layer-group':'m2 7 10-5 10 5-10 5ZM2 12l10 5 10-5M2 17l10 5 10-5',
    filter:'M3 4h18l-7 9v6l-4 2v-8Z',
    sliders:'M3 7h4m5 0h9M3 17h9m5 0h4M12 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M17 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0',
    'xmark':'m6 6 12 12M6 18 18 6',
    eye:'M2 12q10-15 20 0-10 15-20 0ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
    rotate:'M20 10a8 8 0 1 0-1 7M20 4v6h-6',
    plus:'M5 12h14M12 5v14',
    'trash-can':'M3 6h18M9 6V3h6v3m3 0-1 15H7L6 6m4 4v7m4-7v7',
    wallet:'M21 8H4q-3-2 0-4h14v4M3 7v13h18V8m0 4h-6v4h6',
    copy:'M9 9h12v12H9zM5 15H3V3h12v2',
    'file-import':'M3 15v5h18v-5M12 3v12m-5-5 5 5 5-5',
    'file-export':'M3 15v5h18v-5M12 15V3m-5 5 5-5 5 5',
    'arrow-up':'M12 20V4m-7 7 7-7 7 7',
    'arrow-down':'M12 4v16m-7-7 7 7 7-7',
};
const icon = name => `<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`;
const esc = text => String(text).replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const option = (value, label, selected) => `<option value="${esc(value)}" ${String(value) === String(selected) ? 'selected' : ''}>${esc(label)}</option>`;
const btn = (action, title, glyph, primary = false) => `<button type="button" data-do="${action}" class="${primary ? 'fv-accent' : ''}">${icon(glyph)}${title}</button>`;
const mini = (action, title, glyph, disabled = false) => `<button type="button" class="fv-icon" data-do="${action}" title="${title}" aria-label="${title}" ${disabled ? 'disabled' : ''}>${icon(glyph)}</button>`;
const row = content => `<div class="fv-row">${content}</div>`;
const grid = content => `<div class="fv-grid">${content}</div>`;
const note = text => `<p class="fv-note">${text}</p>`;
const section = (name, content) => `<section><h3>${name}</h3>${content}</section>`;
const choices = list => list.map(x => `<option value="${esc(x)}"></option>`).join('');
const order = (i, length) => mini('up','上移','arrow-up',i===0) + mini('down','下移','arrow-down',i===length-1) + mini('remove','删除','trash-can');

export function settingsPanel(settings, save, player) {
    const dialog = document.createElement('dialog');
    dialog.id = 'fv-panel';
    dialog.lang = 'zh-CN';
    dialog.setAttribute('aria-label', '对白配音设置');
    dialog.innerHTML = `
        <header><div class="fv-logo">${icon('wave-square')}</div><strong>对白配音</strong><small>FISH VOICE</small>
          <span class="fv-saved">自动保存</span>${mini('close','关闭','xmark')}</header>
        <div class="fv-shell">
            <nav>${tabs.map(([name, glyph], i) => `<button data-tab="${i}">${icon(glyph)}${name}</button>`).join('')}</nav>
            <div class="fv-scroll"><div class="fv-content"></div></div>
        </div><div class="fv-status" role="status" hidden></div>`;
    document.body.append(dialog);
    const $ = selector => dialog.querySelector(selector);
    const panel = $('.fv-content');
    const balances = new Map();
    let tab = 0, models = [], statusTimer, switchTimer, fetching = false;
    const { llm, fish, voices, rules, presets, pronunciations } = settings;
    const preset = () => presets[settings.preset];
    const items = () => [null, fish.keys, voices, preset().entries, rules, null, pronunciations][tab];
    const status = (msg, bad = false) => {
        const box = $('.fv-status');
        box.textContent = msg;
        box.classList.toggle('fv-bad', bad);
        box.hidden = false;
        clearTimeout(statusTimer);
        statusTimer = setTimeout(() => box.hidden = true, bad ? 6500 : 3200);
    };

    // Keep the trial draft in memory only. Track the voice by object so removal
    // or reordering of other voices cannot silently change the selected speaker.
    const trial = { voice:null, model:'', text:'' };
    const recent = createTrialHistory(settings,save);
    const jobs = new Set();
    const rows = new Map();
    let trialUrl, lastError = '', autoplay;
    function draftKey() {
        return JSON.stringify([trial.voice?.id ?? fish.defaultVoice, $('#fv-trial-model').value, trial.text.trim()]);
    }
    function refreshTrialStatus() {
        const button = $('[data-do="generateTrial"]');
        if (!button) return;
        button.disabled = jobs.has(draftKey());
        button.setAttribute('aria-busy',String(button.disabled));
        $('#fv-trial-status').textContent = jobs.size ? '正在生成 ' + jobs.size + ' 条试听，切换页面后会继续。' : lastError;
    }
    function releaseAudio(audio) {
        if (!audio?.hasAttribute('src')) return;
        audio.onerror = audio.onplay = null;
        audio.pause();
        URL.revokeObjectURL(audio.src);
        audio.removeAttribute('src');
        audio.load();
    }
    function clearTrial() {
        autoplay = null;
        const audio = $('#fv-trial-audio');
        if (audio) {
            releaseAudio(audio);
            audio.hidden = true;
        }
        trialUrl = null;
    }
    function leaveTrial() {
        clearTrial();
        for (const row of rows.values()) releaseAudio(row.querySelector('audio'));
        rows.clear();
    }
    function bindPlayback(audio) {
        audio.onplay = () => {
            player.stop();
            for (const other of panel.querySelectorAll('audio')) if (other !== audio) other.pause();
            if (audio.id !== 'fv-trial-audio') autoplay = null;
        };
        audio.onerror = () => status('无法播放该音频，请检查音频格式或改用 MP3。',true);
    }
    function renderHistory() {
        const list = $('#fv-trial-history');
        if (!list) return;
        for (const [item,row] of rows) {
            if (recent.entries.includes(item)) continue;
            releaseAudio(row.querySelector('audio'));
            row.remove();
            rows.delete(item);
        }
        // Preserve the playback position of older recordings when a job finishes.
        for (const item of [...recent.entries].reverse()) {
            if (rows.has(item)) continue;
            const row = document.createElement('article');
            const name = document.createElement('strong');
            name.textContent = item.speaker;
            const meta = document.createElement('p');
            meta.className = 'fv-note';
            meta.textContent = item.model + ' · ' + new Date(item.time).toLocaleString();
            const text = document.createElement('p');
            text.textContent = item.text;
            const audio = document.createElement('audio');
            audio.controls = true;
            audio.preload = 'none';
            audio.setAttribute('aria-label','回听 ' + item.speaker + ' · ' + item.model);
            bindPlayback(audio);
            audio.src = URL.createObjectURL(item.blob);
            row.append(name,meta,text,audio);
            rows.set(item,row);
            list.prepend(row);
        }
        $('#fv-history-note').textContent = recent.temporary
            ? '本机存储不可用，部分记录仅在当前页面保留。'
            : rows.size ? '最近 ' + rows.size + ' 条，回听不消耗额度。' : '生成的试听音频会保留在这里，最多 10 条。';
        $('[data-do="clearTrials"]').hidden = !rows.size && !recent.temporary;
    }
    async function generateTrial() {
        const text = trial.text.trim();
        if (!text) throw Error('请输入试听文本');
        const id = (trial.voice ? trial.voice.id : fish.defaultVoice).trim();
        if (trial.voice && !id) throw Error('请先在「角色音色」中为该说话人设置音色 ID');
        const model = $('#fv-trial-model').value;
        if (!model) throw Error('请选择试听模型');
        const key = draftKey();
        if (jobs.has(key)) return;
        const speaker = trial.voice ? trial.voice.name.trim() || '角色 ' + (voices.indexOf(trial.voice)+1)
            : fish.defaultVoiceTitle || '默认音色';
        clearTrial();
        const task = autoplay = {};
        lastError = '';
        jobs.add(key);
        refreshTrialStatus();
        player.stop();
        for (const audio of panel.querySelectorAll('audio')) audio.pause();
        let blob;
        try {
            blob = await player.trialClip({text,speaker},id,model);
            await recent.add({text,speaker,model,blob,time:Date.now()});
        } catch (err) {
            lastError = err.name === 'AbortError' ? '已取消生成' : '生成失败 · ' + err.message;
            return;
        } finally {
            jobs.delete(key);
            refreshTrialStatus();
            renderHistory();
        }
        // Only autoplay in the original, unchanged foreground view.
        const audio = $('#fv-trial-audio');
        if (task !== autoplay || !dialog.open || !audio || document.hidden) return;
        bindPlayback(audio);
        audio.src = trialUrl = URL.createObjectURL(blob);
        audio.hidden = false;
        const src = trialUrl;
        try { await audio.play(); }
        catch {
            if (src === trialUrl && !audio.error) status('音频已生成，请点击播放器试听。');
        }
    }

    let library, voiceTask;
    const listen = () => `<button type="button" data-do="listen" aria-pressed="false" class="fv-listen">${icon('play')}<span>试听</span></button>`;
    function stopVoiceTasks() {
        leaveTrial();
        voiceTask?.abort();
        voiceTask = null;
        player.stopPreview();
    }

    function voiceTarget(i) {
        return Number.isInteger(i)
            ? { obj:voices[i], key:'id', label:'title', name:voices[i].name || '角色 ' + (i+1) }
            : { obj:fish, key:'defaultVoice', label:'defaultVoiceTitle', name:'默认音色' };
    }

    function openLibrary(target) {
        stopVoiceTasks();
        library = { target, top:$('.fv-scroll').scrollTop, items:[] };
        panel.innerHTML = row(btn('back','返回','back') + '<h2>公开音色库</h2>') +
            note('为「' + esc(target.name) + '」选择 Fish Audio 音色') +
            section('搜索音色', row('<label>关键词<input type="search" id="fv-query" placeholder="音色名称、描述或标签" autocomplete="off"></label>' +
                btn('search','搜索','search',true)) +
                '<label>语言<select id="fv-language">' +
                [['','全部语言'],['zh','中文'],['en','英语'],['ja','日语'],['ko','韩语'],['fr','法语'],['de','德语'],['es','西班牙语']]
                    .map(([code,name]) => option(code,name,'')).join('') +
                '</select></label>' + note('留空搜索可浏览热门音色。优先播放公开样音，缺少样音时会先询问是否合成。')) +
            '<div id="fv-results" aria-live="polite"></div>';
        $('.fv-scroll').scrollTop = 0;
        $('#fv-query').focus();
    }

    async function search(page) {
        stopVoiceTasks();
        const ctl = voiceTask = new AbortController();
        const out = $('#fv-results');
        const query = page ? library.query : { title:$('#fv-query').value, language:$('#fv-language').value };
        const number = page || 1;
        library.query = query;
        library.page = number;
        library.items = [];
        out.textContent = '正在搜索…';
        try {
            const { items, hasMore } = await searchVoices(fish,{...query,page:number},ctl.signal);
            if (ctl.signal.aborted) return;
            library.items = items;
            const next = hasMore ? btn('next','下一页','arrow-down') : '';
            const prev = number > 1 ? btn('prev','上一页','arrow-up') : '';
            out.innerHTML = (items.length ? items.map((voice,index) => {
                const meta = [voice.author,voice.languages].filter(Boolean).join(' · ');
                const selected = library.target.obj[library.target.key] === voice.id;
                return `<div class="fv-result" data-result="${index}">
                    <div><strong title="${esc(voice.id)}">${esc(voice.title)}</strong>
                    ${note(esc(meta))}${voice.tags ? note(esc(voice.tags)) : ''}</div>
                    ${row(listen() + btn('use',selected ? '已选' : '使用','plus',!selected))}</div>`;
            }).join('') : note('没有找到匹配音色，请尝试其他关键词或语言。')) +
                row(prev + note('第 ' + number + ' 页') + next);
            if (page) out.scrollIntoView({block:'start'});
            else $('.fv-scroll').scrollTop = 0;
        } catch (err) {
            if (!ctl.signal.aborted) out.textContent = '搜索失败 · ' + err.message;
        }
    }

    async function audition(button, i) {
        if (button.getAttribute('aria-pressed') === 'true') return player.stopPreview();
        stopVoiceTasks();
        const ctl = voiceTask = new AbortController();
        let voice = library?.items[Number(button.closest('[data-result]')?.dataset.result)];
        let reason = '这个音色没有公开样音。';
        if (!voice) {
            const { obj, key } = voiceTarget(i);
            const id = obj[key].trim();
            if (!id) throw Error('请先搜索并选择音色，或输入音色 ID');
            button.dataset.state = 'loading';
            ctl.signal.addEventListener('abort', () => button.dataset.state = 'idle', {once:true});
            try {
                voice = await getVoice(fish,id,ctl.signal);
            } catch (err) {
                reason = '未能读取样音，' + err.message + '。';
            } finally {
                if (voiceTask === ctl) button.dataset.state = 'idle';
            }
            if (ctl.signal.aborted || id !== obj[key].trim()) return;
            voice = { id, sample:voice?.sample };
        }
        if (!voice.sample && !confirm(reason + '是否使用当前 Fish Audio 配置合成一句试听？可能消耗 API 额度。')) return;
        return player.play(button, {text:'你好，很高兴见到你。这是我的声音。'}, {
            sample:voice.sample, id:voice.id, warn:msg => status(msg,true),
        });
    }

    function layout() {
        stopVoiceTasks();
        library = null;
        const bindings = [];
        const bind = (obj, key, redraw = false) => `data-field="${bindings.push({obj, key, redraw}) - 1}"`;
        const input = (o, k, name, placeholder = '', type = 'text', extra = '') =>
            `<label>${name}<input type="${type}" ${bind(o,k)} autocomplete="off" spellcheck="false" placeholder="${esc(placeholder)}" ${extra}></label>`;
        const number = (o, k, name, min, max, step = 1) => input(o,k,name,'','number',`min="${min}" max="${max}" step="${step}"`);
        const select = (o,k,name,options,redraw = false) =>
            `<label>${name}<select ${bind(o,k,redraw)}>${options.map(x => Array.isArray(x) ? option(...x, o[k]) : option(x,x,o[k])).join('')}</select></label>`;
        const toggle = (o, k, name, hint = '') => `<label class="fv-toggle"><input type="checkbox" ${bind(o,k)}><span>${name}${hint && note(hint)}</span></label>`;
        const via = o => toggle(o,'proxy','使用酒馆 /proxy 转发','仅在直连受跨域限制且宿主已开启转发时使用。');
        const base = (o, hint) => input(o, 'base', 'Base URL', hint, 'url');
        const keyInput = (o,k,name) => `<div class="fv-secret">${input(o,k,name,'API Key','password')}${mini('reveal','显示或隐藏密钥','eye')}</div>`;
        const card = (content,i) => `<article data-i="${i}">${content}</article>`;
        const secretNote = note('密钥随酒馆扩展设置保存，请只填写可信地址。更换服务域名会清空对应密钥。');

        function analysis() {
            return section('连接设置', base(llm,'https://api.example.com/v1') + keyInput(llm,'key','API Key') +
                row(input(llm,'model','模型','选择或手动填写模型 ID','text','list="fv-models"') +
                `<datalist id="fv-models">${choices(models)}</datalist>` + btn('models', fetching ? '读取中…' : '获取模型','rotate',true)) +
                (models.length ? select(llm,'model','可用模型', [['','请选择'], ...models]) : '') +
                secretNote + note('模型列表与正文分析均通过酒馆对话补全后端发送。后端日志可能包含预设、正文和回复。')) +
                section('副 API 日志', note('仅在本页内存中保留最近一次分析和模型查询。展开后可查看发送的消息与模型原始回答。') +
                    row(btn('showLog','查看日志','eye') + btn('clearLog','清除','trash-can')) +
                    '<pre hidden id="fv-log"></pre>') +
                section('对话补全', grid(number(llm,'temperature','温度',0,2,0.05) + number(llm,'maxTokens','输出上限 · Tokens',1,131072)) +
                note('地址请包含所需的 /v1 等前缀。发送内容包括当前楼层正文、人物名称和已展开变量的预设条目。'));
        }

        function sound() {
            const rates = { mp3:[32000,44100], opus:[48000], wav:[8000,16000,24000,32000,44100] };
            const summary = fish.keys.map((key,i) => card(
                row(`<button class="fv-key ${i===fish.active?'fv-current':''}" data-do="active" title="设为当前密钥">${i===fish.active?'当前':'选用'} ${i+1}</button>` +
                keyInput(fish.keys,i,'') + mini('balance','查询这一条','rotate') + mini('remove','移除密钥','trash-can')) +
                `<div class="fv-balance">${esc(balances.get(key) || '')}</div>`,i)).join('');
            return section('Fish Audio', base(fish,'https://api.fish.audio') + via(fish) + number(fish,'concurrency','并发数',1,5,1) + note('最多同时生成的音频数量（1–5，默认 1）。数值越大生成越快，但可能更容易触发接口限流。') + secretNote) +
                section('API Key', summary + row(btn('key','添加 Key','plus') + btn('balances','查询全部余额','wallet',true)) +
                note('从当前 Key 开始，额度不足时依次尝试下一条，成功后记住该 Key。')) +
                section('合成参数',
                    grid(input(fish,'model','语音模型','s3-pro','text','list="fv-engines"') +
                    `<datalist id="fv-engines">${choices(engines)}</datalist>` +
                    input(fish,'language','语言代码','自动识别，如 zh') +
                    select(fish,'format','格式',['mp3','wav','opus'],true) +
                    select(fish,'sample_rate','采样率 · Hz',[[0,'自动'], ...rates[fish.format]]) +
                    (fish.format==='mp3' ? select(fish,'mp3_bitrate','MP3 码率 · kbps',[64,128,192]) : fish.format==='opus' ? select(fish,'opus_bitrate','Opus 码率 · bps',[-1000,24000,32000,48000,64000]) : '') +
                    select(fish,'latency','延迟模式',[['normal','质量优先'],['balanced','均衡'],['low','低延迟']]) +
                    number(fish,'speed','语速',0.5,2,0.05) + number(fish,'volume','音量 · dB',-20,20,0.5) +
                    number(fish,'temperature','温度',0,1,0.05) + number(fish,'top_p','Top P',0,1,0.05) +
                    number(fish,'chunk_length','分段长度',100,300) + number(fish,'repetition_penalty','重复惩罚',0.5,2.5,0.05)) +
                    toggle(fish,'normalize','规范数字、日期和单位读法') + note('Free 模型使用默认语速、音量，低延迟自动改为均衡。'));
        }

        function roles() {
            const picker = ({obj,key,label}) => input(obj,key,'Reference ID',key === 'id' ? '粘贴音色 ID' : '未填写时使用服务默认音色') +
                row(btn('library','搜索音色','search') + listen()) +
                (obj[label] ? '<span class="fv-selected">' + esc(obj[label]) + '</span>' : '');
            return section('默认音色', picker(voiceTarget()) +
                note('请使用有权使用的 Fish 音色 ID。找不到匹配的角色时使用默认音色。')) +
                section('角色列表', voices.map((v,i) => card(row(input(v,'name','角色名与别名','小雨|雨姐') + mini('remove','删除角色','trash-can')) +
                picker(voiceTarget(i)),i)).join('') +
                btn('voice','添加角色','plus',true) + note('同一人的多个称呼用 | 分隔。副 API 会看到角色名与别名，不会收到音色 ID。'));
        }

        function prompts() {
            const p = preset();
            const readings = pronunciationEntry(pronunciations);
            return section('当前预设', row(select(settings,'preset','使用预设',presets.map((x,i) => [i,x.name]),true) +
                mini('copy','另存副本','copy') + mini('removePreset','删除预设','trash-can',presets.length===1)) +
                input(p,'name','预设名称') +
                row(btn('preset','新建','plus') + btn('import','导入 JSON','file-import') + btn('export','导出 JSON','file-export')) +
                '<input type="file" hidden accept=".json,application/json" id="fv-import">') +
                section('酒馆变量', note('在条目内容中使用 {{user}}、{{char}}、{{persona}}、{{getvar::变量名}} 或 {{getglobalvar::变量名}}。分析时会将展开后的值发送给副 API。') +
                    row(btn('previewPreset','本地预览','eye') + note('仅显示启用条目，不调用 API。')) +
                    '<pre id="fv-preset-preview" hidden></pre>') +
                section('提示词条目', p.entries.map((entry,i) => card(
                    row(toggle(entry,'enabled','启用') + order(i,p.entries.length)) +
                    row(input(entry,'name','条目名称') + select(entry,'role','角色',[['system','系统'],['user','用户'],['assistant','助手']])) +
                    `<label>内容<textarea rows="5" ${bind(entry,'content')}></textarea></label>`,i)).join('') +
                    '<article class="fv-readings">' +
                    row('<strong>读音修正 · 系统</strong><button type="button" data-tab="6">编辑词表</button>') +
                    '<pre>' + esc(readings.content) + '</pre>' +
                    note(readings.hasRules ? '所有预设自动同步，仅修改 text。原文 quote 和说话人 speaker 保持不变。' :
                        '暂无有效规则。填写并启用后，分析时会自动发送给副 API。') + '</article>' +
                    btn('entry','添加条目','plus',true) + note('quote 用原文定位，speaker 选择音色，text 用于朗读，可按预设翻译和添加语气标签。'));
        }

        function regexes() {
            return section('排除规则', rules.map((r,i) => card(
                row(toggle(r,'enabled','启用') + order(i,rules.length)) +
                row(input(r,'name','名称') + input(r,'flags','标志','gi')) +
                `<label>正则表达式<textarea rows="2" spellcheck="false" ${bind(r,'pattern')}></textarea></label>`,i)).join('') +
                btn('rule','添加规则','plus',true) + note('使用 JavaScript 正则，不加首尾斜杠。g 匹配全部，i 忽略大小写，s 允许点号匹配换行。')) +
                section('本地测试', '<label>测试正文<textarea rows="3" id="fv-sample"></textarea></label>' +
                btn('preview','预览过滤结果','filter') + '<pre id="fv-output" hidden></pre>');
        }

        function readings() {
            return section('词语与读音', note('按列表顺序同步，跳过停用或未填完整的条目。修改后请重新分析需要更新的旧楼层。') +
                pronunciations.map((entry,i) => card(
                    row(toggle(entry,'enabled','启用') + order(i,pronunciations.length)) +
                    grid(input(entry,'word','原词','千早爱音') + input(entry,'reading','替换读音','ちはや あのん')),i)).join('') +
                btn('reading','添加条目','plus',true)) +
                section('预设条目预览', '<pre id="fv-reading-preview">' + esc(pronunciationEntry(pronunciations).content) + '</pre>');
        }

        function trialPanel() {
            const selected = voices.indexOf(trial.voice);
            if (selected < 0) trial.voice = null;
            const speakers = voices.map((v,i) => option(i,(v.name.trim() || '角色 ' + (i+1)) +
                (v.id.trim() ? '' : '（未设置音色）'), selected)).join('');
            const modelList = [...new Set([fish.model.trim(), ...engines, trial.model].filter(Boolean))];
            return section('试听设置',
                grid('<label>说话人<select id="fv-trial-voice">' +
                    option(-1,'默认音色',selected) + speakers + '</select></label>' +
                    '<label>语音模型<select id="fv-trial-model">' +
                    modelList.map(m => option(m,m,trial.model || fish.model.trim())).join('') + '</select></label>') +
                '<label>试听文本<textarea id="fv-trial-text" rows="5" placeholder="[happy]おはよう！今日もいい天気だね。"></textarea></label>' +
                note('支持情绪标签。试听直接合成输入的文本，不经过副 API 或读音修正，首次合成可能消耗额度。') +
                btn('generateTrial','生成并试听','play',true) +
                '<div id="fv-trial-status" role="status" class="fv-note"></div>' +
                '<audio id="fv-trial-audio" aria-label="试听音频" controls hidden></audio>') +
                section('最近试听', '<p class="fv-note" id="fv-history-note">正在读取本机试听记录…</p>' +
                    '<div id="fv-trial-history"></div>' + btn('clearTrials','清空试听记录','trash-can'));
        }

        function other() {
            return section('自动化', toggle(settings,'autoAnalyze','正文自动分析','新回复完成后自动发送给副 API。关闭后可用楼层右上角的麦克风手动分析。') +
                toggle(settings,'autoAudio','语音自动生成','用 FV 手动或自动分析成功后，立即逐句生成，不自动播放。转圈表示准备中，绿色表示已就绪。关闭后首次点击时生成。') +
                note('调用副 API 和 Fish Audio 可能产生费用。')) +
                section('播放样式', toggle(settings,'highlightQuotes','高亮原文播放','关闭时使用原播放按钮。开启后点击高亮台词播放，再次点击暂停或继续。')) +
                section('本地音频', note('重复播放优先复用本机缓存。缓存最多保留 160 条、共 100 MB。清除后再次生成可能产生费用。') + btn('clear','清除音频缓存','trash-can'));
        }

        panel.innerHTML = `<h2>${tabs[tab][0]}</h2>${note(tabs[tab][2])}` + [analysis,sound,roles,prompts,regexes,other,readings,trialPanel][tab]();
        const trialText = $('#fv-trial-text');
        if (trialText) {
            trialText.value = trial.text;
            const speaker = $('#fv-trial-voice'), model = $('#fv-trial-model');
            const edited = () => { clearTrial(); lastError = ''; refreshTrialStatus(); };
            speaker.onchange = () => { trial.voice = voices[Number(speaker.value)] || null; edited(); };
            model.onchange = () => { trial.model = model.value; edited(); };
            trialText.oninput = () => { trial.text = trialText.value; edited(); };
            refreshTrialStatus();
            recent.init().then(renderHistory);
        }
        dialog.querySelectorAll('nav [data-tab]').forEach(b => b.setAttribute('aria-current', String(+b.dataset.tab === tab)));
        for (const el of panel.querySelectorAll('[data-field]')) {
            const { obj, key, redraw } = bindings[el.dataset.field];
            if (el.type === 'checkbox') el.checked = obj[key];
            else el.value = obj[key];
            const deferred = ['number','url','checkbox'].includes(el.type);
            el.addEventListener(deferred ? 'change' : 'input', () => {
                let value = el.type === 'checkbox' ? el.checked : el.value;
                if (typeof obj[key] === 'number') {
                    if (value === '' || !el.validity.valid) {
                        el.value = obj[key];
                        status('请在允许范围内输入有效数值', true);
                        return;
                    }
                    value = Number(value);
                }
                if (key === 'base') {
                    value = value.trim();
                    if (value && !/^https?:\/\//i.test(value)) {
                        el.value = obj.base;
                        return status('请填写以 http:// 或 https:// 开头的地址', true);
                    }
                    const origin = s => { try { return new URL(s).origin; } catch { return ''; } };
                    if (obj.base && origin(obj.base) !== origin(value)) {
                        if (obj === llm) llm.key = '';
                        else { fish.keys.splice(0,fish.keys.length,''); fish.active = 0; balances.clear(); }
                        status('服务地址已更换，请重新填写对应密钥');
                    }
                    if (obj === llm) {
                        models = [];
                        $('#fv-models')?.replaceChildren();
                        panel.querySelector('select')?.closest('label')?.remove();
                    }
                }
                if (key === 'format') fish.sample_rate = 0;
                if (tab === 2 && (key === 'id' || key === 'defaultVoice')) {
                    stopVoiceTasks();
                    delete obj[key === 'id' ? 'title' : 'defaultVoiceTitle'];
                    el.closest('article,section').querySelector('.fv-selected')?.remove();
                }
                obj[key] = value;
                if (tab === 3) clearPresetPreview();
                if (tab === 6) $('#fv-reading-preview').textContent = pronunciationEntry(pronunciations).content;
                if (obj === llm && key === 'model') {
                    for (const peer of panel.querySelectorAll('[data-field]')) {
                        if (peer !== el && bindings[peer.dataset.field].key === key) peer.value = value;
                    }
                }
                if (obj === preset() && key === 'name') panel.querySelector('select').selectedOptions[0].textContent = value;
                save();
                if (redraw) layout();
                if (key === 'base') {
                    panel.querySelectorAll('.fv-secret input').forEach((field,i) => field.value = obj === llm ? obj.key : obj.keys[i] || '');
                    if (obj === fish) {
                        if (fish.keys.length !== panel.querySelectorAll('article').length) layout();
                        updateBalances();
                    }
                }
                if (obj === fish.keys) updateBalances();
            });
            if (obj === llm && key === 'key') {
                el.addEventListener('change', () => {
                    if (llm.base && llm.key.trim() && !llm.model) getModels().catch(error);
                });
            }
        }
    }

    function updateBalances() {
        for (const article of panel.querySelectorAll('article[data-i]')) {
            const value = article.querySelector('.fv-balance');
            if (value) value.textContent = balances.get(fish.keys[article.dataset.i]) || '';
        }
    }
    async function check(key) {
        balances.set(key, '查询中…');
        updateBalances();
        const base = fish.base;
        try {
            const summary = await wallet(fish, key);
            if (base === fish.base) balances.set(key, summary);
        } catch (err) {
            balances.set(key, err.message);
        }
        updateBalances();
    }
    async function getModels() {
        if (fetching) return;
        const { base, key } = llm;
        fetching = true;
        const b = $('[data-do="models"]');
        b.disabled = true;
        b.textContent = '读取中…';
        try {
            const list = await listModels(llm);
            if (base !== llm.base || key !== llm.key) return;
            models = list;
            if (!llm.model) llm.model = list[0];
            save();
            status('已获取 ' + list.length + ' 个模型');
        } finally {
            fetching = false;
            if (dialog.open && tab === 0) layout();
        }
    }
    function newPreset(obj) {
        const item = readPreset(obj);
        const base = item.name;
        let i = 2;
        while (presets.some(p => p.name === item.name)) item.name = base + ' ' + i++;
        settings.preset = presets.push(item) - 1;
    }
    function download() {
        const p = readPreset(preset());
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([JSON.stringify(p,null,2)], {type:'application/json'}));
        link.download = p.name.replace(/[^\w\u3400-\u9fff-]/g,'_') + '.json';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    }
    function clearPresetPreview() {
        const out = $('#fv-preset-preview');
        if (out) { out.textContent = ''; out.hidden = true; }
    }
    const error = err => status(err.message, true);
    async function perform(button) {
        const action = button.dataset.do;
        const i = Number(button.closest('article')?.dataset.i);
        const list = items();
        switch (action) {
            case 'close': return dialog.close();
            case 'reveal': {
                const el = button.parentElement.querySelector('input');
                el.type = el.type === 'text' ? 'password' : 'text';
                return;
            }
            case 'models': return getModels();
            case 'previewPreset': {
                const out = $('#fv-preset-preview');
                if (!out.hidden) return clearPresetPreview();
                const messages = presetMessages(preset(), globalThis.SillyTavern.getContext(), pronunciationEntry(pronunciations));
                out.textContent = messages.map(m => '【' + m.role + '】\n' + m.content).join('\n\n');
                out.hidden = false;
                return;
            }
            case 'showLog': {
                const out = $('#fv-log');
                out.textContent = readLogs().map(log => [
                    log.time + ' · POST ' + log.path,
                    [log.model,log.status,log.ms != null ? log.ms + ' ms' : ''].filter(Boolean).join(' · '),
                    log.input && '发送的消息\n' + log.input,
                    log.output != null && '模型原始回答\n' + log.output,
                ].filter(Boolean).join('\n\n')).join('\n\n────────\n\n') || '暂无记录';
                out.hidden = false;
                return;
            }
            case 'clearLog':
                clearLogs();
                $('#fv-log').textContent = '';
                $('#fv-log').hidden = true;
                return;
            case 'library': return openLibrary(voiceTarget(i));
            case 'search': return search();
            case 'prev': return search(library.page-1);
            case 'next': return search(library.page+1);
            case 'listen': return audition(button,i);
            case 'generateTrial': return generateTrial();
            case 'clearTrials':
                if (confirm('清空本机最近试听记录？正在生成的试听完成后仍会保存。')) {
                    clearTrial();
                    await recent.clear();
                    renderHistory();
                    if (recent.temporary) status('无法确认本机存储已清空。',true);
                }
                return;
            case 'use':
            case 'back': {
                const {target,top,items} = library;
                if (action === 'use') {
                    const choice = items[Number(button.closest('[data-result]').dataset.result)];
                    target.obj[target.key] = choice.id;
                    target.obj[target.label] = choice.title;
                    save();
                    status('已为「' + target.name + '」选择 ' + choice.title);
                }
                layout();
                $('.fv-scroll').scrollTop = top;
                return;
            }
            case 'balances':
            case 'balance': {
                const keys = [...new Set((action === 'balance' ? [fish.keys[i]] : fish.keys).filter(k => k.trim()))];
                if (!keys.length) throw Error('请先填写 Key');
                return Promise.all(keys.map(check));
            }
            case 'active': fish.active = i; break;
            case 'key': fish.keys.push(''); break;
            case 'voice': voices.push({name:'',id:''}); break;
            case 'preset': newPreset(defaultPreset()); break;
            case 'copy': newPreset(preset()); break;
            case 'removePreset':
                if (presets.length < 2 || !confirm('删除当前预设？')) return;
                presets.splice(settings.preset,1);
                settings.preset = 0;
                break;
            case 'export': return download();
            case 'import': return $('#fv-import').click();
            case 'entry': list.push({ name:'新条目', role:'system', enabled:true, content:'' }); break;
            case 'reading': list.push({word:'', reading:'', enabled:true}); break;
            case 'rule': list.push({ name:'新规则', flags:'g', enabled:true, pattern:'' }); break;
            case 'remove':
                if (tab===3 && list.length === 1) throw Error('预设至少需要一条指令');
                if (tab===1 && list[i] && !confirm('移除这条密钥？')) return;
                list.splice(i,1);
                if (tab===1) {
                    if (!list.length) list.push('');
                    if (fish.active > i || fish.active >= list.length) fish.active--;
                }
                break;
            case 'up': case 'down': {
                const dest = i + (action === 'up' ? -1 : 1);
                list.splice(dest,0,...list.splice(i,1));
                break;
            }
            case 'preview': {
                const out = $('#fv-output');
                const sample = $('#fv-sample').value;
                out.textContent = filterBody(sample, rules).text || '（空）';
                out.hidden = false;
                return;
            }
            case 'clear':
                if (confirm('清除本机所有对白配音缓存？')) {
                    await player.clear();
                    status('缓存已清除');
                }
                return;
            default: return;
        }
        save();
        layout();
        if (['voice','rule','entry','key','reading'].includes(action)) {
            const cards = panel.querySelectorAll('article[data-i]');
            cards[cards.length-1]?.querySelector('input:not([type=checkbox])')?.focus();
        }
    }
    dialog.addEventListener('click', event => {
        const b = event.target.closest('button');
        if (!b) return;
        if (b.dataset.tab !== undefined) {
            tab = Number(b.dataset.tab);
            $('.fv-status').hidden = true;
            layout();
            $('.fv-scroll').scrollTop = 0;
        } else perform(b).catch(error);
    });
    dialog.addEventListener('change', async event => {
        const file = event.target.files?.[0];
        if (!file || event.target.id !== 'fv-import') return;
        try {
            if (file.size > 1024 * 1024) throw Error('预设文件不能超过 1 MB');
            newPreset(JSON.parse(await file.text()));
            save();
            layout();
            status('已导入并切换预设');
        } catch (err) {
            event.target.value = '';
            error(err);
        }
    });
    dialog.addEventListener('keydown', event => {
        if (event.target.id === 'fv-query' && event.key === 'Enter' && !event.isComposing) {
            event.preventDefault();
            event.stopPropagation();
            search().catch(error);
        }
    });
    dialog.addEventListener('close', () => {
        stopVoiceTasks();
        library = null;
        panel.replaceChildren();
    });
    return {
        clearLog() {
            clearLogs();
            clearPresetPreview();
            const log = $('#fv-log');
            if (log) { log.textContent = ''; log.hidden = true; }
        },
        open() { layout(); dialog.showModal(); },
        saved() {
            $('.fv-saved').textContent = '已保存';
            clearTimeout(switchTimer);
            switchTimer = setTimeout(() => $('.fv-saved').textContent = '自动保存', 1600);
        },
        switched(i) {
            if (dialog.open && tab === 1) layout();
            status('已切换至 Key ' + (i+1));
        },
    };
}
