import { quoteBounds, withoutDirections } from './core.js';

// Keep role delimiters in their original text nodes for delayed bubble scripts.
// Only the dialogue itself should become interactive.
export function dialoguePart(value) {
    const s = (value || '').trim();
    const pair = s.match(/^【([^【】/\r\n]+)】([\s\S]*)【\/\1】$/u)
        || s.match(/^<([^<>/\s]+)>([\s\S]*)<\/\1>$/u);
    if (!pair) return { body:s };
    if (pair[1] === 'ta_inner') return {body:pair[2].replace(/^[^：:\n]{1,64}[：:]\s*/u,'').trim()};
    return { role:pair[1], body:pair[2].trim() };
}

const bubbleSelector = '.bnh,.custom-bnh,[data-bnh],[data-speaker],[data-character]';
const skip = 'button,textarea,select,script,style,pre,code,svg,iframe,audio,video,[hidden],[aria-hidden="true"],[contenteditable="true"],.sttts-utterance,.ztl-root,.xuan-root,.TH-render,.TH-streaming,think,thinking,analysis,updatevariable';
const decorations = '[data-bnh-owned],.bnh-heading,.bnh-affinity,.bnh-avatar-edit,.bnh-theme-toggle';
const compact = s => s.replace(/[\s\u200b-\u200d\ufeff]/gu,'');
const unquote = s => s.replace(/^[“「『"‘«]|[”」』"’»]$/gu,'');

