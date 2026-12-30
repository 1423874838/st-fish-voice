const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const path = require('node:path');

const html = `<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><meta name="viewport" content="width=device-width">
<link rel="stylesheet" href="/style.css">
<style>.mes_button{width:32px;height:32px}.fa-microphone-lines::before{content:"🎙"}</style>
<div id="extensionsMenu"></div><div id="extensions_settings"></div>
<div id="chat"><div class="mes" mesid="0"><div class="extraMesButtons"></div><div class="mes_text">我</div></div>
<div class="mes" mesid="1"><div class="extraMesButtons"></div><div class="mes_text"></div></div></div>
<script>
const handlers = {};
window.saved = 0;
window.alerts = [];
const NativeAudio = window.Audio;
window.Audio = class extends NativeAudio { constructor(src){super(src); window.lastAudio=this;} };
window.toastr = new Proxy({}, {get(){return msg=>alerts.push(msg)}});
window.emit = (name,...args)=>handlers[name]?.(...args);
const source = '<think>“早安”</think>小雨说：“早安” 他回答：“早安”';
window.ctx = { chatId:'mychat',name1:'我',name2:'小雨',
    getRequestHeaders(){return {'X-CSRF-Token':'local-session','Content-Type':'application/json'};},
    chat:[{is_user:true,mes:'我'},{mes:source,swipe_id:0,swipes:[source,'other']}],
    eventSource:{on(name,fn){handlers[name]=fn}}, eventTypes:new Proxy({},{get:(obj,key)=>key}),
    extensionSettings:{},saveSettingsDebounced(){},saveChat(){ saved++ },
    updateMessageBlock(id,m) {
        const el = document.querySelector('[mesid="1"] .mes_text');
        el.textContent = m.mes;
        el.innerHTML = el.innerHTML.replace(/(“[^”]+”)/g,'<q>$1</q>');
    },
};
ctx.updateMessageBlock(1,ctx.chat[1]);
window.SillyTavern = {getContext:()=>ctx};
</script><script type="module" src="/index.js"></script></html>`;

function wav(value = 0) {
    const data = Buffer.alloc(16044);
    data.write('RIFF'); data.writeUInt32LE(data.length-8,4); data.write('WAVEfmt ',8);
    data.writeUInt32LE(16,16); data.writeUInt16LE(1,20); data.writeUInt16LE(1,22);
    data.writeUInt32LE(8000,24); data.writeUInt32LE(16000,28); data.writeUInt16LE(2,32);
    data.writeUInt16LE(16,34); data.write('data',36); data.writeUInt32LE(data.length-44,40);
    if (value) for (let i=44;i<data.length;i+=2) data.writeInt16LE(value,i);
    return data;
}

