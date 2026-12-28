import { runGeneration } from './lifecycle.js';
import { parseLines, voiceFor } from './core.js';
import { limit, correctPronunciation } from './speech.js';

export function endpoint(base, path, fish = false) {
    let url;
    try { url = new URL(base.trim()); } catch { throw Error('请填写完整的 Base URL'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
        throw Error('Base URL 需为 HTTP(S) 地址，不能包含凭据、查询参数或片段');
    let root = url.href.replace(/\/+$/, '');
    root = fish ? root.replace(/\/v1(?:\/tts)?$/i, '') : root.replace(/\/(?:chat\/completions|models)$/i, '');
    return root + path;
}

function serviceError(status, detail, key) {
    const message = String(detail).replaceAll(key || '\0', '***').replace(/\s+/g, ' ').slice(0, 180);
    const quota = status === 402 || /insufficient[ _-]?(quota|credit|balance|funds)|not enough (credit|balance)|out of credit|(?:credit|balance|quota).{0,20}(?:insufficient|exhausted|depleted|not enough)|(?:余额|额度|积分)(?:已)?(?:不足|用尽|耗尽)/i.test(detail);
    return Object.assign(Error('HTTP ' + status + ' · ' + message), { quota, status });
}

function request(config, url, key, options = {}) {
    if (options.model || (options.backend && options.body?.messages)) {
        return runGeneration(signal => sendRequest(config,url,key,{...options,signal,timeout:0}),
            options.signal, options.timeout ?? 90000);
    }
    return sendRequest(config,url,key,options);
}

async function sendRequest(config, url, key, { body, model, signal, timeout = 90000, backend = false } = {}) {
    const headers = backend ? { ...globalThis.SillyTavern.getContext().getRequestHeaders() } : {};
    if (body) headers['Content-Type'] = 'application/json';
    if (key && !backend) headers.Authorization = 'Bearer ' + key;
    if (model) headers.model = model;
    if (!backend && config.proxy) {
        const local = globalThis.SillyTavern.getContext().getRequestHeaders();
        headers['X-CSRF-Token'] = local['X-CSRF-Token'];
        url = '/proxy/' + encodeURIComponent(url);
    }
    const ctl = new AbortController();
    const abort = () => ctl.abort();
    signal?.addEventListener('abort', abort);
    const timer = timeout ? setTimeout(abort, timeout) : null;
    try {
        if (signal?.aborted) ctl.abort();
        const response = await fetch(url, {
            method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body),
            credentials: backend || config.proxy ? 'same-origin' : 'omit', redirect: 'error', signal: ctl.signal,
        });
        const type = response.headers.get('content-type') || '';
        if (!response.ok || /html/i.test(type) || (model && /json|text\//i.test(type))) {
            const raw = await response.text();
            throw serviceError(response.status, /html/i.test(type) ? '返回网页，请检查接口路径或酒馆代理设置' : raw || response.statusText, key);
        }
        if (!model) {
            const result = await response.json();
            if (backend && result?.error) {
                const message = result.error.message || result.message || (typeof result.error === 'string' && result.error);
                throw Error(String(message || '酒馆后端请求失败，请检查后端日志').replaceAll(key || '\0','***').slice(0,240));
            }
            return result;
        }
        const blob = await response.blob();
        if (!blob.size) throw Object.assign(Error('Fish Audio 返回了空音频'),{transport:true});
        return blob;
    } catch (err) {
        if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
        if (ctl.signal.aborted) throw Error('请求超时，请稍后重试');
        const network = /network request failed|failed to fetch|connection reset|connection closed|request aborted|connection timed out|error sending request for url/i;
        if (err instanceof TypeError || err.name === 'NetworkError' ||
            ((!err.status || err.status === 500) && network.test(err.message))) {
            throw Object.assign(Error(backend ? '无法连接酒馆对话补全后端' : '连接失败，请检查地址、网络、跨域限制与代理设置'), {transport:true});
        }
        if (err instanceof SyntaxError) throw Error('接口未返回 JSON，请检查 Base URL');
        throw err;
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
    }
}

// Keep only the last operation of each kind in this tab. Never log the wire
// envelope: it contains the secondary endpoint credential.
const recent = new Map();
export function clearLogs() { recent.clear(); }
export function readLogs() { return [...recent.values()].reverse(); }

async function tavern(config, action, params, signal, decode) {
    const key = config.key.trim();
    const path = '/api/backends/chat-completions/' + action;
    const clean = s => String(s).replaceAll(key || '\0', '***');
    const log = { time:new Date().toLocaleTimeString(), path, model:clean(params.model || ''), status:'请求中' };
    recent.delete(action);
    recent.set(action,log);
    const start = Date.now();
    try {
        const base = endpoint(config.base,'');
        if (params.messages) log.input = clean(JSON.stringify(params.messages, null, 2));
        // The OpenAI-compatible reverse proxy is scoped to this request. It
        // avoids reading, replacing or falling back to the main connection key.
        const body = { chat_completion_source:'openai', reverse_proxy:base, proxy_password:key, ...params };
        const result = await request(config, path, key, {
            backend:true, body, signal, timeout:action === 'status' ? 20000 : 150000,
        });
        if (action === 'generate') {
            const raw = result?.choices?.[0]?.message?.content;
            if (typeof raw === 'string') log.output = clean(raw);
        }
        const values = decode(result);
        log.status = action === 'status' ? '取得 ' + values.length + ' 个模型' : '收到 ' + values.length + ' 条对白';
        return values;
    } catch (err) {
        log.status = clean(err.message);
        throw err;
    } finally {
        log.ms = Date.now()-start;
        console.info('[Fish Voice]', path, log.ms + ' ms', '请求结束');
    }
}

function modelIds(result) {
    const values = result?.data ?? result?.models ?? result;
    const models = Array.isArray(values) ? values.map(x => typeof x === 'string' ? x : x?.id).filter(Boolean) : [];
    if (!models.length) throw Error('未获取到模型，请手动填写模型 ID');
    return [...new Set(models)].sort();
}

export function listModels(config) {
    return tavern(config, 'status', {}, undefined, modelIds);
}

function voiceInfo(item) {
    const id = String(item?._id ?? item?.id ?? '').trim();
    if (!id || item.dmca_taken_down || (item.type && item.type !== 'tts')) return null;
    const samples = Array.isArray(item.samples) ? item.samples : [];
    const sample = samples.map(s => s?.audio).find(value => {
        try {
            const url = new URL(value);
            return url.protocol === 'https:' && !url.username && !url.password;
        } catch { return false; }
    });
    return {
        id, title: String(item.title || id), sample,
        author: String(item.author?.nickname || ''),
        languages: Array.isArray(item.languages) ? item.languages.join(' / ') : '',
        tags: Array.isArray(item.tags) ? item.tags.slice(0,4).join(' · ') : '',
    };
}

function voiceRequest(fish, path, signal) {
    const key = fish.keys[fish.active]?.trim() || fish.keys.find(k => k.trim())?.trim();
    if (!key) throw Error('请先在音频 API 中填写 Fish Audio Key');
    return request(fish, endpoint(fish.base, path, true), key, { signal, timeout: 20000 });
}

export async function searchVoices(fish, { title, language, page }, signal) {
    const params = new URLSearchParams({ page_number: String(page), page_size: '10', sort_by: 'score' });
    if (title.trim()) params.set('title', title.trim());
    if (language) params.set('language', language);
    const result = await voiceRequest(fish, '/model?' + params, signal);
    const data = result?.data ?? result;
    if (!Array.isArray(data?.items)) throw Error('未收到音色列表，请确认音频服务支持 GET /model');
    const items = data.items.filter(v => !v?.visibility || v.visibility === 'public')
        .map(voiceInfo).filter(Boolean);
    const hasMore = data.has_more ?? (page * 10 < (data.accessible_upper_bound ?? data.total));
    return { items, hasMore };
}

export async function getVoice(fish, id, signal) {
    if (!/^[a-z0-9_-]+$/i.test(id)) throw Error('请填写有效的音色 ID');
    const result = await voiceRequest(fish, '/model/' + encodeURIComponent(id), signal);
    return voiceInfo(result?.data ?? result);
}

export async function analyze(config, messages, signal) {
    if (!config.model.trim()) throw Error('请先在副 API 中选择模型');
    const body = { model: config.model.trim(), messages, stream: false, temperature: config.temperature, max_tokens: config.maxTokens };
    return tavern(config, 'generate', body, signal, result => {
        const message = result?.choices?.[0]?.message?.content;
        if (typeof message !== 'string') throw Error('未收到副 API 的对话补全内容');
        return parseLines(message);
    });
}

export async function wallet(fish, key) {
    const get = path => request(fish, endpoint(fish.base, path, true), key.trim(), { timeout: 15000 });
    const [credit, pkg] = await Promise.all([
        get('/wallet/self/api-credit?check_free_credit=true'),
        get('/wallet/self/package').catch(() => null),
    ]);
    const c = credit?.data ?? credit, p = pkg?.data ?? pkg;
    const amount = c?.available_credit ?? c?.credit ?? c?.balance;
    if (amount == null && !c?.balance_status && c?.package_credit == null) throw Error('无法识别余额数据');
    const state = { normal: '正常', low: '偏低', empty: '已用尽', exhausted: '已用尽', frozen: '已冻结', suspended: '暂停' };
    return [
        '可用 ' + (amount ?? '—'),
        c.package_credit != null && '套餐信用 ' + c.package_credit,
        p?.balance != null && '套餐剩余 ' + p.balance + (p.total != null ? '/' + p.total : ''),
        c.has_free_credit && '含体验额度',
        state[c.balance_status] || c.balance_status,
    ].filter(Boolean).join(' · ');
}

export function speechSpec(settings, line, referenceId, modelOverride) {
    const f = settings.fish;
    const model = (modelOverride ?? f.model).trim();
    if (!model) throw Error('请设置 Fish Audio 模型');
    const id = referenceId ?? voiceFor(settings, line.speaker);
    const body = {
        text: correctPronunciation(line.text, settings.pronunciations), format: f.format, latency: f.latency, normalize: f.normalize,
        chunk_length: f.chunk_length, temperature: f.temperature, top_p: f.top_p,
        repetition_penalty: f.repetition_penalty,
    };
    if (id) body.reference_id = id;
    if (f.language.trim()) body.language = f.language.trim();
    if (f.format === 'mp3') body.mp3_bitrate = f.mp3_bitrate;
    if (f.format === 'opus') body.opus_bitrate = f.opus_bitrate;
    if (f.sample_rate) body.sample_rate = f.sample_rate;
    if (model.endsWith('-free')) {
        if (body.latency === 'low') body.latency = 'balanced';
    } else body.prosody = { speed: f.speed, volume: f.volume };
    return { url: endpoint(f.base, '/v1/tts', true), model, body };
}

export async function synthesize(fish, spec, onSwitch, signal) {
    if (spec.body.text.length > limit) throw Error('单段语音超出 500 字符');
    const config = { ...fish, keys: [...fish.keys] };
    const tried = new Set();
    for (let n = 0; n < config.keys.length; n++) {
        const i = (config.active + n) % config.keys.length;
        const key = config.keys[i].trim();
        if (!key || tried.has(key)) continue;
        tried.add(key);
        try {
            const blob = await request(config, spec.url, key, { body: spec.body, model: spec.model, signal });
            if (i !== config.active && fish.base === config.base && fish.keys[i] === config.keys[i] && fish.active === config.active) {
                fish.active = i;
                onSwitch(i);
            }
            return blob;
        } catch (err) {
            if (!err.quota) throw err;
        }
    }
    throw Error(tried.size ? '所有可用的 Fish Key 均已报告额度不足' : '请先添加 Fish Audio API Key');
}
