import { createPlayer } from '../audio.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults, quoteBounds, withoutTalkEmo, filterBody, annotate, strip, marks, makeMark, parseLines, readPreset, messagesFor, defaultPreset, presetMessages, pronunciationEntry } from '../core.js';
import { endpoint, listModels, wallet, speechSpec, synthesize, searchVoices, getVoice, analyze, readLogs, clearLogs } from '../api.js';
import { splitSpeech } from '../speech.js';

test('500 includes tags, splits at complete sentences and preserves closing quotes', () => {
    const exactly = '[温柔]' + '好'.repeat(495) + '。';
    assert.equal(exactly.length,500);
    assert.deepEqual(splitSpeech(exactly),[exactly]);
    assert.deepEqual(splitSpeech(exactly+'嗯'),[exactly,'嗯']);
    const parts = ['[轻声]“' + '甲'.repeat(296)+'。” ', '乙'.repeat(299)+'？', '丙'.repeat(284)+'！'];
    assert.deepEqual(splitSpeech(parts.join('')), parts);
    const clause = '丁'.repeat(300)+'，';
    assert.deepEqual(splitSpeech(clause+'好'.repeat(250)), [clause,'好'.repeat(250)]);
});

test('hard breaks do not tear emotion tags, surrogate pairs or grapheme clusters', () => {
    const family = '👨‍👩‍👧‍👦';
    for (const text of ['语'.repeat(498)+'[微笑]你好', '早'.repeat(500)+'。','a'.repeat(499)+family+'好', '語'.repeat(1603), '[哭]'+family.repeat(110)]) {
        const parts = splitSpeech(text);
        assert.equal(parts.join(''),text);
        assert.ok(parts.every(p => p.length <= 500 && p.length > 0 && p.isWellFormed()));
        assert.ok(!parts.some(p => p.endsWith('[') || p.startsWith(']') || p.endsWith('👨') || p==='。'));
    }
    assert.throws(()=>splitSpeech('['+'笑'.repeat(500)+']好'));
});

test('public library uses configured endpoint and active key, filters private items and unsafe samples',async t=>{
    const fish = {...defaults().fish, base:'https://relay.test/fish/v1',keys:['a','b'],active:1};
    const item = {_id:'abc',type:'tts',title:'测试',author:{nickname:'人'},samples:[{audio:'javascript:1'},{audio:'https://cdn.test/sample.mp3'}]};
    const mock = t.mock.method(globalThis,'fetch',async url => Response.json(url.endsWith('/abc') ? item : {
        items:[item,{...item,visibility:'private'},{...item,dmca_taken_down:true}],has_more:true
    }));
    const page = await searchVoices(fish,{title:'轻声 & 温和',language:'zh',page:3});
    const [url,opts] = mock.mock.calls[0].arguments;
    const parsed = new URL(url);
    assert.equal(parsed.pathname,'/fish/model');
    assert.equal(parsed.searchParams.get('title'),'轻声 & 温和');
    assert.equal(parsed.searchParams.get('language'),'zh');
    assert.equal(parsed.searchParams.get('page_number'),'3');
    assert.equal(opts.headers.Authorization,'Bearer b');
    assert.equal(page.items.length,1);
    assert.equal(page.items[0].sample,'https://cdn.test/sample.mp3');
    assert.equal(page.hasMore,true);
    assert.deepEqual(await getVoice(fish,'abc'),page.items[0]);
});