(async () => {
    const browser = await chromium.launch({headless:true,channel:'chrome'});
    try {
        const page = await browser.newPage({viewport:{width:1100,height:840}});
        page.setDefaultTimeout(5000);
        const errors=[], calls=[], prompts=[];
        page.on('pageerror', e=>{ console.error(e); errors.push(e.message); });
        const server = 'https://tavern.test';
        let delay = false, failOnce = true, localize = false, holdAudio;
        const previews = [], queries = [];
        await page.route('**/*',async route=>{
            const req = route.request(), url = new URL(req.url());
            const pathname = url.pathname;
            const json = obj => route.fulfill({json:obj});
            if (url.origin===server && pathname==='/') return route.fulfill({contentType:'text/html',body:html});
            if (url.origin===server && /^\/[a-z]+\.(js|css)$/.test(pathname))
                return route.fulfill({path:path.join(__dirname,'..',pathname.slice(1))});
            const key = req.headers().authorization;
            if (pathname==='/model' || pathname==='/model/rain-voice') {
                const item = {_id:'rain-voice',title:'雨声',author:{nickname:'小晴'},languages:['zh'],tags:['温柔','平静'],
                    samples:[{audio:'https://cdn.test/preview.wav'}]};
                if (pathname!=='/model') return json(item);
                queries.push(url.searchParams.get('title'));
                const second = url.searchParams.get('page_number') === '2';
                return json({items:second ? [{...item,_id:'b',title:'暖阳',samples:[]}] : [item],has_more:!second});
            }
            if (pathname==='/preview.wav') {
                previews.push(key);
                return route.fulfill({contentType:'audio/wav',body:wav()});
            }
            if (pathname.startsWith('/api/backends/chat-completions/')) {
                assert.equal(url.origin,server);
                assert.equal(req.method(),'POST');
                assert.equal(key,undefined);
                assert.equal(req.headers()['x-csrf-token'],'local-session');
                assert.equal(req.postDataJSON().reverse_proxy,'https://model.test/v1');
                assert.equal(req.postDataJSON().chat_completion_source,'openai');
            }
            if (pathname==='/api/backends/chat-completions/status') return json({data:[{id:'first'},{id:'second'}]});
            if (pathname==='/api/backends/chat-completions/generate') {
                prompts.push(req.postDataJSON());
                if (delay) await new Promise(resolve=>setTimeout(resolve,450));
                const lines = localize ? [
                    {quote:'“早安”',speaker:'小雨',text:'[happy]おはよう。'},
                    {quote:'天气真好。',speaker:'小雨',text:'[inner voice][soft tone]<soft>いい天気だね。</soft>'}
                ] : [{quote:'“早安”',speaker:'小雨',text:'[温柔]早安'},{quote:'“早安”',speaker:'小明',text:'[开心]早安'}];
                return json({choices:[{message:{content:JSON.stringify({lines})}}]});
            }
            if (pathname==='/wallet/self/package') return json({balance:5,total:10});
            if (pathname==='/wallet/self/api-credit') return json({available_credit:key==='Bearer one'?0:13});
            if (pathname==='/v1/tts') {
                calls.push({key,body:req.postDataJSON(),model:req.headers().model});
                if (holdAudio) await holdAudio;
                if (key==='Bearer one') return route.fulfill({status:402,body:'insufficient credit'});
                const text = req.postDataJSON().text;
                if (req.headers().model==='line-error-test' && text==='[温柔]早安')
                    return route.fulfill({status:422,body:'invalid reference_id'});
                if (text.startsWith('乙') && failOnce) {
                    failOnce = false;
                    return route.fulfill({status:503,body:'test failure'});
                }
                return route.fulfill({contentType:'audio/wav',body:wav(text.includes('甲')?1000:text.includes('乙')?2000:3000)});
            }
            return route.abort();
        });
        const loc = sel => page.locator(sel);
        const click = action => loc('[data-do="'+action+'"]').first().click();
        const tab = i => loc('nav [data-tab="'+i+'"]').click();
        const keys = loc('.fv-secret input');
        const chat = () => page.evaluate(()=>ctx.chat[1].mes);
        const screenshot = async name => {
            if (process.env.FV_SCREENSHOTS) await page.screenshot({path:process.env.FV_SCREENSHOTS+'/'+name+'.png'});
        };
        await page.goto(server);
        assert.equal(await loc('.fv-analyze').count(),1);
        await loc('#fv-wand').click();
        await loc('input[type=url]').fill('https://model.test/v1');
        await keys.fill('modelkey');
        await keys.press('Tab');
        await loc('.fv-content select').waitFor();
        await click('models');
        await loc('.fv-content select').selectOption('second');
        await screenshot('desktop');
        await tab(6);
        await click('reading');
        await loc('article input[placeholder="千早爱音"]').fill('愛音');
        await loc('article input[placeholder="ちはや あのん"]').fill('あのん');
        const header = '输出时，原对白中的内容必须严格遵循以下规则进行替换：';
        const readingCard = loc('.fv-readings pre');
        const readingPrompt = header + '\n愛音→あのん';
        assert.equal(await loc('#fv-reading-preview').textContent(),readingPrompt);
        await tab(3);
        assert.equal(await readingCard.textContent(),readingPrompt);
        assert.equal(await loc('.fv-readings [data-do], .fv-readings input').count(),0);
        await loc('.fv-readings button').click();
        await loc('article input[type=checkbox]').uncheck();
        assert.equal(await loc('#fv-reading-preview').textContent(),header);
        await click('remove');
        assert.equal(await page.evaluate(()=>ctx.extensionSettings.stFishVoice.pronunciations.length),0);
        await click('reading');
        await loc('article input[placeholder="千早爱音"]').fill('愛音');
        await loc('article input[placeholder="ちはや あのん"]').fill('あのん');
        await tab(1);
        await keys.first().fill('old');
        await loc('input[type=url]').fill('https://fish.test/relay');
        await loc('input[type=url]').press('Tab');
        assert.equal(await keys.first().inputValue(),'');
        await keys.first().fill('new');
        assert.equal(await page.evaluate(()=>ctx.extensionSettings.stFishVoice.fish.keys[0]),'new');
        await loc('input[type=url]').fill('https://api.fish.audio');
        await loc('input[type=url]').press('Tab');
        await keys.first().fill('one');
        await click('key');
        await keys.last().fill('two');
        await click('balances');
        await page.waitForFunction(()=>document.querySelector('.fv-content').textContent.includes('可用 13'));
        await tab(2);
        await click('voice');
        await loc('article input').first().fill('小雨|雨');
        await loc('article [data-do=library]').click();
        await loc('#fv-query').fill('雨声');
        await loc('#fv-language').selectOption('zh');
        await loc('#fv-query').press('Enter');
        await loc('.fv-result').waitFor();
        assert.deepEqual(queries,['雨声']);
        await screenshot('search');
        await click('listen');
        await loc('.fv-listen[data-state=playing]').waitFor();
        assert.equal(previews.length,1);
        assert.equal(previews[0],undefined);
        await click('listen');
        await click('next');
        await loc('.fv-result strong').getByText('暖阳').waitFor();
        page.once('dialog',d=>d.dismiss());
        await click('listen');
        await click('prev');
        await loc('.fv-result strong').getByText('雨声').waitFor();
        await click('use');
        assert.equal(await loc('article input').last().inputValue(),'rain-voice');
        assert.equal(await loc('.fv-selected').textContent(),'雨声');
        await loc('article [data-do=listen]').click();
        await loc('.fv-listen[data-state=playing]').waitFor();
        await loc('article [data-do=listen]').click();
        assert.equal(calls.length,0);
        await tab(3);
        await click('copy');
        await click('entry');
        assert.equal(await loc('article[data-i]').count(),4);
        assert.equal(await readingCard.textContent(),readingPrompt);
        await loc('article [data-do=up]').last().click();
        await loc('section select').first().selectOption('0');
        assert.equal(await loc('article[data-i]').count(),3);
        const template = '{{user}} 向 {{char}} 说话，语气为 {{getvar::语气}}。{{persona}}';
        await loc('article textarea').first().fill(template);
        await page.evaluate(()=>{
            ctx.variables = {local:{get:key=>key==='语气'?'温柔':''}};
            ctx.substituteParams = macro=>macro==='{{persona}}'?'<b>旅行者</b>':macro;
        });
        await click('previewPreset');
        assert.ok((await loc('#fv-preset-preview').textContent()).includes('我 向 小雨 说话，语气为 温柔。<b>旅行者</b>'));
        assert.equal(await loc('#fv-preset-preview b').count(),0);
        assert.ok((await loc('#fv-preset-preview').textContent()).endsWith(readingPrompt));
        assert.equal(prompts.length,0);
        assert.equal(await loc('article textarea').first().inputValue(),template);
        await click('previewPreset');
        assert.ok(await loc('#fv-preset-preview').isHidden());
        const download = page.waitForEvent('download');
        await click('export');
        const file = await download;
        await loc('#fv-import').setInputFiles(await file.path());
        await page.waitForFunction(()=>ctx.extensionSettings.stFishVoice.presets.length===3);
        assert.equal(await loc('article textarea').first().inputValue(),template);
        assert.equal(await readingCard.textContent(),readingPrompt);
        await click('preset');
        assert.equal(await readingCard.textContent(),readingPrompt);
        await loc('section select').first().selectOption('2');
        await page.evaluate(()=>{ ctx.name1 = '新用户'; });
        await tab(4);
        await loc('#fv-sample').fill('<think>去掉</think>留下');
        await click('preview');
        assert.equal(await loc('#fv-output').textContent(),'留下');
        await page.setViewportSize({width:360,height:760});
        for(const i of [0,1,2,3,4,5,6,7]){
            await tab(i);
            const excess = await loc('.fv-scroll').evaluate(e=>e.scrollWidth-e.clientWidth);
            assert.ok(excess<=1,'tab '+i+' overflow '+excess);
            if(i===1) await screenshot('mobile');
            if(i===2) {
                await click('library');
                await click('search');
                await loc('.fv-result').waitFor();
                await screenshot('mobile-search');
                await click('use');
                assert.equal(await page.evaluate(()=>ctx.extensionSettings.stFishVoice.fish.defaultVoice),'rain-voice');
                await loc('section input').first().fill('');
            }
        }
        await click('close');
        await loc('.fv-analyze').click();
        const play = loc('.fv-play');
        await play.first().waitFor();
        assert.equal(await play.count(),2);
        assert.equal(await loc('.mes_text q + .fv-play').count(),2);
        assert.equal(prompts[0].model,'second');
        assert.deepEqual(prompts[0].messages.at(-2),{role:'system',content:readingPrompt});
        assert.equal(prompts[0].messages[0].content,'新用户 向 小雨 说话，语气为 温柔。<b>旅行者</b>');
        assert.equal(prompts[0].proxy_password,'modelkey');
        assert.ok(!prompts[0].messages.at(-1).content.includes('think'));
        assert.equal(calls.length,0);
        await play.first().click();
        await loc('.fv-play[data-state=playing]').waitFor();
        await play.first().click();
        assert.deepEqual(calls.map(c=>c.key),['Bearer one','Bearer two']);
        assert.equal(calls[1].body.reference_id,'rain-voice');
        assert.equal(calls[1].body.text,'[温柔]早安');
        assert.equal(calls[1].model,'s3-pro');
        await play.first().click();
        await loc('.fv-play[data-state=playing]').waitFor();
        assert.equal(calls.length,2);
        await play.first().click();
        await page.evaluate(()=>{
            const m = ctx.chat[1];
            if(m.swipes[0]!==m.mes || m.swipes[1]!=='other') throw Error('swipe mismatch');
            const copy = [m];
            window.stFishVoiceStripMarkers(copy);
            if (copy[0].mes!==source || m.mes===source) throw Error('prompt stripping');
        });
        await loc('.fv-analyze').click();
        await page.waitForFunction(()=>alerts.length>=3);
        assert.ok(!JSON.stringify(prompts[1]).includes('FV1'));
        assert.equal((await chat()).split('FV1').length,3);
        await loc('#fv-wand').click();
        await tab(5);
        const highlight = loc('.fv-toggle').filter({hasText:'高亮原文播放'}).locator('input');
        assert.equal(await highlight.isChecked(),false);
        const original = await chat();
        await highlight.check();
        await click('close');
        const quotes = loc('#chat .fv-quote');
        await quotes.first().waitFor();
        assert.equal(await play.count(),0);
        assert.deepEqual(await quotes.allTextContents(),['“早安”','“早安”']);
        assert.equal(await quotes.last().getAttribute('data-fv-speaker'),'小明');
        await quotes.first().click();
        await loc('.fv-quote[data-state=playing]').waitFor();
        await page.evaluate(()=>window.firstClip=lastAudio);
        await quotes.first().click();
        assert.equal(await quotes.first().getAttribute('data-state'),'paused');
        await quotes.first().press('Enter');
        await loc('.fv-quote[data-state=playing]').waitFor();
        assert.ok(await page.evaluate(()=>firstClip===lastAudio));
        // A card may convert text to decorated bubbles before or after our observer.
        await page.evaluate(()=>{
            const m = ctx.chat[1];
            window.beforeBubble = {mes:m.mes,extra:m.extra};
            const q = ['【小雨】早安【/小雨】','【小明】早安【/小明】'];
            m.mes = q[0]+'⟦FV1：小雨｜[温柔]早安⟧'+q[1]+'⟦FV1：小明｜[开心]早安⟧';
            m.extra = {fvQuotes:{0:q}};
            ctx.updateMessageBlock(1,m);
        });
        await page.waitForFunction(()=>document.querySelector('.fv-quote')?.textContent==='早安');
        await page.evaluate(()=>{
            const box = document.querySelector('[mesid="1"] .mes_text');
            box.innerHTML = '旁白早安<span class="bnh" title="小雨"><button data-bnh-owned="heading">主题</button>早<strong>安</strong></span>' +
                '<span class="custom-bnh" data-bnh-name="小明">早安</span>';
            window.kept = box.querySelector('strong');
        });
        await loc('.bnh strong .fv-quote').waitFor();
        assert.equal(await loc('[data-bnh-owned] .fv-quote').count(),0);
        assert.equal(await loc('.custom-bnh .fv-quote').getAttribute('data-fv-speaker'),'小明');
        assert.ok(await page.evaluate(()=>kept.isConnected));
        await loc('.bnh strong .fv-quote').click();
        await loc('.bnh strong .fv-quote[data-state=playing]').waitFor();
        await loc('.bnh > .fv-quote').click();
        await loc('.bnh strong .fv-quote[data-state=paused]').waitFor();
        await page.evaluate(()=>{
            Object.assign(ctx.chat[1],window.beforeBubble);
            ctx.updateMessageBlock(1,ctx.chat[1]);
        });
        await loc('#fv-wand').click();
        await tab(5);
        await highlight.uncheck();
        await play.first().waitFor({state:'attached'});
        assert.equal(await quotes.count(),0);
        assert.equal(await chat(),original);
        for(const box of await loc('.fv-toggle input').all()) {
            if (await box.evaluate(el=>el.closest('label').textContent.includes('高亮原文播放'))) continue;
            await box.check();
        }
        await click('close');
        await page.evaluate(()=>{
            ctx.chat[1].mes = source;
            ctx.updateMessageBlock(1,ctx.chat[1]);
            emit('MESSAGE_RECEIVED',1,'normal');
            emit('MESSAGE_RECEIVED',1,'normal');
        });
        await page.waitForFunction(()=>saved===2);
        await page.waitForTimeout(300);
        assert.equal(prompts.length,3);
        assert.equal(prompts[2].messages[0].content,prompts[0].messages[0].content);
        assert.equal(calls.length,3);
        assert.equal(calls[2].key,'Bearer two');
        assert.equal(calls[2].body.text,'[开心]早安');
        delay = true;
        await loc('.fv-analyze').click();
        await loc('.fv-analyze.fa-spin').waitFor();
        await page.evaluate(()=>{ctx.chat[1].mes='edited';});
        await page.waitForTimeout(600);
        assert.equal(await chat(),'edited');
        await page.addInitScript(()=>{window.__TAURITAVERN__ = {};});
        await page.reload();
        await loc('#fv-wand').click();
        assert.equal(await loc('.fv-toggle input').count(),0);
        await tab(1);
        assert.equal(await loc('.fv-toggle input').first().isChecked(),true);
        await click('close');
        await page.evaluate(()=>{
            ctx.extensionSettings.stFishVoice.voices = [{name:'小雨',id:'rain-voice'}];
            ctx.chat[1].mes = '“早安”⟦FV1：小雨｜[温柔]早安⟧';
            ctx.updateMessageBlock(1,ctx.chat[1]);
        });
        await play.first().click();
        await loc('.fv-play[data-state=playing]').waitFor();
        assert.equal(calls.length,3, 'IndexedDB cache should survive reload without a key');
        await play.first().click();
        const long = ['[轻声]'+'甲'.repeat(300)+'。','乙'.repeat(300)+'！','丙'.repeat(300)+'？'];
        await page.evaluate(text=>{
            Object.assign(ctx.extensionSettings.stFishVoice.fish,{keys:['two'],proxy:false,sample_rate:32000});
            ctx.chat[1].mes='“长对白”⟦FV1：小雨｜'+text+'⟧';
            ctx.updateMessageBlock(1,ctx.chat[1]);
        },long.join(''));
        assert.equal(await play.count(),1);
        await play.click();
        await page.waitForFunction(()=>alerts.some(x=>x.includes('503')));
        await play.click();
        await loc('.fv-play[data-state=playing]').waitFor();
        assert.deepEqual(calls.slice(3).map(c=>c.body.text),[long[0],long[1],long[1],long[2]]);
        assert.ok(calls.slice(3).every(c=>c.body.text.length<=500 && c.body.reference_id==='rain-voice'));
        const stats = await page.evaluate(async()=>{
            const data = new DataView(await (await fetch(lastAudio.src)).arrayBuffer());
            return { duration:lastAudio.duration, rate:data.getUint32(24,true),
                samples:[0,1,2].map(i=>data.getInt16(44+2*(i*32000+16000),true)) };
        });
        assert.equal(stats.duration,3);
        assert.equal(stats.rate,32000);
        stats.samples.forEach((x,i)=>assert.ok(Math.abs(x-(i+1)*1000)<5));
        await play.click();
        await play.click();
        await loc('.fv-play[data-state=playing]').waitFor();
        assert.equal(calls.length,7);
        await play.click();
        await loc('#fv-wand').click();
        await tab(2);
        await click('library');
        await click('search');
        await click('next');
        await loc('.fv-result strong').getByText('暖阳').waitFor();
        page.once('dialog',d=>d.accept());
        await click('listen');
        await loc('.fv-listen[data-state=playing]').waitFor();
        assert.equal(calls.length,8);
        assert.equal(calls[7].body.reference_id,'b');
        await click('back');
        await page.waitForFunction(()=>lastAudio.paused);
        assert.deepEqual(await page.evaluate(()=>alerts),['HTTP 503 · test failure']);
        await click('close');
        const phrase = 'また明日ね～';
        for (const mode of ['text','html','sanitized','escaped','split']) {
            await page.evaluate(({mode,phrase})=>{
                const el = document.querySelector('[mesid="1"] .mes_text');
                const payload='小雨|warm and teasing|'+phrase;
                const tag='<i-tts>'+payload+'</i-tts>';
                const quote='「'+phrase+'」';
                ctx.chat[1].mes=quote+tag+'。';
                if (mode==='text') el.textContent=ctx.chat[1].mes;
                if (mode==='html') el.innerHTML=ctx.chat[1].mes;
                if (mode==='sanitized') el.textContent=quote+payload+'。';
                if (mode==='escaped') el.textContent=quote+tag.replaceAll('<','&lt;').replaceAll('>','&gt;')+'。';
                if (mode==='split') el.innerHTML=quote+payload.replace('warm','<em>warm</em>')+'。';
            },{mode,phrase});
            await play.waitFor();
            assert.equal(await play.count(),1);
            assert.equal(await loc('[mesid="1"] .mes_text').textContent(),'「'+phrase+'」。');
            assert.equal(await play.getAttribute('title'),'小雨 · [warm and teasing]'+phrase);
            assert.ok((await chat()).includes('<i-tts>'),'viewing a tagged message must not edit chat history');
        }
        await play.click();
        await loc('.fv-play[data-state=playing]').waitFor();
        assert.equal(calls.at(-1).body.reference_id,'rain-voice');
        assert.equal(calls.at(-1).body.text,'[warm and teasing]'+phrase);
        await play.click();
        delay = false;
        await page.evaluate(()=>{
            const s=ctx.extensionSettings.stFishVoice;
            Object.assign(s.llm,{base:'https://model.test/v1',proxy:false,model:'first'});
            s.presets.push({name:'自选预设',entries:[{role:'system',enabled:true,content:'custom instruction'}]});
            s.preset=1;
            ctx.chat[1].mes='“早安”<i-tts>小雨|happy|早安</i-tts>“早安”<i-tts>小明|calm|早安</i-tts>';
            ctx.updateMessageBlock(1,ctx.chat[1]);
        });
        assert.equal(await play.count(),2);
        assert.match(await loc('.fv-analyze').getAttribute('title'),/Fish Voice.*重新分析对白.*自选预设/);
        await loc('.fv-analyze').click();
        await page.waitForFunction(()=>ctx.chat[1].mes.includes('FV1'));
        assert.equal(prompts.at(-1).messages[0].content,'custom instruction');
        assert.equal(JSON.parse(prompts.at(-1).messages.at(-1).content).正文,'“早安”“早安”');
        assert.equal(await play.count(),2);
        assert.doesNotMatch(await chat(),/i-tts/);
        localize = true;
        await page.evaluate(()=>{
            ctx.extensionSettings.stFishVoice.llm.key='test-secret';
            ctx.chat[1].mes='她说：“早安”<ta_inner>天气真好。</ta_inner>';
            ctx.updateMessageBlock(1,ctx.chat[1]);
        });
        await loc('.fv-analyze').click();
        await page.waitForFunction(()=>ctx.chat[1].mes.includes('</ta_inner>⟦FV1：'));
        assert.equal(await play.count(),2);
        assert.equal(await play.last().getAttribute('title'),'小雨 · [inner voice][soft tone]<soft>いい天気だね。</soft>');
        await play.last().click();
        await loc('.fv-play[data-state=playing]').waitFor();
        assert.equal(calls.at(-1).body.text,'[inner voice][soft tone]<soft>いい天気だね。</soft>');
        await play.last().click();
        await loc('#fv-wand').click();
        await tab(0);
        await click('showLog');
        const log = await loc('#fv-log').textContent();
        assert.match(log,/custom instruction/);
        assert.match(log,/いい天気だね/);
        assert.doesNotMatch(log,/test-secret|proxy_password|local-session/);
        await screenshot('backend-log');
        await click('clearLog');
        await click('showLog');
        assert.equal(await loc('#fv-log').textContent(),'暂无记录');
        await click('close');

        // Pre-generation must start from the analysis result, independently of
        // host persistence, DOM refreshes and the auto-analysis preference.
        localize = false;
        await loc('#fv-wand').click();
        await tab(5);
        await loc('.fv-toggle').filter({hasText:'语音自动生成'}).locator('input').check();
        assert.equal(await loc('.fv-toggle input').first().isChecked(),false);
        await click('close');
        const before = calls.length;
        await page.evaluate(()=>{
            window.lastAudio = null;
            const s = ctx.extensionSettings.stFishVoice;
            Object.assign(s.fish,{keys:['two'],proxy:false,model:'preload-test'});
            ctx.chat[1] = {mes:source};
            ctx.updateMessageBlock(1,ctx.chat[1]);
            ctx.saveChat = () => {
                ctx.chat[1] = {...ctx.chat[1],swipe_id:0};
                ctx.updateMessageBlock(1,ctx.chat[1]);
                emit('MESSAGE_EDITED','1');
                return new Promise(()=>{});
            };
        });
        let release;
        holdAudio = new Promise(resolve=>{ release = resolve; });
        const firstPost = page.waitForRequest(r=>r.url().endsWith('/v1/tts') && r.method()==='POST');
        await loc('.fv-analyze').click();
        await firstPost;
        // A host refresh of this chat while backgrounded must keep the in-flight clip and queue.
        await page.evaluate(()=>{
            Object.defineProperty(document,'hidden',{value:true,configurable:true});
            document.dispatchEvent(new Event('visibilitychange'));
            emit('CHAT_CHANGED');
            delete document.hidden;
            document.dispatchEvent(new Event('visibilitychange'));
        });
        assert.equal(await page.evaluate(()=>window.lastAudio),null);
        assert.equal(await play.first().getAttribute('data-clip'),'pending');
        await play.first().click();
        release();
        holdAudio = null;
        await loc('.fv-play[data-state=playing]').waitFor();
        await play.first().click();
        await loc('.fv-play[data-clip=ready]').last().waitFor();
        await loc('.fv-analyze:not(.fa-spin)').waitFor();
        assert.equal(await loc('.fv-play[data-clip=ready]').count(),2);
        await play.last().click();
        await loc('.fv-play[data-state=playing]').waitFor();
        await play.last().click();
        assert.deepEqual(calls.slice(before).map(c=>c.body.text),['[温柔]早安','[开心]早安']);

        await page.evaluate(()=>{
            const s = ctx.extensionSettings.stFishVoice;
            s.autoAnalyze = true;
            s.fish.model = 'save-error-test';
            ctx.saveChat = async () => { throw Error('save failed'); };
            ctx.chat[1].mes = source;
            ctx.updateMessageBlock(1,ctx.chat[1]);
            emit('MESSAGE_RECEIVED',1,'normal');
        });
        await page.waitForFunction(()=>document.querySelectorAll('.fv-play[data-clip=ready]').length===2);
        assert.equal(calls.length,before+4);
        assert.ok(await page.evaluate(()=>alerts.some(s=>s.includes('保存失败'))));
        await page.evaluate(()=>{
            ctx.extensionSettings.stFishVoice.fish.model = 'history-test';
            emit('CHAT_CHANGED');
            ctx.updateMessageBlock(1,ctx.chat[1]);
        });
        await page.waitForTimeout(400);
        assert.equal(calls.length,before+4,'viewing history should not incur costs');
        await page.evaluate(()=>{
            ctx.saveChat = () => {};
            ctx.extensionSettings.stFishVoice.fish.model = 'line-error-test';
        });
        await loc('.fv-analyze').click();
        await loc('.fv-play[data-clip=ready]').waitFor();
        assert.equal(await play.last().getAttribute('data-clip'),'ready');
        assert.equal(await play.first().getAttribute('data-clip'),'idle');
        assert.equal(calls.length,before+6,'a bad voice should not block unrelated lines');

        await page.evaluate(()=>{ ctx.extensionSettings.stFishVoice.fish.model = 'swipe-test'; });
        holdAudio = new Promise(resolve=>{ release = resolve; });
        const swipePost = page.waitForRequest(r=>r.url().endsWith('/v1/tts') && r.method()==='POST');
        await loc('.fv-analyze').click();
        await swipePost;
        await page.evaluate(()=>{
            ctx.chat[1] = {mes:'另一条回复',swipe_id:1};
            ctx.updateMessageBlock(1,ctx.chat[1]);
            emit('MESSAGE_SWIPED',1);
        });
        release();
        holdAudio = null;
        await page.waitForTimeout(350);
        assert.equal(calls.length,before+7,'swiping during pre-generation must stop the remaining lines');
        assert.equal(await chat(),'另一条回复');
        const trialCalls = calls.length;
        await page.evaluate(()=>{
            const s = ctx.extensionSettings.stFishVoice;
            s.voices = [{name:'小雨',id:'rain-voice'}];
            s.fish.defaultVoice = 'default-voice';
            s.fish.model = 's3-pro';
        });
        await loc('#fv-wand').click();
        await tab(7);
        await click('generateTrial');
        assert.equal(calls.length,trialCalls);
        await loc('#fv-trial-voice').selectOption({label:'小雨'});
        await loc('#fv-trial-model').selectOption('s2.1-pro');
        await loc('#fv-trial-text').fill('[happy]おはよう！');
        await click('generateTrial');
        await loc('#fv-trial-audio:not([hidden])').waitFor();
        assert.equal(calls.at(-1).body.text,'[happy]おはよう！');
        assert.equal(calls.at(-1).body.reference_id,'rain-voice');
        assert.equal(calls.at(-1).model,'s2.1-pro');
        assert.equal(await page.evaluate(()=>ctx.extensionSettings.stFishVoice.fish.model),'s3-pro');
        await loc('#fv-trial-voice').selectOption('-1');
        assert.ok(await loc('#fv-trial-audio').isHidden());
        await click('generateTrial');
        await loc('#fv-trial-audio:not([hidden])').waitFor();
        assert.equal(calls.at(-1).body.reference_id,'default-voice');
        await tab(2);
        await tab(7);
        assert.equal(await loc('#fv-trial-text').inputValue(),'[happy]おはよう！');
        assert.equal(await chat(),'另一条回复');
        const trialRows = loc('#fv-trial-history article');
        holdAudio = new Promise(resolve=>{ release = resolve; });
        await loc('#fv-trial-text').fill('后台音频');
        const trialPost = page.waitForRequest(r=>r.url().endsWith('/v1/tts') && r.method()==='POST');
        await click('generateTrial');
        await trialPost;
        await tab(2);
        await page.evaluate(()=>emit('CHAT_CHANGED'));
        await tab(7);
        assert.ok(await loc('[data-do=generateTrial]').isDisabled());
        await click('close');
        release();
        holdAudio = null;
        await loc('#fv-wand').click();
        await tab(7);
        await trialRows.filter({hasText:'后台音频'}).waitFor();
        assert.equal(await trialRows.count(),3);
        assert.ok(await loc('#fv-trial-audio').isHidden());
        for (let i=0;i<10;i++) {
            await loc('#fv-trial-text').fill('记录 '+i);
            await click('generateTrial');
            await trialRows.filter({hasText:'记录 '+i}).waitFor();
        }
        assert.equal(await trialRows.count(),10);
        assert.ok((await trialRows.first().textContent()).includes('记录 9'));
        const savedId = await page.evaluate(()=>ctx.extensionSettings.stFishVoice.trialHistoryId);
        assert.ok(savedId);
        const beforeReplay = calls.length;
        await page.reload();
        await page.evaluate(id=>ctx.extensionSettings.stFishVoice.trialHistoryId=id,savedId);
        await loc('#fv-wand').click();
        await tab(7);
        await trialRows.nth(9).waitFor();
        assert.ok((await trialRows.last().textContent()).includes('记录 0'));
        await trialRows.first().locator('audio').evaluate(audio=>audio.play());
        assert.equal(calls.length,beforeReplay);
        await click('close');
        assert.deepEqual(errors,[]);
        console.log('Browser OK: previews, role selection, quota recovery, segment retry, PCM order and duration, cache, manual/automatic preload, save stalls and errors, deduplication, swipe cancellation');
    } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
