// An Android WebView may stop running timers while the network continues.
// Keep live requests running. Only retry an actual interruption, never visibility itself.
function watchActivity(doc, onChange) {
    const win = doc?.defaultView || globalThis;
    let away = !!doc?.hidden;
    const change = value => { away = value; onChange(value); };
    const hide = () => change(true);
    const show = () => change(!!doc?.hidden);
    const bindings = [
        [doc,'visibilitychange',show], [doc,'freeze',hide], [doc,'resume',show],
        [win,'pagehide',hide], [win,'pageshow',show],
    ];
    for (const [target,event,fn] of bindings) target?.addEventListener?.(event,fn);
    return {
        hidden: () => away || !!doc?.hidden,
        close() { for (const [target,event,fn] of bindings) target?.removeEventListener?.(event,fn); },
    };
}

export async function runGeneration(send, signal, timeout, doc = globalThis.document) {
    const win = doc?.defaultView || globalThis;
    const cancelled = () => new DOMException('已取消','AbortError');
    let controller, timer, resume, interrupted = !!doc?.hidden;
    let waitOnline = false;
    const abort = () => { controller?.abort(); resume?.(); };
    function arm() {
        if (!controller) return;
        clearTimeout(timer);
        if (!activity.hidden()) {
            timer = setTimeout(() => {
                if (!activity.hidden()) controller?.abort();
            }, timeout);
        }
    }
    const activity = watchActivity(doc, hidden => {
        if (hidden) interrupted = true;
        arm();
        if (!hidden && !waitOnline) resume?.();
    });
    signal?.addEventListener('abort',abort);
    try {
        for (let attempt = 0; ; attempt++) {
            // Android can restore visibility before connectivity. Wait for
            // the online event, with a fallback for inaccurate WebView status.
            if (attempt && !signal?.aborted && win.navigator?.onLine === false) {
                await new Promise(resolve => {
                    waitOnline = true;
                    const wake = () => resolve();
                    resume = wake;
                    win.addEventListener('online',wake);
                    timer = setTimeout(wake,30000);
                });
                waitOnline = false;
                win.removeEventListener('online',resume);
                clearTimeout(timer);
                resume = null;
            }
            if (signal?.aborted) throw cancelled();
            controller = new AbortController();
            arm();
            try {
                const result = await send(controller.signal);
                if (signal?.aborted) throw cancelled();
                return result;
            } catch (error) {
                if (signal?.aborted) throw cancelled();
                if (controller.signal.aborted) error = Object.assign(Error('请求超时，请稍后重试'), {transport:true});
                if (error.name === 'AbortError' || activity.hidden()) interrupted = true;
                const transient = error.transport || error.name === 'AbortError' ||
                    [408,502,503,504].includes(error.status);
                if (!interrupted || attempt >= 2 || !transient || error.quota) {
                    if (error.name === 'AbortError' || (interrupted && transient && !error.quota)) {
                        throw Object.assign(Error(error.name === 'AbortError' ? '生成连接中断' : error.message), {interruption:true});
                    }
                    throw error;
                }
            } finally {
                clearTimeout(timer);
                controller = null;
            }
            // Allow a live background WebView one retry. If networking stays
            // suspended, reserve the last attempt for foreground recovery.
            if (activity.hidden() && attempt > 0) await new Promise(resolve => { resume = resolve; });
            resume = null;
            if (signal?.aborted) throw cancelled();
            await new Promise(resolve => {
                resume = resolve;
                timer = setTimeout(resolve, activity.hidden() ? 1500 : 400 * (attempt+1));
            });
            clearTimeout(timer);
            resume = null;
        }
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort',abort);
        activity.close();
    }
}
