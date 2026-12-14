const refreshes = new WeakMap();
const imageRequests = new WeakMap();
const rowRefreshes = new WeakMap();
const badgeStyleId = 'lmc-refresh-badge-styles';

function canAnimate(element) {
    return element.isConnected && !document.hidden && typeof element.animate === 'function' &&
        !window.matchMedia('(prefers-reduced-motion: reduce)').matches &&
        element.getClientRects().length > 0;
}

// A stable key keeps repeated cache/server snapshots from replacing the same DOM.
export function refreshContent(element, key, render, {animate = true} = {}) {
    if (!element) return;
    let state = refreshes.get(element);
    if (!state) {
        state = {key: undefined, request: null, animation: null};
        refreshes.set(element, state);
    }
    if (animate && state.request?.key === key) return;
    if (state.key === key && !state.request) return;
    state.request = null;
    state.animation?.cancel();
    state.animation = null;
    if (state.key === key) return;
    const commit = () => {
        render();
        state.key = key;
    };
    if (state.key === undefined || !animate || !canAnimate(element)) {
        commit();
        return;
    }

    const request = {key};
    state.request = request;
    const outgoing = element.animate([{opacity: 1}, {opacity: .18}], {
        duration: 100, easing: 'ease-in', fill: 'forwards'
    });
    state.animation = outgoing;
    outgoing.finished.then(() => {
        if (state.request !== request) return;
        state.request = null;
        commit();
        outgoing.cancel();
        state.animation = canAnimate(element) ? element.animate([{opacity: .18}, {opacity: 1}], {
            duration: 180, easing: 'ease-out'
        }) : null;
    }).catch(() => {});
}

// Keep unchanged rows mounted so an update doesn't blink or reset their focus.
export function refreshRows(container, nodes, {selector = '*', animate = true} = {}) {
    const next = Array.from(nodes);
    const children = Array.from(container.children).filter(node => node.matches(selector));
    const pending = rowRefreshes.get(container);
    const key = JSON.stringify(next.map(node => node.outerHTML));
    if (animate && pending?.key === key) return;
    pending?.animations.forEach(animation => animation.cancel());
    rowRefreshes.delete(container);
    const hasRendered = container.hasAttribute('data-refresh-rows');
    container.setAttribute('data-refresh-rows', '');
    if (children.length === next.length && children.every((node, index) => node.isEqualNode(next[index]))) return;

    const buckets = new Map();
    for (const child of children) {
        const html = child.outerHTML;
        if (!buckets.has(html)) buckets.set(html, []);
        buckets.get(html).push(child);
    }
    const rows = next.map(node => buckets.get(node.outerHTML)?.shift() ?? node);
    const leaving = [...buckets.values()].flat();
    const incoming = new Set(next);
    const shouldAnimate = animate && hasRendered && canAnimate(container);
    const commit = () => {
        const focused = document.activeElement;
        const scrollTop = container.scrollTop;
        leaving.forEach(node => node.remove());
        let current = Array.from(container.children).find(node => node.matches(selector));
        for (const row of rows) {
            if (row === current) {
                current = current.nextElementSibling;
                while (current && !current.matches(selector)) current = current.nextElementSibling;
            } else {
                container.insertBefore(row, current ?? null);
            }
            if (shouldAnimate && incoming.has(row)) {
                row.animate([{opacity: 0}, {opacity: 1}], {duration: 220, easing: 'ease-out'});
            }
        }
        if (container.scrollTop !== scrollTop) container.scrollTop = scrollTop;
        if (focused?.isConnected && document.activeElement !== focused) focused.focus({preventScroll:true});
    };
    if (!shouldAnimate || !leaving.length) {
        commit();
        return;
    }
    const animations = leaving.map(node => node.animate([{opacity: 1}, {opacity: 0}], {
        duration: 115, easing: 'ease-in', fill: 'forwards'
    }));
    const request = {key, animations};
    rowRefreshes.set(container, request);
    Promise.all(animations.map(animation => animation.finished)).then(() => {
        if (rowRefreshes.get(container) !== request) return;
        rowRefreshes.delete(container);
        commit();
        animations.forEach(animation => animation.cancel());
    }).catch(() => {});
}

function imageUrl(value) {
    if (!value) return '';
    try {
        const url = new URL(value, document.baseURI);
        return ['https:', 'http:', 'blob:'].includes(url.protocol) ? url.href : '';
    } catch {
        return '';
    }
}

