// Count the exact outbound string, including tags. UTF-16 length is conservative
// for services that count Unicode code points instead.
export const limit = 500;

function* units(text) {
    const segmenter = typeof Intl.Segmenter === 'function'
        ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
    for (const [i,part] of text.split(/(\[[^\[\]\r\n]+\])/u).entries()) {
        if (i % 2) yield part;
        else if (segmenter) {
            for (const unit of segmenter.segment(part)) yield unit.segment;
        } else yield* part;
    }
}

export function splitSpeech(text) {
    if (text.length <= limit) return [text];
    const parts = [];
    const tokens = [...units(text)];
    for (let start = 0; start < tokens.length;) {
        let end = start, used = 0, sentence = 0, clause = 0, space = 0, last = 0;
        let hasWords = false;
        while (end < tokens.length && used + tokens[end].length <= limit) {
            const token = tokens[end++];
            used += token.length;
            if (token.startsWith('[') && token.endsWith(']')) continue;
            if (token.trim()) hasWords = true;
            if (!hasWords) continue;
            last = end;
            if (/^[。！？!?…\r\n]/u.test(token) ||
                (token === '.' && !/\d/.test(tokens[end] || '')) ||
                (sentence && sentence === end-1 && /^[”’」』）"'\s]$/u.test(token))) sentence = end;
            else if (/^[，、,；;：:—]$/u.test(token)) clause = end;
            else if (!token.trim()) space = end;
        }
        let cut = end === tokens.length ? end : sentence || clause || space || last;
        if (!cut || cut <= start || !hasWords) throw Error('有无法在 500 字符内单独合成的长标签或空白，请缩短后重试');
        // Avoid sending just punctuation after an unbroken sentence of exactly 500 units.
        if (cut - start > 1 && cut === end && /^[。！？.!?，,]/u.test(tokens[cut] || '') &&
            !/^[。！？.!?，,]/u.test(tokens[cut-1])) {
            let before = cut-1;
            while (before > start && tokens[before-1].startsWith('[')) before--;
            if (before > start) cut = before;
        }
        parts.push(tokens.slice(start,cut).join(''));
        start = cut;
    }
    return parts;
}

// Convert decoded frames to one PCM stream, not a concatenation of compressed
// containers. The offline decoder resamples every part to the same clock.
function pcm16(buffer) {
    const channels = Array.from({length:buffer.numberOfChannels}, (_,i) => buffer.getChannelData(i));
    const result = new DataView(new ArrayBuffer(buffer.length * 2));
    for (let i=0; i<buffer.length; i++) {
        let mix = 0;
        for (const channel of channels) mix += channel[i];
        const sample = Math.max(-1, Math.min(1, mix / channels.length));
        result.setInt16(i*2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
    }
    return result;
}

function wavHeader(size, rate) {
    const view = new DataView(new ArrayBuffer(44));
    const tag = (offset, word) => [...word].forEach((c,i) => view.setUint8(offset+i,c.charCodeAt(0)));
    tag(0, 'RIFF');
    view.setUint32(4, size+36, true);
    tag(8, 'WAVEfmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, rate, true);
    view.setUint32(28, rate*2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    tag(36, 'data');
    view.setUint32(40, size, true);
    return view;
}

export async function joinSpeech(parts, load, rate, signal) {
    const Decoder = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
    if (!Decoder) throw Error('当前浏览器不支持 Web Audio，无法拼接长对白');
    const context = new Decoder(1, 1, rate);
    const pcm = [];
    let size = 0;
    for (const [i,text] of parts.entries()) {
        if (signal.aborted) throw new DOMException('已取消', 'AbortError');
        const blob = await load(text);
        let decoded;
        try {
            decoded = await context.decodeAudioData(await blob.arrayBuffer());
        } catch {
            throw Error('第 ' + (i+1) + ' 段音频无法解码，请尝试将音频格式设为 WAV 或 MP3');
        }
        const frames = pcm16(decoded);
        size += frames.byteLength;
        pcm.push(frames);
    }
    return new Blob([wavHeader(size, rate), ...pcm], {type:'audio/wav'});
}
