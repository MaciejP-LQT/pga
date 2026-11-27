const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const scripts = path.join(__dirname, '..', 'assets', 'js');

function setup() {
    const elements = new Map();
    const hooks = new Map();
    const storage = new Map();
    const requests = [];
    const errors = [];
    const painted = [];
    let responsePrize;
    function element(id) {
        if (!elements.has(id)) {
            const classes = new Set(['hidden']);
            elements.set(id, {
                textContent: '',
                style: { setProperty() {} },
                classList: {
                    contains: name => classes.has(name),
                    remove: name => classes.delete(name),
                    toggle(name, force) {
                        if (force) classes.add(name); else classes.delete(name);
                    }
                }
            });
        }
        return elements.get(id);
    }
    const drawing = Object.fromEntries([
        'fillRect', 'beginPath', 'moveTo', 'lineTo', 'arcTo', 'arc',
        'closePath', 'fill', 'stroke', 'setLineDash', 'fillText', 'roundRect'
    ].map(name => [name, () => {}]));
    drawing.fillText = (text, x, y) => painted.push({ text, x, y, font: drawing.font, color: drawing.fillStyle });
    drawing.createLinearGradient = () => ({ addColorStop() {} });
    drawing.measureText = text => ({ width: text.length * 10 });
    const window = {};
    const context = vm.createContext({
        window,
        location: { search: '?hideDownload=1' },
        URLSearchParams,
        AbortController,
        setTimeout,
        clearTimeout,
        localStorage: {
            getItem: key => storage.get(key) || null,
            setItem: (key, value) => storage.set(key, value)
        },
        async fetch(url, options) {
            const request = JSON.parse(options.body);
            requests.push(request.eventName);
            let data;
            switch (request.eventName) {
                case 'GameStart': data = { uid: 'test-session', data: { token: 'test-token' } }; break;
                case 'GameEnd': data = { data: { codeEligible: true } }; break;
                case 'GameCodeIssue': data = { data: responsePrize }; break;
                default: assert.fail('Unexpected request: ' + request.eventName);
            }
            return { ok: true, status: 200, text: async () => JSON.stringify(data) };
        },
        Screens: {
            on: (id, handlers) => hooks.set(id, handlers),
            watchIdle() {},
            back() { assert.fail('Unexpected navigation away from the prize screen'); }
        },
        document: {
            getElementById: element,
            createElement(tag) {
                assert.equal(tag, 'canvas');
                return { getContext: () => drawing, toBlob: callback => callback(null) };
            }
        },
        Image: class {
            set src(value) { this.onerror(); }
        },
        console: { info() {}, warn() {}, error: (...args) => errors.push(args) }
    });
    for (const [file, name] of [['config.js', 'CONFIG'], ['texts.js', 'T'], ['api.js', 'Api'], ['flow.js', 'Flow']]) {
        vm.runInContext(fs.readFileSync(path.join(scripts, file), 'utf8'), context);
        context[name] = window[name];
    }
    context.CONFIG.API_ENABLED = true;
    return {
        element, storage, requests, painted, api: window.Api,
        async claim(validToText) {
            responsePrize = { code: 'TEST-CODE', typeName: 'START', validToText };
            assert.equal((await window.Api.startSession()).ok, true);
            assert.equal((await window.Api.endGame(100, 1000, [])).ok, true);
            const result = await window.Api.claimPrize();
            assert.equal(result.ok, true);
            return result.prize;
        },
        async enter(prize) {
            painted.length = 0;
            hooks.get('prize').enter(prize ? { prize } : {});
            await new Promise(setImmediate);
            assert.deepEqual(errors, []);
        }
    };
}

test('the API date is displayed on screen and in the image, persisted and reused with the cached code', async () => {
    const env = setup();
    const prize = await env.claim('22.10.2026');
    assert.equal(prize.validToText, '22.10.2026');
    assert.equal(JSON.parse(env.storage.get('snake.session')).prize.validToText, '22.10.2026');
    await env.enter(prize);
    assert.equal(env.element('prize-code').textContent, 'TEST-CODE');
    assert.equal(env.element('prize-validity').textContent, 'Ważny do dnia: 22.10.2026');
    assert.equal(env.element('prize-validity').classList.contains('hidden'), false);
    assert.equal(env.element('btn-download').classList.contains('hidden'), true);
    const validity = env.painted.at(-1);
    assert.equal(validity.text, env.element('prize-validity').textContent);
    assert.equal(validity.x, 540);
    assert.equal(validity.font, '400 26px Inter, system-ui, sans-serif');
    assert.equal(validity.color, '#98a0d0');
    const cached = await env.api.claimPrize();
    assert.equal(cached.cached, true);
    assert.equal(cached.prize, prize);
    env.element('prize-validity').textContent = '';
    await env.enter();
    assert.equal(env.element('prize-validity').textContent, 'Ważny do dnia: 22.10.2026');
    assert.equal(env.painted.at(-1).text, env.element('prize-validity').textContent);
    assert.deepEqual(env.requests, ['GameStart', 'GameEnd', 'GameCodeIssue']);
});

test('the usage note appears between the hint and date and wraps in the validity font', async () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    assert.match(html, /id="prize-hint"><\/p>\s*<p class="prize-usage" data-t="prize.usage"><\/p>\s*<p id="prize-validity"/);

    const env = setup();
    await env.enter(await env.claim('22.10.2026'));
    const hint = env.painted.find(item => item.text === 'Wykorzystaj ten kod w GameON.');
    const validity = env.painted.at(-1);
    const usageLines = env.painted.slice(env.painted.indexOf(hint) + 1, -1);
    assert.ok(hint && usageLines.length > 1);
    assert.equal(usageLines.map(line => line.text).join(' '),
        'Możesz wykorzystać tylko jeden kod od poniedziałku do niedzieli. ' +
        'Wybierz kod o najwyższej zdobytej wartości. ' +
        'Po użyciu kodu nie możesz wymienić go na wyższy w tym samym tygodniu.');
    assert.ok(usageLines.every(line => line.font === validity.font && line.color === validity.color));
    assert.equal(usageLines[0].y - hint.y, 70);
    assert.ok(usageLines.every(line => line.y > hint.y && line.y < validity.y));
});

for (const value of [undefined, null, '', '   ', 123, {}]) {
    test(`an absent or invalid date clears the previous prize footer: ${JSON.stringify(value)}`, async () => {
        const env = setup();
        await env.enter(await env.claim('22.10.2026'));
        await env.enter(await env.claim(value));
        assert.equal(env.element('prize-code').textContent, 'TEST-CODE');
        assert.equal(env.element('prize-validity').textContent, '');
        assert.equal(env.element('prize-validity').classList.contains('hidden'), true);
        assert.equal(env.painted.some(item => item.text.startsWith('Ważny do dnia:')), false);
        assert.match(env.painted.at(-1).text, /w tym samym tygodniu\.$/);
    });
}

test('a new prize replaces the date without parsing or reformatting the API text', async () => {
    const env = setup();
    await env.enter(await env.claim('22.10.2026'));
    await env.enter(await env.claim('  23.10.2026  '));
    assert.equal(env.element('prize-validity').textContent, 'Ważny do dnia: 23.10.2026');
    assert.equal(env.element('prize-validity').classList.contains('hidden'), false);
    assert.deepEqual(env.painted.filter(item => item.text.startsWith('Ważny do dnia:')).map(item => item.text),
        ['Ważny do dnia: 23.10.2026']);
});