function refreshImageSource(element, value, render, {fallback = '', clear = false} = {}) {
    if (!element) return;
    const next = imageUrl(value) || imageUrl(fallback);
    if (!next && !clear) return;
    const previous = imageRequests.get(element);
    if (!previous) {
        imageRequests.set(element, {next, displayed: next});
        render(next);
        return;
    }
    if (previous.next === next) return;
    previous.cancel?.();
    const request = {next, displayed: previous.displayed};
    imageRequests.set(element, request);
    if (next === request.displayed) return;
    const commit = () => {
        request.displayed = next;
        return render(next);
    };
    if (!next) return render(next, null, request, commit);
    const preload = new Image();
    if (element.referrerPolicy) preload.referrerPolicy = element.referrerPolicy;
    if (element.crossOrigin != null) preload.crossOrigin = element.crossOrigin;
    preload.onload = async () => {
        await preload.decode?.().catch(() => {});
        if (imageRequests.get(element) !== request || !element.isConnected) return;
        render(next, preload, request, commit);
    };
    preload.onerror = () => {
        if (imageRequests.get(element) === request) request.next = request.displayed;
    };
    preload.src = next;
}

export function refreshImage(image, value, fallback = '') {
    refreshImageSource(image, value, (url, decoded, request, commit) => {
        if (!decoded || !image.naturalWidth || !canAnimate(image)) {
            if (decoded) return commit();
            if (image.src !== url) image.src = url;
            return;
        }
        decoded.className = image.className;
        decoded.alt = '';
        decoded.setAttribute('aria-hidden', 'true');
        const styles = getComputedStyle(image);
        Object.assign(decoded.style, {
            position: 'absolute', pointerEvents: 'none', margin: '0', boxSizing: 'border-box',
            left: `${image.offsetLeft}px`, top: `${image.offsetTop}px`,
            width: `${image.offsetWidth}px`, height: `${image.offsetHeight}px`,
            objectFit: styles.objectFit, objectPosition: styles.objectPosition, zIndex: styles.zIndex
        });
        image.after(decoded);
        const animation = decoded.animate([{opacity: 0}, {opacity: 1}], {
            duration: 240, easing: 'ease-in-out', fill: 'both'
        });
        request.cancel = () => {
            animation.cancel();
            decoded.remove();
        };
        animation.finished.then(async () => {
            if (imageRequests.get(image) !== request) return;
            commit();
            await image.decode?.().catch(() => {});
            request.cancel();
        }).catch(() => {});
    }, {fallback});
}

export function refreshAvatar(button, value, fallback = 'https://ul.h3z.jp/Vnukmtvq.jpg') {
    if (!button) return;
    let image = button.querySelector('img:not(.lmc-christmas-wreath):not(.lmc-santa-hat)');
    if (!image) {
        image = document.createElement('img');
        image.alt = '';
        button.prepend(image);
    }
    refreshImage(image, value, fallback);
}

export function refreshBackgroundImage(element, value, defaultBackground = '') {
    refreshImageSource(element, value, (url, decoded, request, commit) => {
        const background = url ? `url(${JSON.stringify(url)})` : defaultBackground;
        if (!request) {
            element.style.backgroundImage = background;
            return;
        }
        if (!canAnimate(element)) return commit();
        const styles = getComputedStyle(element);
        if (styles.backgroundImage === 'none' && !background) return commit();
        const layer = document.createElement('span');
        layer.setAttribute('aria-hidden', 'true');
        Object.assign(layer.style, {
            position: 'absolute', inset: '0', pointerEvents: 'none',
            backgroundImage: url ? background : styles.backgroundImage,
            backgroundSize: styles.backgroundSize, backgroundPosition: styles.backgroundPosition
        });
        element.prepend(layer);
        if (!url) commit();
        const animation = layer.animate(url ? [{opacity: 0}, {opacity: 1}] : [{opacity: 1}, {opacity: 0}], {
            duration: 240, easing: 'ease-in-out', fill: 'both'
        });
        request.cancel = () => {
            animation.cancel();
            layer.remove();
        };
        animation.finished.then(() => {
            if (imageRequests.get(element) !== request) return;
            if (url) commit();
            request.cancel();
        }).catch(() => {});
    }, {clear: true});
}

export function refreshBadge(badge, visible) {
    if (!badge) return;
    if (!document.getElementById(badgeStyleId)) {
        const style = document.createElement('style');
        style.id = badgeStyleId;
        style.textContent = `
            [data-refresh-badge] { display:block; opacity:0; pointer-events:none; }
            [data-refresh-badge].show { opacity:1; }
            @media(prefers-reduced-motion:no-preference) {
                [data-refresh-badge].refresh-ready { transition:opacity .22s ease; }
            }
        `;
        document.head.appendChild(style);
    }
    const ready = badge.hasAttribute('data-refresh-badge');
    badge.setAttribute('data-refresh-badge', '');
    badge.setAttribute('aria-hidden', 'true');
    if (ready) badge.classList.add('refresh-ready');
    badge.classList.toggle('show', Boolean(visible));
}
