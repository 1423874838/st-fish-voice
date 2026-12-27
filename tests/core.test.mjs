import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults, filterBody, annotate, strip, marks, makeMark, parseLines, readPreset, messagesFor } from '../core.js';
import { endpoint, listModels, wallet, speechSpec, synthesize } from '../api.js';

const line = { quote:'“走吧。”', text:'[急切]走吧。', speaker:'小雨' };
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
test('marker round trip escapes HTML, quotes, separators, markdown, macros and newlines', () => {
    const item = {speaker:'O\'Neil｜⟧', text:'[轻声]“<br> {{char}} %000041\n⭐️ _x_ ”'};
    const encoded = makeMark(item);
    assert.doesNotMatch(encoded, /[<{}_"\n]/);
    assert.deepEqual(marks(encoded),[{start:0,end:encoded.length,...item}]);
    assert.equal(strip('“ok”'+encoded+'⟦别人的标记⟧'),'“ok”⟦别人的标记⟧');
});
test('unquoted source, mismatch, empty result and partial acceptance', () => {
    const src = '她说「走吧。」';
    const f = filterBody(src,[]);
    assert.throws(() => annotate(src,f,[line]));
    assert.equal(annotate(src,f,[]).body,src);
    const partial = annotate(src,f,[line,{...line,quote:'走吧。'}]);
    assert.equal(partial.body,src+makeMark(line));
    assert.equal(partial.skipped,1);
    assert.throws(() => annotate(src,f,[{...line,quote:'走吧。',text:'不要走。'}]));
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
test('model list and wallet tolerate a missing package endpoint', async t => {
    t.mock.method(globalThis,'fetch',async url => {
        if (url.endsWith('/package')) return new Response('missing',{status:404});
        if (url.endsWith('/models')) return Response.json({data:[{id:'B'},{id:'A'}]});
        return Response.json({available_credit:'0.00', package_credit:0, balance_status:'empty'});
    });
    const s = defaults();
    assert.deepEqual(await listModels({...s.llm,base:'https://example.com/v1'}),['A','B']);
    assert.match(await wallet(s.fish,'key'),/0.00.*已用尽/);
});

test('proxy uses encoded path and local CSRF header, direct requests omit it', async t => {
    globalThis.SillyTavern = { getContext: () => ({ getRequestHeaders: () => ({'X-CSRF-Token':'test-token'}) }) };
    t.after(()=>delete globalThis.SillyTavern);
    const config = { ...defaults().llm, base:'https://host.test/v1', key:'mykey', proxy:true };
    const mock = t.mock.method(globalThis,'fetch',async () => Response.json({data:[{id:'demo'}]}));
    await listModels(config);
    await listModels({...config,proxy:false});
    const [[proxy,a],[direct,b]] = mock.mock.calls.map(c => c.arguments);
    assert.equal(proxy,'/proxy/' + encodeURIComponent(direct));
    assert.equal(a.headers['X-CSRF-Token'],'test-token');
    assert.equal(a.headers.Authorization,'Bearer mykey');
    assert.equal(b.headers['X-CSRF-Token'],undefined);
    assert.equal(b.credentials,'omit');
});
