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
window.toastr = new Proxy({}, {get(){return msg=>alerts.push(msg)}});
window.emit = (name,...args)=>handlers[name]?.(...args);
const source = '<think>“早安”</think>小雨说：“早安” 他回答：“早安”';
window.ctx = { chatId:'mychat',name1:'我',name2:'小雨',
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

function wav() {
    const data = Buffer.alloc(16044);
    data.write('RIFF'); data.writeUInt32LE(data.length-8,4); data.write('WAVEfmt ',8);
    data.writeUInt32LE(16,16); data.writeUInt16LE(1,20); data.writeUInt16LE(1,22);
    data.writeUInt32LE(8000,24); data.writeUInt32LE(16000,28); data.writeUInt16LE(2,32);
    data.writeUInt16LE(16,34); data.write('data',36); data.writeUInt32LE(data.length-44,40);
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
        let delay = false;
        await page.route('**/*',async route=>{
            const req = route.request(), url = new URL(req.url());
            const pathname = url.pathname;
            const json = obj => route.fulfill({json:obj});
            if (url.origin===server && pathname==='/') return route.fulfill({contentType:'text/html',body:html});
            if (url.origin===server && /^\/[a-z]+\.(js|css)$/.test(pathname))
                return route.fulfill({path:path.join(__dirname,'..',pathname.slice(1))});
            const key = req.headers().authorization;
            if (pathname==='/v1/models') return json({data:[{id:'first'},{id:'second'}]});
            if (pathname==='/v1/chat/completions') {
                prompts.push(req.postDataJSON());
                if (delay) await new Promise(resolve=>setTimeout(resolve,450));
                const lines = [{quote:'“早安”',speaker:'小雨',text:'[温柔]早安'},{quote:'“早安”',speaker:'小明',text:'[开心]早安'}];
                return json({choices:[{message:{content:JSON.stringify({lines})}}]});
            }
            if (pathname==='/wallet/self/package') return json({balance:5,total:10});
            if (pathname==='/wallet/self/api-credit') return json({available_credit:key==='Bearer one'?0:13});
            if (pathname==='/v1/tts') {
                calls.push({key,body:req.postDataJSON(),model:req.headers().model});
                if (key==='Bearer one') return route.fulfill({status:402,body:'insufficient credit'});
                return route.fulfill({contentType:'audio/wav',body:wav()});
            }
            return route.abort();
        });
        const loc = sel => page.locator(sel);
        const click = action => loc('[data-do="'+action+'"]').first().click();
        const tab = i => loc('[data-tab="'+i+'"]').click();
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
        await loc('article input').last().fill('rain-voice');
        await tab(3);
        await click('copy');
        await click('entry');
        assert.equal(await loc('article').count(),4);
        await loc('article [data-do=up]').last().click();
        await loc('section select').first().selectOption('0');
        assert.equal(await loc('article').count(),3);
        const download = page.waitForEvent('download');
        await click('export');
        const file = await download;
        await loc('#fv-import').setInputFiles(await file.path());
        await page.waitForFunction(()=>ctx.extensionSettings.stFishVoice.presets.length===3);
        await tab(4);
        await loc('#fv-sample').fill('<think>去掉</think>留下');
        await click('preview');
        assert.equal(await loc('#fv-output').textContent(),'留下');
        await page.setViewportSize({width:360,height:760});
        for(const i of [0,1,2,3,4,5]){
            await tab(i);
            const excess = await loc('.fv-scroll').evaluate(e=>e.scrollWidth-e.clientWidth);
            assert.ok(excess<=1,'tab '+i+' overflow '+excess);
            if(i===1) await screenshot('mobile');
        }
        await click('close');
        await loc('.fv-analyze').click();
        const play = loc('.fv-play');
        await play.first().waitFor();
        assert.equal(await play.count(),2);
        assert.equal(await loc('.mes_text q + .fv-play').count(),2);
        assert.equal(prompts[0].model,'second');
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
        for(const box of await loc('.fv-toggle input').all()) await box.check();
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
        assert.equal(await loc('.fv-toggle input').isChecked(),true);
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
        assert.deepEqual(errors,[]);
        console.log('Browser OK',await page.evaluate(()=>alerts));
    } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