const line = { quote:'“走吧。”', text:'[急切]走吧。', speaker:'小雨' };
test('reads shared voice markers without losing source text or stacking emotion tags', () => {
    const raw = '<i-tts>alice|warm and teasing|また明日ね～</i-tts>';
    const src = '「また明日ね～」';
    const escaped = raw.replaceAll('<','&lt;').replaceAll('>','&gt;');
    for (const marker of [raw,escaped]) {
        const [v] = marks(src+marker);
        assert.equal(v.speaker,'alice');
        assert.equal(v.text,'[warm and teasing]また明日ね～');
        assert.equal(strip(src+marker),src);
        assert.equal(strip(marker),'また明日ね～');
        const result = annotate(src,filterBody(src,[]),parseLines(marker));
        assert.equal(result.body,src+makeMark(v));
        assert.equal(strip(result.body),src);
    }
    assert.equal(marks('<i-tts>a|[calm]|[calm]hi|there</i-tts>')[0].text,'[calm]hi|there');
    assert.equal(marks('not|an|annotation').length,0);
    assert.equal(strip('<code>'+raw+'</code>'),'<code>'+raw+'</code>');
    assert.equal(strip('<ta_inner>明天见</ta_inner>'+raw),'<ta_inner>明天见</ta_inner>');
    assert.equal(strip('```\n'+raw+'\n```'),'```\n'+raw+'\n```');
    assert.equal(strip('<i-tts>missing</i-tts>'),'<i-tts>missing</i-tts>');
    assert.throws(()=>parseLines('{"lines":[{"text":"'+raw));
    assert.throws(()=>annotate('unrelated',filterBody('unrelated',[]),parseLines(raw)));
});
test('preserves original offsets across multiple regex exclusions and repeated speech', () => {
    const src = '<think>“走吧。”</think>👋“走吧。”\n她说“走吧。”';
    const settings = defaults();
    const filtered = filterBody(src,[...settings.rules,{pattern:'(?<x>她)说',flags:'g',enabled:true}]);
    assert.equal(filtered.text,'👋“走吧。”\n“走吧。”');
    const { body, accepted } = annotate(src,filtered,[line,line]);
    assert.equal(accepted.length,2);
    assert.equal(body,'<think>“走吧。”</think>👋“走吧。”'+makeMark(line)+'\n她说“走吧。”'+makeMark(line));
    assert.equal(strip(body),src);
    assert.equal(annotate(strip(body),filtered,[line,line]).body,body);
});
test('FV1 preserves readable tags and still reads legacy escapes', () => {
    const item = {speaker:"O'Neil", text:'[soft, teasing]はい！ 50% ⭐️ _x_ %000041'};
    const raw = makeMark(item);
    assert.equal(raw,"⟦FV1：O'Neil｜[soft, teasing]はい！ 50% ⭐️ _x_ %000041⟧");
    assert.deepEqual(marks(raw),[{start:0,end:raw.length,...item}]);
    assert.equal(marks('⟦FV1：愛音｜[soft%00002c%000020teasing]はい⟧')[0].text,'[soft, teasing]はい');
    assert.equal(strip('“ok”'+raw+'⟦别人的标记⟧'),'“ok”⟦别人的标记⟧');
});

test('reanalysis drops Talk-Emo from the source and returned speech', () => {
    const tag = '<Talk-Emo>千早爱音|ja|"[happy]はい"</Talk-Emo>';
    const src = '【千早爱音】好啦【/千早爱音】';
    const raw = src+'⟦FV1：千早爱音｜はい⟧\n'+tag;
    const clean = withoutTalkEmo(strip(raw));
    assert.equal(clean,src);
    assert.equal(withoutTalkEmo(src+tag.replaceAll('<','&lt;').replaceAll('>','&gt;')),src);
    assert.equal(withoutTalkEmo('`'+tag+'`'),'`'+tag+'`');
    const result = annotate(clean,filterBody(clean,[]),[{quote:src,speaker:'千早爱音',text:'[soft, teasing]はい\n'+tag}]);
    assert.equal(result.body,src+'⟦FV1：千早爱音｜[soft, teasing]はい⟧');
});
test('translated speech and inner thoughts keep the original anchors and Fish directions', () => {
    const src = '真好。她说：“早上好！”\n<ta_inner> 真好。 </ta_inner>她笑了。';
    const lines = [
        {quote:'“早上好！”',speaker:'明',text:'[warm and gentle]おはよう！'},
        {quote:'真好。',speaker:'明',text:'[inner voice][whispering][relaxed]<soft>よかったね。</soft>'},
    ];
    const result = annotate(src,filterBody(src,[]),lines);
    assert.equal(strip(result.body),src);
    assert.ok(result.body.includes('</ta_inner>'+makeMark(lines[1])+'她笑了。'));
    assert.deepEqual(marks(result.body).map(x=>x.text),lines.map(x=>x.text));
    const text = '[soft tone]<slow><emphasis>'+'あ'.repeat(1050)+'</emphasis></slow>';
    const parts = splitSpeech(text);
    assert.ok(parts.length >= 3);
    assert.ok(parts.every(p=>p.length<=500 && /<slow><emphasis>あ+<\/emphasis><\/slow>$/.test(p)));
    assert.equal(parts.join('').replaceAll('</emphasis></slow><slow><emphasis>',''),text);
});

