const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'gaming-challenge', 'index.html'), 'utf8');
const source = html.match(/<script>([\s\S]*?)<\/script>/)[1];

function setup({ embedded = false, intersectionObserver = true, resizeObserver = true,
    visualViewport = { height: 640, offsetTop: 0 }, dpr = 1 } = {}) {
    const styles = new Map();
    const listeners = {};
    const viewportListeners = {};
    const frames = [];
    const children = [];
    const writes = [];
    let observer;
    let resizeObserverInstance;
    let cssWidth = 390;
    let cssHeight;
    let width = 300;
    let height = 150;
    let unityConfig;
    const canvas = {
        get width() { return width; },
        set width(value) { width = value; writes.push(['width', value]); },
        get height() { return height; },
        set height(value) { height = value; writes.push(['height', value]); },
        getBoundingClientRect() {
            return { width: cssWidth, height: cssHeight ?? Number.parseFloat(styles.get('--viewport-height')) };
        },
        addEventListener(type, callback) { this[type] = callback; },
        focus(options) { this.focusOptions = options; }
    };
    const elements = new Map([
        ['#unity-canvas', canvas], ['#loading', { style: {} }],
        ['#loading-fill', { style: {} }], ['#error', { style: {} }],
        ['#loading-percent', {}], ['#loading-label', {}],
        ['.loading-track', { setAttribute() {} }]
    ]);
    const window = {
        innerHeight: 640, innerWidth: 390, devicePixelRatio: dpr,
        addEventListener(type, callback) { listeners[type] = callback; },
        visualViewport: visualViewport && {
            ...visualViewport,
            addEventListener(type, callback) { viewportListeners[type] = callback; }
        }
    };
    const inaccessible = new Proxy({}, { get() { throw new Error('Parent DOM is inaccessible'); } });
    window.self = window;
    window.top = embedded ? inaccessible : window;
    window.parent = inaccessible;
    class Observer {
        constructor(callback, options) {
            observer = this;
            this.callback = callback;
            this.options = options;
            this.observations = 0;
        }
        observe(target) { this.target = target; this.observations++; }
        unobserve() {}
        emit(top, height, isIntersecting = true, boundsTop = 0) {
            this.callback([{
                isIntersecting, rootBounds: null,
                boundingClientRect: { top: boundsTop },
                intersectionRect: { top, height }
            }]);
        }
    }
    class SizeObserver {
        constructor(callback) { this.callback = callback; resizeObserverInstance = this; }
        observe(target) { this.target = target; }
    }
    if (intersectionObserver) window.IntersectionObserver = Observer;
    if (resizeObserver) window.ResizeObserver = SizeObserver;
    vm.runInNewContext(source, {
        window,
        document: {
            documentElement: { style: { setProperty: (name, value) => styles.set(name, value) } },
            body: { appendChild: element => children.push(element) },
            createElement: tag => ({ tag, style: {}, setAttribute() {} }),
            querySelector(selector) { assert.ok(elements.has(selector), selector); return elements.get(selector); }
        },
        IntersectionObserver: Observer,
        ResizeObserver: SizeObserver,
        requestAnimationFrame(callback) { frames.push(callback); return frames.length; },
        createUnityInstance(target, config, progress) {
            assert.equal(target, canvas);
            unityConfig = config;
            progress(1);
            return Promise.resolve({});
        },
        console
    });
    return {
        window, canvas, styles, listeners, viewportListeners, frames, writes, observer,
        resizeObserver: resizeObserverInstance, children, elements,
        get unityConfig() { return unityConfig; },
        setWidth(value) { cssWidth = value; },
        setHeight(value) { cssHeight = value; },
        flush() { frames.splice(0).forEach(callback => callback()); },
        script: children.find(element => element.tag === 'script')
    };
}

test('standalone follows visual viewport height and offset, including browser toolbars', () => {
    const env = setup({ visualViewport: { height: 520, offsetTop: 24 } });
    env.flush();
    assert.equal(env.styles.get('--viewport-top'), '24px');
    assert.equal(env.styles.get('--viewport-height'), '520px');
    assert.equal(env.canvas.height, 520);
    assert.equal(env.observer, undefined);
    env.window.visualViewport.height = 640;
    env.window.visualViewport.offsetTop = 0;
    env.viewportListeners.resize();
    env.flush();
    assert.equal(env.canvas.height, 640);
    assert.equal(env.styles.get('--viewport-top'), '0px');
});

test('cross-origin uses the visible intersection, even when visualViewport reports the full iframe', () => {
    const env = setup({ embedded: true, dpr: 3 });
    env.observer.emit(0, 520);
    assert.equal(env.styles.get('--viewport-height'), '520px');
    assert.equal(env.canvas.width, 1170);
    assert.equal(env.canvas.height, 1560);
    assert.equal(env.window.visualViewport.height, 640);
    env.observer.emit(56, 500);
    assert.equal(env.styles.get('--viewport-top'), '56px');
    assert.equal(env.canvas.height, 1500);
    env.observer.emit(0, 640);
    assert.equal(env.canvas.height, 1920);
});