// Map normalized matches back to offsets in the visible DOM, not in message.mes.
export function locateRendered(text, body, anchored = false, role = '') {
    if (!body) return null;
    const plain = body.replace(/<[^<>]+>/gu,'').replace(/\*\*|__|~~|\*/gu,'').trim();
    if (anchored) text = text.replace(/(?:【\/[^【】\r\n]+】|<\/ta_inner>)\s*$/u,'');
    if (!anchored && role && plain) {
        // A frontend rule can replace the original role pair with quotes.
        // Check those boundaries before an identical phrase in narration.
        for (const [open,close] of [['【'+role+'】','【/'+role+'】'],['“','”'],['「','」'],['『','』'],['"','"']]) {
            const start = text.indexOf(open+plain+close);
            if (start >= 0) return [start+open.length,start+open.length+plain.length];
        }
    }
    const offsets = [];
    let flat = '';
    for (let i=0;i<text.length;i++) {
        if (!compact(text[i])) continue;
        offsets.push(i);
        flat += text[i];
    }
    for (const form of new Set([body,plain,unquote(plain)])) {
        const key = compact(form);
        if (!key) continue;
        const start = anchored ? flat.lastIndexOf(key) : flat.indexOf(key);
        if (start < 0) continue;
        if (anchored && !/^[”」』"’»）)]*$/u.test(flat.slice(start+key.length))) continue;
        return [offsets[start],offsets[start+key.length-1]+1];
    }
    return null;
}

function indexText(box) {
    const nodes = [], bubbles = new Map(), existing = new Map();
    let text = '';
    const walker = document.createTreeWalker(box,NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
        const node = walker.currentNode, parent = node.parentElement;
        if (!node.data || parent.closest(decorations)) continue;
        if (parent.closest(skip)) { text += '\0'; continue; }
        const bubble = parent.closest(bubbleSelector) || parent.closest('q');
        const start = text.length;
        text += node.data;
        const end = text.length;
        const control = parent.closest('.fv-quote');
        nodes.push({node,start,end,control});
        if (control) existing.set(Number(control.dataset.fvIndex), end);
        if (bubble && box.contains(bubble)) {
            if (!bubbles.has(bubble)) {
                const name = bubble.dataset.bnhName || bubble.dataset.speaker || bubble.dataset.character || bubble.title;
                bubbles.set(bubble,{start,name,user:bubble.dataset.bnh==='user' || name==='用户角色'});
            }
            bubbles.get(bubble).end = end;
        }
    }
    return { text, nodes, bubbles:[...bubbles.values()], existing };
}

function originalPart(source, lines, i, saved) {
    const prefix = source.slice(i ? lines[i-1].end : 0, lines[i].start);
    const pair = prefix.match(/【([^【】/\r\n]+)】((?:(?!【\/\1】)[\s\S])*)【\/\1】\s*$/u);
    if (saved && prefix.includes(saved)) {
        const part = dialoguePart(saved);
        if (pair && !part.role) part.role = pair[1];
        return part;
    }
    if (pair) return dialoguePart(pair[0]);
    const bounds = quoteBounds(prefix, '', lines[i].text);
    return dialoguePart(bounds ? prefix.slice(...bounds) : '');
}

// Reconcile against the original speaker and quote even when a display regex
// has removed the FV marker. Repeated replies are consumed in reading order.
export function highlightDialogue(box,source,lines,quotes,makeControl) {
    const {text,nodes,bubbles,existing} = indexText(box);
    if (existing.size === lines.length && !text.includes('⟦FV1')) return;
    // Markdown and other display rules can change the payload (e.g. remove
    // emphasis delimiters). Use the original speech and only remove its DOM copy.
    const markers = Array.from(text.matchAll(/⟦FV1：[^⟦⟧\0]+⟧/giu));
    const edits = [];
    let cursor = 0;
    for (const [i,line] of lines.entries()) {
        const raw = source.slice(line.start,line.end);
        const variants = new Set([raw,withoutDirections(raw)]);
        let marker = null;
        for (const variant of variants) {
            const at = text.indexOf(variant,cursor);
            if (at >= 0 && (!marker || at < marker[0])) marker = [at,at+variant.length];
        }
        if (!marker && markers.length === lines.length && markers[i].index >= cursor) {
            marker = [markers[i].index, markers[i].index+markers[i][0].length];
        }
        if (existing.has(i) && marker && text.slice(existing.get(i),marker[0]).trim()) marker = null;
        if (marker) edits.push({from:marker[0],to:marker[1]});
        if (existing.has(i)) {
            cursor = Math.max(cursor,existing.get(i),marker?.[1] || 0);
            continue;
        }
        const part = originalPart(source,lines,i,quotes[i]);
        const limit = marker ? marker[0] : text.length;
        const find = (start,end,anchored) => {
            const bounds = locateRendered(text.slice(start,end),part.body,anchored,part.role);
            return bounds && bounds.map(n=>n+start);
        };
        let selection;
        // Prefer the matching bubble over unvoiced narration with the same text.
        for (const bubble of bubbles) {
            if (bubble.user || bubble.end <= cursor || bubble.start >= limit) continue;
            if (bubble.name && bubble.name !== part.role && bubble.name !== line.speaker) continue;
            const end = Math.min(bubble.end,limit);
            if (marker && text.slice(end,limit).trim()) continue;
            selection = find(Math.max(cursor,bubble.start),end,!!marker);
            if (selection) break;
        }
        if (!selection) {
            const bounds = find(cursor,limit,!!marker);
            if (bounds && !bubbles.some(b => b.start < bounds[1] && b.end > bounds[0] &&
                (b.user || (part.role && b.name && b.name !== part.role && b.name !== line.speaker)))) selection = bounds;
        }
        if (selection) edits.push({from:selection[0],to:selection[1],line,index:i});
        cursor = marker?.[1] ?? selection?.[1] ?? cursor;
    }

    // Never extract or rebuild the surrounding elements. A quote split across
    // <em>, <strong>, <br> or spans gets one linked control per text fragment.
    for (const {from,to,line,index} of edits.sort((a,b)=>b.from-a.from)) {
        let first = true;
        for (const part of nodes) {
            if (part.start >= to) break;
            if (part.end <= from || part.control) continue;
            const a = Math.max(from,part.start)-part.start;
            const b = Math.min(to,part.end)-part.start;
            if (!line) { part.node.deleteData(a,b-a); continue; }
            if (!part.node.data.slice(a,b).trim()) continue;
            const control = makeControl(line);
            control.dataset.fvIndex = String(index);
            if (!first) control.tabIndex = -1;
            first = false;
            const range = document.createRange();
            range.setStart(part.node,a);
            range.setEnd(part.node,b);
            range.surroundContents(control);
        }
    }
}