test('unquoted source, mismatch, empty result and partial acceptance', () => {
    const src = '她说「走吧。」';
    const f = filterBody(src,[]);
    assert.throws(() => annotate(src,f,[line]));
    assert.equal(annotate(src,f,[]).body,src);
    const partial = annotate(src,f,[line,{...line,quote:'走吧。'}]);
    assert.equal(partial.body,src+makeMark(line));
    assert.equal(partial.skipped,1);
    assert.throws(() => annotate(src,f,[{...line,quote:'走吧。',text:'[soft tone]'}]));
    assert.throws(() => annotate(src,f,[{...line,quote:'没说过的话。',text:'こんにちは。'}]));
    assert.throws(() => filterBody(src,[{pattern:'(',flags:'gi',enabled:true}]));
});
test('parses fenced JSON, limits preset import to known fields, no keys in prompt', () => {
    assert.deepEqual(parseLines('```json\n{"lines":[]}\n```'),[]);
    assert.throws(() => parseLines('{}'));
    const s = defaults();
    s.llm.key = 'SECRET';
    s.fish.keys = ['SECRET'];
    s.voices.push({name:'小雨',id:'SECRET'});
    s.presets[0].entries[0].enabled = false;
    const prompt = messagesFor(s,{name1:'我',name2:'小雨'},'“你好”');
    assert.equal(prompt.length,3);
    assert.doesNotMatch(JSON.stringify(prompt),/SECRET/);
    assert.deepEqual(readPreset({...s.presets[0], key:'SECRET'}),s.presets[0]);
    assert.throws(() => readPreset({entries:[]}));
});
test('preset variables follow the current chat without changing templates, roles or dialogue', () => {
    const settings = defaults();
    const entries = settings.presets[0].entries = [
        {role:'system', enabled:true, content:'{{ user }} / {{CHAR}} / {{persona}} / {{persona}}'},
        {role:'assistant', enabled:true, content:'{{getvar:: Tone }} {{getglobalvar::数值}}'},
        {role:'user', enabled:true, content:'{{getvar::missing}}'},
        {role:'system', enabled:false, content:'{{scenario}}'},
        {role:'user', enabled:true, content:'{{setvar::Tone::x}} {{unknown}} {{user::x}}'},
    ];
    const original = structuredClone(entries);
    const calls = [];
    const context = {
        name1:'小白$&', name2:'小雨',
        variables:{
            local:{ get:key => key === 'Tone' ? '柔和 {{char}}' : undefined },
            global:{ get:key => key === '数值' ? 0 : 1 },
        },
        substituteParams(s) { calls.push(s); return '旁白'; },
    };
    const body = '“{{user}}” {{getvar::Tone}} {{scenario}}';
    const result = messagesFor(settings,context,body);
    assert.deepEqual(result.slice(0,-1), [
        {role:'system',content:'小白$& / 小雨 / 旁白 / 旁白'},
        {role:'assistant',content:'柔和 {{char}} 0'},
        {role:'user',content:entries[4].content},
    ]);
    assert.equal(JSON.parse(result.at(-1).content).正文,body);
    assert.deepEqual(calls,['{{persona}}']);
    context.name1 = '小星';
    context.name2 = '小雪';
    assert.equal(messagesFor(settings,context,body)[0].content,'小星 / 小雪 / 旁白 / 旁白');
    assert.deepEqual(entries,original);
});
test('preset expansion supports legacy hosts and isolates macro failures', () => {
    const settings = defaults();
    const entry = {name:'指令', role:'user', enabled:true, content:'{{user}} 对 {{char}} 说 {{getvar::Line}}'};
    settings.presets[0].entries = [entry];
    const ctx = {name1:'甲',name2:'乙'};
    assert.equal(messagesFor(settings,ctx,'正文')[0].content,'甲 对 乙 说 {{getvar::Line}}');
    ctx.substituteParamsExtended = s => s === '{{getvar::Line}}' ? '你好' : s;
    assert.equal(messagesFor(settings,ctx,'正文')[0].content,'甲 对 乙 说 你好');
    ctx.substituteParams = () => { throw Error('private data'); };
    assert.throws(()=>messagesFor(settings,ctx,'正文'),/无法读取预设条目「指令」/);
});
test('base paths and voice routing', () => {
    assert.equal(endpoint('https://example.com/relay/v1/tts','/wallet/self/package',true),'https://example.com/relay/wallet/self/package');
    assert.equal(endpoint('https://example.com/v1/chat/completions','/models'),'https://example.com/v1/models');
    assert.throws(() => endpoint('file:///foo','/models'));
    const s = defaults();
    s.fish.model = 's3-pro-free';
    s.fish.defaultVoice = 'other';
    s.voices.push({name:'雨姐|小雨',id:'rain'});
    assert.equal(speechSpec(s,line).body.reference_id,'rain');
    assert.equal(speechSpec(s,line).body.prosody,undefined);
    assert.equal(speechSpec(s,{...line,speaker:'小明'}).body.reference_id,'other');
});
test('quota failover skips empty/duplicate keys and persists success only',async t => {
    const s = defaults();
    s.fish.keys = ['A','','A','B'];
    const calls = [];
    t.mock.method(globalThis,'fetch',async (url,opts) => {
        calls.push(opts.headers.Authorization);
        return calls.length===1 ? new Response('insufficient_quota',{status:429}) : new Response(new Uint8Array([1]),{headers:{'Content-Type':'audio/mpeg'}});
    });
    let active;
    await synthesize(s.fish,speechSpec(s,line),i=>active=i);
    assert.deepEqual(calls,['Bearer A','Bearer B']);
    assert.equal(active,3);
    assert.equal(s.fish.active,3);
});
test('no rotation on rate limits or invalid authentication, stop after exhaustion', async t => {
    const s = defaults();
    s.fish.keys = ['key1','key2'];
    let status = 429;
    const mock = t.mock.method(globalThis,'fetch',async () => new Response('error',{status}));
    for (status of [429,401,402]) await assert.rejects(synthesize(s.fish,speechSpec(s,line),()=>{}));
    assert.equal(mock.mock.callCount(),4);
    assert.equal(s.fish.active,0);
});
test('wallet tolerates a missing package endpoint', async t => {
    t.mock.method(globalThis,'fetch',async url => {
        if (url.endsWith('/package')) return new Response('missing',{status:404});
        return Response.json({available_credit:'0.00', package_credit:0, balance_status:'empty'});
    });
    const s = defaults();
    assert.match(await wallet(s.fish,'key'),/0.00.*已用尽/);
});

