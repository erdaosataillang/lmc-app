const refreshes = new WeakMap();
const imageRequests = new WeakMap();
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
    const outgoing = element.animate([{opacity: 1}, {opacity: .55}], {
        duration: 75, easing: 'ease-in', fill: 'forwards'
    });
    state.animation = outgoing;
    outgoing.finished.then(() => {
        if (state.request !== request) return;
        state.request = null;
        commit();
        outgoing.cancel();
        state.animation = canAnimate(element) ? element.animate([{opacity: .55}, {opacity: 1}], {
            duration: 150, easing: 'ease-out'
        }) : null;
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
        imageRequests.set(element, {next});
        refreshContent(element, next, () => render(next));
        return;
    }
    if (previous.next === next) return;
    const request = {next};
    imageRequests.set(element, request);
    // Invalidate a pending fade while keeping the last rendered image on screen.
    const displayed = refreshes.get(element)?.key;
    if (displayed !== undefined) refreshContent(element, displayed, () => {});
    if (!next) {
        refreshContent(element, next, () => render(next));
        return;
    }
    const preload = new Image();
    if (element.referrerPolicy) preload.referrerPolicy = element.referrerPolicy;
    if (element.crossOrigin != null) preload.crossOrigin = element.crossOrigin;
    preload.onload = async () => {
        await preload.decode?.().catch(() => {});
        if (imageRequests.get(element) !== request || !element.isConnected) return;
        refreshContent(element, next, () => render(next));
    };
    preload.onerror = () => {
        if (imageRequests.get(element) === request) imageRequests.set(element, {next: displayed});
    };
    preload.src = next;
}

export function refreshImage(image, value, fallback = '') {
    refreshImageSource(image, value, url => {
        if (image.src !== url) image.src = url;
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
    refreshImageSource(element, value, url => {
        element.style.backgroundImage = url ? `url(${JSON.stringify(url)})` : defaultBackground;
    }, {clear: true});
}

export function refreshBadge(badge, visible) {
    if (!badge) return;
    if (!document.getElementById(badgeStyleId)) {
        const style = document.createElement('style');
        style.id = badgeStyleId;
        style.textContent = `
            :is(.notification-badge,.badge-dot)[data-refresh-badge] { display:block; opacity:0; transform:scale(.75); pointer-events:none; }
            :is(.notification-badge,.badge-dot)[data-refresh-badge].show { opacity:1; transform:scale(1); }
            @media(prefers-reduced-motion:no-preference) {
                :is(.notification-badge,.badge-dot)[data-refresh-badge].refresh-ready { transition:opacity .16s ease, transform .16s ease; }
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
