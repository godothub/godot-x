// Run from the repository root with Node. Only mock the wx and Emscripten
// boundaries. Exercise the actual link-time overrides with the Web libraries.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const events = new Map();
const library = {};
const heap = new ArrayBuffer(256);
const sandbox = {
	GameGlobal: {},
	console,
	HEAP8: new Int8Array(heap),
	HEAP32: new Int32Array(heap),
	HEAPU32: new Uint32Array(heap),
	wx: {
		request(request) {
			events.set('request', request);
			return {
				onHeadersReceived(callback) { events.set('headers', callback); },
				onChunkReceived(callback) { events.set('chunk', callback); },
				abort() { events.set('aborted', true); },
			};
		},
		showKeyboard(options) { events.set('show', options); },
		hideKeyboard() { events.delete('show'); },
	},
};
for (const name of ['KeyboardInput', 'KeyboardConfirm', 'KeyboardComplete']) {
	sandbox.wx['on' + name] = (callback) => events.set(name, callback);
	sandbox.wx['off' + name] = (callback) => {
		assert.equal(callback, events.get(name));
		events.delete(name);
	};
}
const build = vm.createContext({ LibraryManager: { library }, autoAddDeps() {}, mergeInto: Object.assign });
vm.createContext(sandbox);
for (const name of ['js/libs/library_godot_runtime', 'js/libs/library_godot_os', 'js/libs/library_godot_display', 'js/libs/library_godot_input', 'js/libs/library_godot_javascript_singleton', 'wechat/js/library_godot_fetch', 'wechat/js/library_godot_wechat']) {
	vm.runInContext(fs.readFileSync('platform/web/' + name + '.js', 'utf8'), build);
}
// Emscripten emits library functions in the runtime scope, outside their
// original module. Re-evaluate the functions that access runtime globals.
for (const group of [library, library.$GodotFetch, library.$IDHandler, library.$GodotInput, library.$GodotDisplayVK, library.$GodotRuntime]) {
	for (const [key, fn] of Object.entries(group)) {
		if (typeof fn === 'function') {
			group[key] = vm.runInContext('(' + fn.toString() + ')', sandbox);
		}
	}
}
for (const key of Object.keys(library)) {
	if (key.startsWith('$')) {
		sandbox[key.slice(1)] = library[key];
	}
}

const { GodotRuntime, GodotFetch, GodotDisplayVK, HEAP8 } = sandbox;
for (const value of [0, 1, -1, -4294967297, 4294967297, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER]) {
	GodotRuntime.setHeapValue(16, value, 'i64');
	assert.equal(GodotRuntime.getHeapValue(16, 'i64'), value);
}
assert.equal(library.godot_js_eval(), 0);

// Match the released adapter's rectangle. In the IDE, the intro button
// previously entered the short-audio scene instead of dismissing the panel.
sandbox.GodotConfig = { canvas: { width: 1170, height: 2532 } };
const touch = { clientX: 195, clientY: 488 };
const rect = { width: 390, height: 844, left: 0, top: 0 };
assert.deepEqual(Array.from(sandbox.GodotInput.computePosition(touch, rect)), [585, 1464]);
assert.deepEqual(Array.from(sandbox.GodotInput.computePosition(touch, { ...rect, top: 20, left: 8 })), [561, 1404]);
assert.deepEqual(Array.from(sandbox.GodotInput.computePosition(touch, { ...rect, x: 1, y: 2 })), [582, 1458]);

const id = GodotFetch.create('GET', 'https://example.invalid', {});
events.get('headers')({ statusCode: 200, header: {} });
const expected = Uint8Array.from({ length: 65539 }, (_, i) => i % 251);
for (const bytes of [expected.slice(0, 1), expected.slice(1, 64103), expected.slice(64103)]) {
	events.get('chunk')({ data: bytes.buffer });
}
let read = 0;
while (read < expected.length) {
	const count = library.godot_js_fetch_read_chunk(id, 37, 129);
	assert(count > 0);
	assert.deepEqual(new Uint8Array(heap, 37, count), expected.slice(read, read + count));
	read += count;
}
// The completion callback can contain the whole response after the consumer
// has already drained the last chunk. It must not enqueue that body again.
events.get('request').success({ data: expected.buffer });
assert.equal(library.godot_js_fetch_state_get(id), 2);
assert.equal(library.godot_js_fetch_body_length_get(id), expected.length);
assert.equal(HEAP8[36], 0);
assert.equal(HEAP8[166], 0);
library.godot_js_fetch_free(id);
assert.equal(events.get('aborted'), true);

const updates = [];
GodotRuntime.allocString = (text) => text;
GodotRuntime.free = () => {};
GodotDisplayVK.init((text, cursor) => updates.push([text, cursor]));
GodotDisplayVK.show('微信', 0);
assert.equal(events.get('show').defaultValue, '微信');
const firstKeyboard = events.get('show');
const lateComplete = events.get('KeyboardComplete');
GodotDisplayVK.show('微信', 0);
assert.equal(events.get('show'), firstKeyboard);
events.get('KeyboardInput')({ value: '微信🎮' });
GodotDisplayVK.show('微信🎮', 0);
assert.equal(events.get('show'), firstKeyboard);
events.get('KeyboardConfirm')({ value: '微信🎮' });
assert.deepEqual(updates, [['微信🎮', 3]]);
assert(!events.has('KeyboardInput') && !events.has('show'));
GodotDisplayVK.show('', 1);
lateComplete({ value: 'stale' });
firstKeyboard.fail();
assert.equal(events.get('show').multiple, true);
events.get('show').fail();
assert(!events.has('KeyboardInput'));
GodotDisplayVK.show('', 1);
events.get('KeyboardComplete')({ value: '重试' });
assert.deepEqual(updates, [['微信🎮', 3], ['重试', 2]]);
assert(!events.has('KeyboardInput') && !events.has('show'));

const calls = [];
sandbox.GL = { currentContext: { GLctx: { flush: () => calls.push('flush'), commit: () => calls.push('commit') } } };
library.godot_js_wechat_present();
sandbox.GameGlobal.__godotMinigameWXGLXEnabled = true;
library.godot_js_wechat_present();
assert.deepEqual(calls, ['flush', 'commit']);
console.log('WeChat JS bridge, HTTP, keyboard and frame tests passed');