test('model list and generation always use the host endpoints, including legacy proxy settings', async t => {
    globalThis.SillyTavern = { getContext: () => ({ getRequestHeaders: () => ({'X-CSRF-Token':'test-token'}) }) };
    t.after(()=>delete globalThis.SillyTavern);
    const config = { ...defaults().llm, base:'https://host.test/v1', key:'mykey', proxy:true };
    const mock = t.mock.method(globalThis,'fetch',async url => url.endsWith('/status')
        ? Response.json({data:[{id:'B'},{id:'A'}]})
        : Response.json({choices:[{message:{content:'{"lines":[]}'}}]}));
    assert.deepEqual(await listModels(config),['A','B']);
    const messages = [{role:'user',content:'mykey'}];
    assert.deepEqual(await analyze({...config,model:'demo',proxy:false},messages),[]);
    assert.deepEqual(mock.mock.calls.map(c=>c.arguments[0]),['/api/backends/chat-completions/status','/api/backends/chat-completions/generate']);
    for (const c of mock.mock.calls) {
        const opts = c.arguments[1], body = JSON.parse(opts.body);
        assert.equal(opts.headers['X-CSRF-Token'],'test-token');
        assert.equal(opts.headers.Authorization,undefined);
        assert.equal(opts.credentials,'same-origin');
        assert.equal(body.chat_completion_source,'openai');
        assert.equal(body.reverse_proxy,config.base);
        assert.equal(body.proxy_password,config.key);
    }
    assert.doesNotMatch(JSON.stringify(readLogs()),/mykey|test-token|proxy_password/);
    mock.mock.mockImplementation(async()=>Response.json({error:{message:'wrong mykey'}}));
    await assert.rejects(listModels(config),/wrong \*\*\*/);
    assert.equal(mock.mock.callCount(),3);
    clearLogs();
    assert.deepEqual(readLogs(),[]);
});

test('Fish proxy mode remains independent of the secondary API', async t => {
    globalThis.SillyTavern = { getContext: () => ({ getRequestHeaders: () => ({'X-CSRF-Token':'token'}) }) };
    t.after(()=>delete globalThis.SillyTavern);
    const mock = t.mock.method(globalThis,'fetch',async () => Response.json({items:[]}));
    const config = { ...defaults().fish, keys:['fishkey'] };
    for (const proxy of [true,false]) await searchVoices({...config,proxy},{page:1,title:''});
    const [[proxy,a],[direct,b]] = mock.mock.calls.map(c => c.arguments);
    assert.equal(proxy,'/proxy/' + encodeURIComponent(direct));
    assert.equal(a.headers['X-CSRF-Token'],'token');
    assert.equal(b.headers['X-CSRF-Token'],undefined);
    assert.equal(b.credentials,'omit');
});

test('every preset gets one live system entry with literal, ordered, complete readings', () => {
    const s = defaults();
    s.presets.push(defaultPreset(), readPreset(s.presets[0]),
        readPreset({name:'导入',entries:[{role:'user',content:'台词'}]}));
    const ctx = { name1:'我', name2:'愛音' };
    const body = '“愛音，A+B。”';
    const templates = structuredClone(s.presets);
    const heading = '输出时，原对白中的内容必须严格遵循以下规则进行替换：';
    assert.equal(pronunciationEntry().content,heading);
    s.pronunciations = [
        {word:' 愛音 ',reading:' あのん '}, {word:'skip',reading:'off',enabled:false},
        {word:'',reading:'x'}, {word:'、',reading:' '},
        {word:'A+B',reading:'$&'}, {word:'{{char}}',reading:'<b>原词</b>'},
    ];
    const expected = {role:'system',content:heading+'\n愛音→あのん\nA+B→$&\n{{char}}→<b>原词</b>'};
    for (const [i,preset] of s.presets.entries()) {
        s.preset=i;
        const messages = messagesFor(s,ctx,body);
        assert.deepEqual(messages.at(-2),expected);
        assert.equal(messages.filter(m=>m.content.startsWith(heading)).length,1);
        assert.deepEqual(messages.slice(0,-1),presetMessages(preset,ctx,pronunciationEntry(s.pronunciations)));
        const payload = JSON.parse(messages.at(-1).content);
        assert.equal(payload.正文,body);
        assert.match(payload.读音修正范围,/text.*quote.*speaker/);
    }
    assert.deepEqual(s.presets,templates);
    s.pronunciations[0].reading='アノン';
    s.pronunciations.reverse();
    assert.equal(messagesFor(s,ctx,body).at(-2).content,heading+'\n{{char}}→<b>原词</b>\nA+B→$&\n愛音→アノン');
    s.pronunciations.length = 0;
    assert.deepEqual(messagesFor(s,ctx,body).at(-2),{role:'user',content:'台词'});
});

