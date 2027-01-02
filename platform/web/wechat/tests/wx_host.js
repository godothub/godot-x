// Real adapter, SDK, loader, Engine glue, WebGL, WASM and project files.
// Only Mini Game host services and the device audio sink are simulated.
const nativeWasm = window.WebAssembly;
const nativeAudio = window.AudioContext;
const nativeImage = window.Image;
const createElement = document.createElement.bind(document);
const append = document.body.appendChild.bind(document.body);
const files = new Map();
const storage = new Map();
const cache = {};
function load(name) {
	if (cache[name]) return cache[name];
	const module = { exports: {} };
	const parent = name.includes('/') ? name.slice(0, name.lastIndexOf('/') + 1) : '';
	modules[name](module, module.exports, (id) => load(parent + id.replace(/^\.\//, '').replace(/\.js$/, '')));
	return cache[name] = module.exports;
}

const manager = {
	statSync(path, recursive) {
		if (recursive) return [];
		if (!files.has(path)) throw new Error('ENOENT');
		return { isDirectory: () => false, size: files.get(path).byteLength };
	},
	readFile({ filePath, success, complete, fail }) {
		const data = files.get(filePath) || window.payloads[filePath.replace(/^\//, '')];
		const result = data ? { data, errMsg: 'readFile:ok' } : { errMsg: 'readFile:fail ' + filePath };
		if (data) success?.(result);
		else fail?.(result);
		complete?.(result);
	},
	rmdir(o) { o.success?.({}); }, mkdir(o) { o.success?.({}); }, mkdirSync() {}, readdirSync() { return []; },
	readFileSync(path) { return files.get(path); },
	writeFileSync(path, bytes) { files.set(path, bytes); },
	renameSync(src, dst) { files.set(dst, files.get(src)); files.delete(src); },
	unlinkSync(path) { files.delete(path); },
};
window.global = window.GameGlobal = window;
window.__godotXAudit = true;
window.WXWebAssembly = Object.create(nativeWasm, {
	instantiateStreaming: { value: undefined },
	instantiate: { value(name, imports) {
		console.log('WASM', name);
		return nativeWasm.instantiate(window.payloads[name.replace(/^\//, '')], imports);
	} },
});
const noop = () => {};
function createWebAudioContext() {
	const context = new nativeAudio();
	const create = context.createBufferSource.bind(context);
	context.createBufferSource = () => {
		const node = create();
		const start = node.start.bind(node);
		node.start = (...args) => {
			const result = start(...args);
			const buffer = node.buffer;
			if (buffer && buffer.duration < 3) {
				console.log('WX_SHORT_SAMPLE', buffer.sampleRate, buffer.length, buffer.numberOfChannels);
			}
			return result;
		};
		return node;
	};
	return context;
}
const info = { platform: 'devtools', windowWidth: 480, windowHeight: 800, screenWidth: 480, screenHeight: 800, pixelRatio: 1, language: 'zh_CN', system: 'iOS 16.0', version: '8.0.50', SDKVersion: '3.7.7' };
let primary = true;
let updateReady;
window.wx = {
	env: { USER_DATA_PATH: 'wxfile://usr', isSupportEmscriptenGLX: false },
	createCanvas() {
		const canvas = createElement('canvas');
		if (primary) { append(canvas); primary = false; }
		return canvas;
	},
	createImage: () => new nativeImage(),
	createInnerAudioContext() {
		const callbacks = {};
		const inner = { paused: true, currentTime: 0, duration: 157, volume: 1,
			play() { console.log('WX_NATIVE_PLAY', this.src); this.paused = false; callbacks.Play?.(); },
			pause() { this.paused = true; callbacks.Pause?.(); },
			stop() { this.paused = true; callbacks.Stop?.(); },
			destroy: noop, seek(pos) { this.currentTime = pos; },
		};
		for (const event of ['Play', 'Pause', 'Stop', 'Seeking', 'Seeked', 'Ended', 'Canplay', 'TimeUpdate', 'Waiting', 'Error']) {
			inner['on' + event] = fn => { callbacks[event] = fn; };
			inner['off' + event] = () => { delete callbacks[event]; };
		}
		return inner;
	},
	getSystemInfoSync: () => info, getWindowInfo: () => info,
	getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
	getStorageInfoSync: () => ({ keys: Array.from(storage.keys()) }),
	setStorageSync: (k, v) => storage.set(k, v), getStorageSync: k => storage.get(k),
	clearStorageSync: () => storage.clear(), removeStorageSync: k => storage.delete(k),
	getOpenDataContext: noop, createWebAudioContext,
	onTouchStart: noop, onTouchMove: noop, onTouchEnd: noop, onTouchCancel: noop, onHide: noop, onShow: noop,
	onAppShow: noop, onAppHide: noop, onWindowResize: noop,
	onAudioInterruptionBegin: noop, onAudioInterruptionEnd: noop,
	getFileSystemManager: () => manager,
	getUpdateManager: () => ({
		onCheckForUpdate: noop, onUpdateReady(fn) { updateReady = fn; },
		onUpdateFailed: noop, applyUpdate: () => console.log('WX_UPDATE_CONFIRMED'),
	}),
	showModal(o) { o.success({ confirm: true }); },
	loadSubpackage(o) {
		console.log('WX_PACKAGE', o.name);
		setTimeout(() => {
			if (o.name === 'engine') load('engine/game');
			o.success?.({ errMsg: 'loadSubpackage:ok' });
			o.complete?.({ errMsg: 'loadSubpackage:ok' });
		}, 10);
		return { onProgressUpdate(fn) { fn({ progress: 100 }); } };
	},
	exitMiniProgram: () => console.log('WX_EXIT'),
};
load('game');
document.documentElement.style ??= {};
updateReady();
