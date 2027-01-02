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

const store = new Map();
const manager = {
	statSync: () => [],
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
global.wx = {
	env: { USER_DATA_PATH: 'wxfile://usr' },
	createCanvas: () => ({}),
	getRandomValues({ length, success }) {
		success({ randomValues: randomFillSync(new Uint8Array(length)).buffer });
	},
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
		const file = GameGlobal.GODOTSDK.getWxPath('user://renamed.txt');
		assert.equal(GameGlobal.GODOTSDK.getGodotPath(file), 'user://renamed.txt');
		assert.equal(Buffer.from(store.get(file)).toString(), 'Hello from Godot!');
		assert(!store.has(GameGlobal.GODOTSDK.getWxPath('user://test.txt')));
		console.log('WX_EXIT');
		clearTimeout(timeout);
	},
};

global.requestAnimationFrame = (callback) => setTimeout(callback, 10);
global.cancelAnimationFrame = clearTimeout;
require(path.join(root, 'weapp-adapter'));
require(path.join(root, 'godot-sdk'));
const factory = require(path.join(root, 'engine/godot.js'));
async function headless(options) {
	const engine = await factory(options);
	const call = engine.callMain;
	engine.callMain = (args) => call(['--headless', ...args]);
	return engine;
}
const timeout = setTimeout(() => {
	console.error('Timeout waiting for the exported scene');
	process.exit(1);
}, 30000);
GameGlobal.GODOTSDK.startGame(headless, '/engine/godot', '/engine/demo-pck.bin').catch((error) => {
	console.error(error);
	process.exit(1);
});