test('corrected text keeps the original quote and voice, with no second substitution at synthesis', () => {
    const s = defaults(), source = '愛音说：“愛音来了！”';
    s.voices.push({name:'愛音',id:'anon'});
    s.pronunciations = [{word:'愛音',reading:'あのん'},{word:'あのん',reading:'nested'}];
    const text = '[happy]あのん来了！';
    const result = annotate(source,filterBody(source,[]),[{quote:'“愛音来了！”',speaker:'愛音',text}]);
    assert.deepEqual(result.quotes,['“愛音来了！”']);
    assert.equal(strip(result.body),source);
    const request = speechSpec(s,marks(result.body)[0]).body;
    assert.equal(request.text,text);
    assert.equal(request.reference_id,'anon');
});

test('audio cache follows actual speech, independent of dictionary edits', async t => {
    const s = defaults(), calls = [];
    s.fish.keys = ['test'];
    const line = Object.freeze({speaker:'愛音',text:'[happy]愛音です！'});
    t.mock.method(globalThis,'fetch',async (url,opts) => {
        calls.push(JSON.parse(opts.body).text);
        return new Response(new Uint8Array([1]),{headers:{'Content-Type':'audio/mpeg'}});
    });
    const player = createPlayer(s);
    await player.clip(line);
    s.pronunciations.push({word:'愛音',reading:'あのん'});
    assert.equal(player.status(line),'ready');
    await player.clip(line);
    s.pronunciations[0].reading = 'アノン';
    await player.clip(line);
    await player.clip({...line,text:'[happy]アノンです！'});
    assert.deepEqual(calls,[line.text,'[happy]アノンです！']);
});

test('audio cache survives reload via ArrayBuffer IDB storage, works without crypto.subtle, and hydrates ready status', async t => {
    const storeMap = new Map();
    const fakeIDB = {
        open() {
            const req = {};
            queueMicrotask(() => {
                req.result = {
                    objectStoreNames: { contains: () => true },
                    transaction() {
                        const tx = {};
                        const objStore = {
                            put(val, key) { storeMap.set(key, val); },
                            get(key) {
                                const r = { result: storeMap.get(key) };
                                queueMicrotask(() => tx.oncomplete?.());
                                return r;
                            },
                            getKey(key) {
                                const r = { result: storeMap.has(key) ? key : undefined };
                                queueMicrotask(() => tx.oncomplete?.());
                                return r;
                            },
                            clear() { storeMap.clear(); queueMicrotask(() => tx.oncomplete?.()); },
                            index() {
                                return {
                                    openCursor() {
                                        const c = {};
                                        queueMicrotask(() => { c.result = null; c.onsuccess?.(); tx.oncomplete?.(); });
                                        return c;
                                    }
                                };
                            }
                        };
                        tx.objectStore = () => objStore;
                        return tx;
                    }
                };
                req.onsuccess?.();
            });
            return req;
        }
    };
    const origIDB = globalThis.indexedDB;
    const origCrypto = globalThis.crypto;
    globalThis.indexedDB = fakeIDB;
    try {
        let fetchCount = 0;
        t.mock.method(globalThis, 'fetch', async () => {
            fetchCount++;
            return new Response(new Uint8Array([1, 2, 3, 4]), { headers: { 'content-type': 'audio/mpeg' } });
        });
        const s = defaults();
        s.fish.keys = ['test-key'];
        s.voices.push({ name: '小雨', id: 'rain-id' });
        const sample = { speaker: '小雨', text: '[温柔]早安。' };

        // First session: generate and store in IndexedDB
        const p1 = createPlayer(s, () => {}, () => {});
        const b1 = await p1.clip(sample);
        assert.equal(fetchCount, 1);
        assert.equal(b1.size, 4);
        const stored = [...storeMap.values()][0];
        assert.ok(stored.data instanceof ArrayBuffer, 'should store ArrayBuffer in IDB');

        // Simulate reload on non-HTTPS origin (crypto.subtle unavailable)
        Object.defineProperty(globalThis, 'crypto', { value: {}, configurable: true });
        let changed = 0;
        const p2 = createPlayer(s, () => {}, () => {}, () => changed++);
        assert.equal(p2.status(sample), 'idle');
        p2.warm(sample);
        await new Promise(r => setTimeout(r, 20));
        assert.equal(p2.status(sample), 'ready', 'warm() should hydrate ready status from IDB');
        assert.ok(changed >= 1);

        const b2 = await p2.clip(sample);
        assert.equal(fetchCount, 1, 'reload should reuse IDB cache without re-fetching');
        assert.deepEqual(new Uint8Array(await b2.arrayBuffer()), new Uint8Array([1, 2, 3, 4]));
    } finally {
        globalThis.indexedDB = origIDB;
        Object.defineProperty(globalThis, 'crypto', { value: origCrypto, configurable: true });
    }
});

