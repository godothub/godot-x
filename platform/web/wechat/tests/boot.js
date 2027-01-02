// Execute the exported runtime and PCK using Node's CPU WebAssembly engine.
// Simulate the Mini Game APIs without a browser, third-party modules or network.
const assert = require('node:assert/strict');
const { randomFillSync } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const process = require('node:process');
const root = path.resolve(process.argv[2]);
// The debug runtime checks that the host provides a Web environment.
delete global.process;
const wasm = WebAssembly;
delete global.crypto;
delete global.TextEncoder;
delete global.TextDecoder;
global.GameGlobal = global;
global.WXWebAssembly = {
	RuntimeError: wasm.RuntimeError,
	instantiate(name, imports) {
		assert.equal(name, '/engine/godot.wasm.br');
		return wasm.instantiate(zlib.brotliDecompressSync(fs.readFileSync(path.join(root, name))), imports);
	},
};

const db = path.join(root, '../storage.json');
const store = new Map(fs.existsSync(db) ? JSON.parse(fs.readFileSync(db, 'utf8')).map(([k,v]) => [k, Uint8Array.from(v).buffer]) : []);
const manager = {
	statSync: (base) => Array.from(store, ([key, data]) => ({
		path: key.slice(base.length), stats: { size: data.byteLength, isDirectory: () => false },
	})),
	readFile({ filePath, success }) {
		success({ data: new Uint8Array(fs.readFileSync(path.join(root, filePath))).buffer });
	},
	mkdirSync() {},
	writeFileSync(name, bytes) { store.set(name, bytes); },
	readFileSync(name) { return store.get(name); },
	renameSync(src, dst) {
		store.set(dst, store.get(src));
		store.delete(src);
	},
	unlinkSync(name) { store.delete(name); },
};
let randomRequests = 0;
const userCryptoManager = {
	getRandomValues({ length, success }) {
		assert.equal(this, userCryptoManager);
		randomRequests++;
		setImmediate(() => success({ randomValues: randomFillSync(new Uint8Array(length)).buffer }));
	},
};
global.wx = {
	env: { USER_DATA_PATH: 'wxfile://usr' },
	createCanvas: () => ({}),
	getUserCryptoManager: () => userCryptoManager,
	getSystemInfoSync: () => ({
		windowWidth: 320, windowHeight: 480, screenWidth: 320, screenHeight: 480, pixelRatio: 1, language: 'en',
	}),
	getFileSystemManager: () => manager,
	onTouchStart() {},
	onTouchMove() {},
	onTouchEnd() {},
	onTouchCancel() {},
	onShow() {},
	onHide() {},
	exitMiniProgram() {
		assert(randomRequests > 0);
		const file = GameGlobal.GODOTSDK.getWxPath('user://renamed.txt');
		assert.equal(GameGlobal.GODOTSDK.getGodotPath(file), 'user://renamed.txt');
		assert.equal(Buffer.from(store.get(file)).toString(), 'Hello from Godot!');
		assert(!store.has(GameGlobal.GODOTSDK.getWxPath('user://test.txt')));
		fs.writeFileSync(db, JSON.stringify(Array.from(store, ([key, data]) => [key, Array.from(new Uint8Array(data))])));
		console.log('WX_EXIT');
		clearTimeout(timeout);
	},
};

global.requestAnimationFrame = (callback) => setTimeout(callback, 10);
global.cancelAnimationFrame = clearTimeout;
global.window = global;
global.HTMLCanvasElement = class HTMLCanvasElement { constructor() { this.style = {}; } focus() {} };
global.canvas = new HTMLCanvasElement();
global.document = { getElementsByTagName: () => [global.canvas] };
global.GODOTSDK = { audio: {} };
global.nowPolyfill = () => performance.now();
require(path.join(root, 'native-audio-config.js'));
require(path.join(root, 'native-audio-manifest.js'));
require(path.join(root, 'engine/godot.js'));
async function headless() {
	const engine = new Engine({ canvas, locale: 'en' });
	global.GODOTSDK.engine = engine;
	const pack = '/engine/empty-tips.bin';
	await Promise.all([engine.init('/engine/godot'), engine.preloadFile(pack)]);
	await engine.start({ args: ['--headless', '--main-pack', pack] });
}
const timeout = setTimeout(() => {
	console.error('Timeout waiting for the exported scene');
	process.exit(1);
}, 30000);
headless().catch((error) => {
	console.error(error);
	process.exit(1);
});