test('measurement probe stays outside the resized game viewport', () => {
    const env = setup({ embedded: true });
    assert.equal(env.observer.target, env.children[0]);
    assert.equal(env.children[0].tag, 'div');
    assert.match(env.children[0].style.cssText, /position:fixed;inset:0/);
    assert.equal(env.observer.options.threshold.length, 1001);
});

test('rounds intersections inward and ignores hidden or subpixel-only intersections', () => {
    const env = setup({ embedded: true });
    env.observer.emit(40.2, 519.6);
    assert.equal(env.styles.get('--viewport-top'), '41px');
    assert.equal(env.canvas.height, 518);
    env.observer.emit(75, 520, true, 25);
    assert.equal(env.styles.get('--viewport-top'), '50px');
    assert.equal(env.canvas.height, 520);
    const before = env.writes.length;
    env.observer.emit(0, 0, false);
    env.observer.emit(0, 0);
    env.observer.emit(0.2, 0.1);
    assert.equal(env.writes.length, before);
    assert.equal(env.canvas.height, 520);
});

test('repeat measurements do not reset the WebGL drawing buffer', () => {
    const env = setup({ embedded: true });
    env.observer.emit(0, 520);
    const before = env.writes.length;
    env.observer.emit(0, 520);
    env.resizeObserver.callback();
    env.canvas.pointerdown();
    assert.equal(env.writes.length, before);
    assert.equal(env.canvas.focusOptions.preventScroll, true);
});

test('orientation, pageshow and viewport events are coalesced and refresh full intersection', () => {
    const env = setup({ embedded: true });
    env.flush();
    const before = env.observer.observations;
    env.setWidth(844);
    env.listeners.resize();
    env.listeners.orientationchange();
    env.listeners.pageshow();
    env.viewportListeners.resize();
    env.viewportListeners.scroll();
    assert.equal(env.frames.length, 1);
    env.flush();
    assert.equal(env.observer.observations, before + 1);
    env.observer.emit(0, 286);
    assert.equal(env.canvas.width, 844);
    assert.equal(env.canvas.height, 286);
});

test('ResizeObserver follows canvas CSS dimensions and preserves the buffer at zero size', () => {
    const env = setup({ embedded: true, dpr: 2 });
    assert.equal(env.resizeObserver.target, env.canvas);
    env.setWidth(320.25);
    env.setHeight(480.75);
    env.resizeObserver.callback();
    assert.equal(env.canvas.width, 641);
    assert.equal(env.canvas.height, 962);
    env.setHeight(0);
    env.resizeObserver.callback();
    assert.equal(env.canvas.height, 962);
    env.setHeight(480.75);
    env.window.devicePixelRatio = 3;
    env.listeners.resize();
    env.flush();
    assert.equal(env.canvas.width, 961);
    assert.equal(env.canvas.height, 1442);
});

test('missing observers and VisualViewport fall back to window dimensions', () => {
    const env = setup({ embedded: true, intersectionObserver: false, resizeObserver: false, visualViewport: null });
    env.flush();
    assert.equal(env.canvas.height, 640);
    env.window.innerHeight = 480;
    env.listeners.resize();
    env.flush();
    assert.equal(env.canvas.height, 480);
    assert.equal(env.styles.get('--viewport-height'), '480px');
});

test('Unity initialization keeps manual buffer sizing, loading progress, and non-scrolling focus', async () => {
    const env = setup({ embedded: true, dpr: 2 });
    env.observer.emit(32, 500);
    await env.script.onload();
    assert.equal(env.unityConfig.matchWebGLToCanvasSize, false);
    assert.equal(env.elements.get('#loading').style.display, 'none');
    assert.equal(env.elements.get('#loading-fill').style.width, '100%');
    assert.equal(env.canvas.height, 1000);
    assert.equal(env.canvas.focusOptions.preventScroll, true);
    for (const key of ['dataUrl', 'frameworkUrl', 'codeUrl']) {
        assert.ok(fs.existsSync(path.resolve(__dirname, '..', 'gaming-challenge', env.unityConfig[key])));
    }
});

test('loader errors remain visible inside the game viewport', () => {
    const env = setup();
    env.script.onerror();
    assert.equal(env.elements.get('#error').style.display, 'block');
    assert.match(env.elements.get('#error').textContent, /Nie udało się wczytać/);
});

test('canvas, loading and error overlays share one viewport without the old one-pixel crop', () => {
    assert.match(html, /<div id="game-viewport">\s*<canvas id="unity-canvas"/);
    assert.match(html, /<div id="error"><\/div>\s*<\/div>/);
    assert.match(html, /top: var\(--viewport-top\)/);
    assert.match(html, /height: var\(--viewport-height\)/);
    for (const id of ['unity-canvas', 'loading', 'error']) {
        const rules = Array.from(html.matchAll(new RegExp(`#${id}\\s*\\{([^}]+)\\}`, 'g')));
        const positioned = rules.filter(rule => /position:/.test(rule[1]));
        assert.equal(positioned.length, 1, id);
        assert.match(positioned[0][1], /position: absolute/, id);
    }
    assert.doesNotMatch(html, /calc\(100% - 1px\)/);
});