test('audio clip concurrency defaults to 1, respects configured value, and clamps at 5', async t => {
    let inFlight = 0, maxInFlight = 0;
    t.mock.method(globalThis, 'fetch', async () => {
        inFlight++;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        await new Promise(r => setTimeout(r, 20));
        inFlight--;
        return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'audio/mpeg' } });
    });

    const s = defaults();
    assert.equal(s.fish.concurrency, 1);
    s.fish.keys = ['k'];
    s.voices.push({ name: '小雨', id: 'v' });

    const makeLines = (prefix, count) => Array.from({ length: count }, (_, i) => ({ speaker: '小雨', text: prefix + i }));

    // Default concurrency = 1
    const p1 = createPlayer(s, () => {}, () => {});
    await Promise.all(makeLines('a', 4).map(l => p1.clip(l)));
    assert.equal(maxInFlight, 1);

    // Concurrency = 3
    maxInFlight = 0;
    s.fish.concurrency = 3;
    const p3 = createPlayer(s, () => {}, () => {});
    await Promise.all(makeLines('b', 6).map(l => p3.clip(l)));
    assert.equal(maxInFlight, 3);

    // Concurrency > 5 clamped to 5
    maxInFlight = 0;
    s.fish.concurrency = 99;
    const p5 = createPlayer(s, () => {}, () => {});
    await Promise.all(makeLines('c', 8).map(l => p5.clip(l)));
    assert.equal(maxInFlight, 5);
});

test('highlight anchors use accepted quotes and stay next to their own marker', () => {
    assert.equal(defaults().highlightQuotes,false);
    const source = '她说：“早安” 他回答：“早安”';
    const line = {speaker:'小雨',quote:'早安',text:'[happy]おはよう'};
    const result = annotate(source,filterBody(source,[]),[line,{...line,quote:'漏句'},line]);
    assert.deepEqual(result.quotes,['早安','早安']);
    assert.equal(strip(result.body),source);
    for (const [prefix,quote,expected] of [
        [source,'早安','早安'],[source,'“早安”','“早安”'],
        ['前文【千早爱音】好啦！【/千早爱音】','好啦！','好啦！'],
        ['前文【千早爱音】好啦！【/千早爱音】',null,'好啦！'],
        ['她想<ta_inner> 晚安 </ta_inner>','晚安','晚安'],
        ['她说：「早安」',null,'「早安」'],
        ['前文👋你好！','👋你好！','👋你好！'],
    ]) {
        const [a,b] = quoteBounds(prefix,quote,line.text);
        assert.equal(prefix.slice(a,b),expected);
        assert.equal(a,prefix.lastIndexOf(expected));
    }
});

test('highlight pauses and resumes the same audio while standard buttons still stop', async t => {
    const previous = globalThis.Audio;
    t.after(()=>{ if (previous) globalThis.Audio = previous; else delete globalThis.Audio; });
    const instances = [];
    globalThis.Audio = class {
        constructor(){ instances.push(this); }
        play(){ this.paused = false; }
        pause(){ this.paused = true; }
    };
    const player = createPlayer(defaults(),()=>{},assert.fail);
    const control = {dataset:{},isConnected:true,setAttribute(){},classList:{contains:()=>true}};
    const click = () => player.play(control,{}, {sample:'local'});
    await click();
    instances[0].currentTime = 3;
    await click();
    assert.equal(control.dataset.state,'paused');
    assert.ok(instances[0].paused);
    await click();
    assert.equal(instances.length,1);
    assert.equal(instances[0].currentTime,3);
    assert.equal(control.dataset.state,'playing');
    instances[0].onended();
    assert.equal(control.dataset.state,'idle');
    control.classList.contains = () => false;
    await click();
    await click();
    assert.equal(control.dataset.state,'idle');
});

test('trial clips isolate the chosen model and voice, keep the typed text, and reuse matching audio only', async t => {
    const s = defaults();
    s.fish.keys = ['test'];
    s.fish.defaultVoice = 'default-id';
    s.fish.latency = 'low';
    s.voices.push({name:'愛音',id:'anon-id'});
    s.pronunciations.push({word:'愛音',reading:'あのん'});
    const line = {speaker:'愛音',text:'[happy]愛音です！'};
    const calls = [];
    t.mock.method(globalThis,'fetch', async (url,opts) => {
        calls.push({model:opts.headers.model,body:JSON.parse(opts.body)});
        return new Response(new Uint8Array([calls.length]),{headers:{'Content-Type':'audio/wav'}});
    });
    const player = createPlayer(s);
    const a = await player.trialClip(line,'anon-id','s2.1-pro-free');
    assert.equal(s.fish.model,'s3-pro');
    assert.equal(s.fish.latency,'low');
    assert.equal(calls[0].body.latency,'balanced');
    assert.equal(calls[0].body.prosody,undefined);
    assert.equal(calls[0].body.text,line.text);
    assert.equal(await player.trialClip(line,'anon-id','s2.1-pro-free'),a);
    await player.trialClip(line,'default-id','s2.1-pro-free');
    await player.clip(line);
    assert.deepEqual(calls.map(c=>[c.model,c.body.reference_id]),[
        ['s2.1-pro-free','anon-id'],['s2.1-pro-free','default-id'],['s3-pro','anon-id'],
    ]);
    assert.equal(calls[2].body.latency,'low');
    assert.equal(line.text,'[happy]愛音です！');
});

test('trial synthesis survives chat reset, including queued jobs', async t => {
    const settings = defaults();
    settings.fish.keys = ['mock'];
    const player = createPlayer(settings);
    let release, started;
    const held = new Promise(resolve=>{ release = resolve; });
    const ready = new Promise(resolve=>{ started = resolve; });
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
        requests.push(JSON.parse(opts.body).text);
        started();
        await held;
        assert.equal(opts.signal.aborted,false);
        return new Response(new Uint8Array([1,2]),{headers:{'Content-Type':'audio/wav'}});
    });
    const first = player.trialClip({text:'one'},'voice','s3-pro');
    const second = player.trialClip({text:'two'},'voice','s3-pro');
    await ready;
    player.reset();
    release();
    const blobs = await Promise.all([first,second]);
    assert.deepEqual(blobs.map(b=>b.size),[2,2]);
    assert.deepEqual(requests,['one','two']);
});

test('trial history keeps last ten completions without IndexedDB and clears independently', async t => {
    const {createTrialHistory} = await import('../trials.js');
    const prev = globalThis.indexedDB;
    globalThis.indexedDB = undefined;
    t.after(()=>{ globalThis.indexedDB = prev; });
    const history = createTrialHistory({},()=>{});
    await Promise.all(Array.from({length:12},(_,i)=>history.add({
        text:String(i),time:i,speaker:'小雨',model:'s3-pro',blob:new Blob([String(i)]),
    })));
    assert.equal(history.temporary,true);
    assert.deepEqual(history.entries.map(x=>x.time),[11,10,9,8,7,6,5,4,3,2]);
    assert.equal(await history.entries[9].blob.text(),'2');
    await history.clear();
    assert.equal(history.entries.length,0);
});

test('display quotes keep speaker delimiters outside the interactive text', async () => {
    const {dialoguePart,locateRendered} = await import('../highlight.js');
    const part = dialoguePart('【小雨】早上好！【/小雨】');
    assert.deepEqual(part,{role:'小雨',body:'早上好！'});
    assert.equal(dialoguePart('<ta_inner>小雨：好冷。</ta_inner>').body,'好冷。');
    assert.deepEqual(dialoguePart('<小雨>早上好！</小雨>'),part);
    for (const [text,anchor] of [
        ['早上好！ 她说：“早上好！”',false],
        ['早上好！【小雨】早上好！【/小雨】',true],
        ['早上好！【小雨】早上好！【/小雨】',false],
        ['“早上好！” “早上好！”',true],
    ]) {
        const [a,b]=locateRendered(text,part.body,anchor,part.role);
        assert.equal(a,text.lastIndexOf(part.body));
        assert.equal(text.slice(a,b),part.body);
    }
});

test('display matching handles inline formatting and avoids unrelated text', async () => {
    const {locateRendered} = await import('../highlight.js');
    const text='旁白。👋 早\n上好！';
    const bounds=locateRendered(text,'「👋**早上**好！」',true);
    assert.equal(text.slice(...bounds),'👋 早\n上好！');
    assert.equal(locateRendered('早上好！她离开了。','早上好！',true),null);
    assert.equal(locateRendered('早上\0好！','早上好！'),null);
    assert.equal(locateRendered('这里没有对应台词','晚安'),null);
});

function lifecycleDocument(t) {
    const previous = globalThis.document;
    const doc = Object.assign(new EventTarget(),{hidden:false,defaultView:new EventTarget()});
    globalThis.document = doc;
    t.after(()=>{ if (previous) globalThis.document = previous; else delete globalThis.document; });
    return hidden => { doc.hidden = hidden; doc.dispatchEvent(new Event('visibilitychange')); };
}

test('background time does not expire or replay a healthy generation request', async t => {
    const hide = lifecycleDocument(t);
    const {runGeneration} = await import('../lifecycle.js');
    let count = 0, release;
    const task = runGeneration(signal=>{
        count++;
        return new Promise((resolve,reject)=>{
            release = resolve;
            signal.addEventListener('abort',()=>reject(signal.reason));
        });
    },undefined,25);
    hide(true);
    await new Promise(r=>setTimeout(r,60));
    hide(false);
    release('ok');
    assert.equal(await task,'ok');
    assert.equal(count,1);
});

test('Fish recovers a dropped request after background and shares the retried clip',async t=>{
    const hide = lifecycleDocument(t);
    const settings=defaults();
    settings.fish.keys=['mock'];
    const p=createPlayer(settings);
    const line={speaker:'小雨',text:'おはよう'};
    let count=0;
    t.mock.method(globalThis,'fetch',async()=>{
        if (++count===1) {
            hide(true);
            setTimeout(()=>hide(false),15);
            throw new TypeError('Failed to fetch');
        }
        return new Response(new Uint8Array([1]),{headers:{'Content-Type':'audio/mpeg'}});
    });
    const [one,two]=await Promise.all([p.clip(line),p.clip(line)]);
    assert.equal(one,two);
    assert.equal(p.status(line),'ready');
    assert.equal(count,2);
});

test('recovery stops on deliberate cancellation and never retries refused requests',async t=>{
    const hide = lifecycleDocument(t);
    const {runGeneration}=await import('../lifecycle.js');
    const ctl=new AbortController();
    let attempts=0;
    const lost=runGeneration(async()=>{
        attempts++;
        hide(true);
        throw new DOMException('interrupted','AbortError');
    },ctl.signal,90000);
    await new Promise(r=>setTimeout(r,12));
    ctl.abort();
    await assert.rejects(lost,{name:'AbortError'});
    hide(false);
    assert.equal(attempts,1);
    for(const status of [401,402,403,422,429]){
        let requests=0;
        await assert.rejects(runGeneration(async()=>{
            requests++; hide(true); hide(false);
            throw Object.assign(Error('refused'),{status});
        },undefined,100),{status});
        assert.equal(requests,1);
    }
});

test('interrupted generation retries are bounded',async t=>{
    const hide=lifecycleDocument(t);
    const {runGeneration}=await import('../lifecycle.js');
    let attempts=0;
    await assert.rejects(runGeneration(async()=>{
        if (++attempts===1) { hide(true); hide(false); }
        throw Object.assign(Error('gateway'),{status:503});
    },undefined,5000),{interruption:true});
    assert.equal(attempts,3);
});

test('reload records only unfinished indices and verifies chat, swipe, text, and settings', async t=>{
    const {createCheckpoints,batchIdentity}=await import('../checkpoints.js');
    const previous=globalThis.sessionStorage;
    t.after(()=>{ if (previous) globalThis.sessionStorage=previous; else delete globalThis.sessionStorage; });
    const data=new Map();
    globalThis.sessionStorage={getItem:k=>data.get(k), setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
    const s=defaults(), m={mes:'sensitive dialogue',name:'雨',send_date:'one',swipe_id:2};
    s.fish.keys=['privateKey'];
    const token=await batchIdentity('room',1,m,s);
    const tracker=createCheckpoints().track(1,token,[0,1,2,3]);
    tracker.done(1); tracker.done(0);
    assert.doesNotMatch([...data.values()].join(''),/privateKey|sensitive|room/);
    const restored=createCheckpoints();
    const item=restored.initial[0];
    assert.deepEqual(item.remaining,[2,3]);
    assert.equal(item.token,await batchIdentity('room',1,m,s));
    assert.notEqual(token,await batchIdentity('room',1,{...m,mes:'changed'},s));
    assert.notEqual(token,await batchIdentity('room',1,{...m,swipe_id:3},s));
    assert.notEqual(token,await batchIdentity('other',1,m,s));
    s.pronunciations.push({word:'雨',reading:'あめ'});
    assert.equal(token,await batchIdentity('room',1,m,s));
    s.fish.model='other';
    assert.notEqual(token,await batchIdentity('room',1,m,s));
    assert.ok(restored.take(item));
    assert.equal(restored.take(item),false);
    assert.equal(data.size,0);
});

test('foreground waits for connectivity without spending retries while offline',async t=>{
    const hide=lifecycleDocument(t);
    const {runGeneration}=await import('../lifecycle.js');
    const win=document.defaultView;
    win.navigator={onLine:false};
    let attempts=0;
    const task=runGeneration(async()=>{
        if (++attempts===1) {
            hide(true);
            throw Object.assign(Error('offline'),{transport:true});
        }
        return 'ok';
    },undefined,1000);
    await new Promise(r=>setTimeout(r,10));
    hide(false);
    await new Promise(r=>setTimeout(r,15));
    hide(false);
    await new Promise(r=>setTimeout(r,15));
    assert.equal(attempts,1);
    win.navigator.onLine=true;
    win.dispatchEvent(new Event('online'));
    assert.equal(await task,'ok');
    assert.equal(attempts,2);
});
