// Loaded after the complete 4.7.0.8 SDK. The SDK owns startGame(executable,
// pack) and audio. Godot owns the module, filesystem and pack loading.
const root = globalThis;
const sdk = GameGlobal.GODOTSDK;
const wasm = GameGlobal.WXWebAssembly || root.WXWebAssembly;
if (!wasm || !sdk) {
	throw new Error('Load godot-sdk.js and WXWebAssembly before godot.js.');
}
const webAudio = sdk.audio.WEBAudio;
if (webAudio && webAudio.audioContext) {
	// The Mini Game distribution does not load external AudioWorklet scripts.
	// Use the same SDK context and script processor as the 4.7 runtime.
	const context = webAudio.audioContext;
	if (context.audioWorklet) {
		Object.defineProperty(context, 'audioWorklet', { value: undefined });
	}
	window.AudioContext = function () { return context; };
}
if (!wasm.RuntimeError) {
	// Older Mini Game base libraries do not expose WebAssembly.RuntimeError.
	root.WebAssembly = Object.create(wasm, { RuntimeError: { value: Error } });
} else {
	root.WebAssembly = wasm;
}
if (!root.performance) {
	root.performance = { now: GameGlobal.nowPolyfill };
}
if (wx.onWindowResize) {
	wx.onWindowResize(() => { GameGlobal.__godotResizePending = true; });
}
// getentropy() is synchronous, whereas the Mini Game API uses callbacks.
// Preload before WASM starts and never substitute pseudo-random data.
const reserveSize = 65536;
const webCrypto = root.crypto && typeof root.crypto.getRandomValues === 'function';
// In a Mini Game the secure RNG is on UserCryptoManager. Some other
// compatible hosts only implement the direct wx method.
const cryptoManager = !webCrypto && typeof wx.getUserCryptoManager === 'function' && wx.getUserCryptoManager();
const randomSource = cryptoManager && typeof cryptoManager.getRandomValues === 'function' ? cryptoManager : wx;
let reserve = new Uint8Array(0);
let pending = null;
function refill() {
	if (webCrypto) {
		return Promise.resolve();
	}
	if (!randomSource || typeof randomSource.getRandomValues !== 'function') {
		// Leave entropy requests unavailable on hosts without a secure source.
		return Promise.resolve();
	}
	if (!pending) {
		pending = new Promise((resolve, reject) => {
			randomSource.getRandomValues({
				length: reserveSize,
				success(result) {
					if (!result || !result.randomValues || result.randomValues.byteLength !== reserveSize) {
						reject(new Error('Invalid WeChat random buffer.'));
						return;
					}
					reserve.fill(0);
					reserve = new Uint8Array(result.randomValues);
					resolve();
				},
				fail: reject,
			});
		}).finally(() => { pending = null; });
	}
	return pending;
}

function fillRandom(view) {
	if (!randomSource || typeof randomSource.getRandomValues !== 'function') {
		return 58; // WASI ENOTSUP.
	}
	if (view.length > reserve.length) {
		refill().catch(console.error);
		return 6; // WASI EAGAIN.
	}
	view.set(reserve.subarray(0, view.length));
	reserve.fill(0, 0, view.length);
	reserve = reserve.subarray(view.length);
	if (reserve.length < reserveSize / 4) {
		refill().catch(console.error);
	}
	return 0;
}

sdk.fillRandom = fillRandom;
const preloader = new Preloader();
preloader.loadPromise = function (path) {
	return new Promise((resolve, reject) => {
		wx.getFileSystemManager().readFile({
			filePath: path,
			success: (file) => resolve(file.data),
			fail: reject,
		});
	});
};

// The 4.7 SDK calls its success path even if wx.loadSubpackage failed,
// and never notifies the game when reading the requested file rejects.
// Preserve load_pack(name, path, progress, done) and the published SDK on
// disk. Resolve each request separately, without draining the engine's
// shared preloader queue. GDScript starts awaiting after this call returns,
// so even a synchronous failure must be delivered asynchronously.
sdk.load_pack = function (name, path, progress, done) {
	const loaded = new Promise((resolve, reject) => {
		const task = wx.loadSubpackage({ name, success: resolve, fail: reject });
		if (task && task.onProgressUpdate && progress) {
			task.onProgressUpdate(progress);
		}
	});
	loaded.then(() => preloader.loadPromise(path)).then((data) => {
		if (!data || !data.byteLength) {
			throw new Error('Empty subpackage file: ' + path);
		}
		sdk.copy_to_fs(path, data);
	}).then(() => {
		if (progress) { progress(100); }
		if (done) { done(); }
	}, (error) => {
		const detail = error && (error.errMsg || error.message) || String(error);
		const message = 'Failed to load ' + name + ' (' + path + '): ' + detail;
		if (done) {
			done(message);
		} else {
			console.error(message);
		}
	});
};

let executable = '';
class Engine {
	constructor(options = {}) {
		this.config = new InternalConfig(Object.assign({
			canvas: GameGlobal.canvas,
			experimentalVK: true,
			godotPoolSize: 0,
			onExit: () => wx.exitMiniProgram({}),
		}, options));
		this.preloader = preloader;
		this.rtenv = null;
		this.initializing = null;
	}

	static load(path) {
		executable = path;
		return refill();
	}

	static unload() {
		executable = '';
	}

	init(path = executable) {
		if (this.initializing) {
			return this.initializing;
		}
		this.initializing = Engine.load(path).then(() => new Promise((resolve, reject) => {
			const options = this.config.getModuleConfig(path, null);
			options.thisProgram = path;
			options.onAbort = reject;
			options.instantiateWasm = (imports, receive) => {
				wasm.instantiate(path + '.wasm.br', imports)
					.then((result) => receive(result.instance, result.module))
					.catch(reject);
				return {};
			};
			Godot(options).then(resolve, reject);
		})).then(async (instance) => {
			const error = await instance.initFS(this.config.persistentPaths);
			if (error) {
				throw error;
			}
			this.rtenv = instance;
			if (this.config.unloadAfterInit) {
				Engine.unload();
			}
		});
		return this.initializing;
	}

	preloadFile(file, path) {
		return this.preloader.preload(file, path);
	}

	async start(override) {
		this.config.update(override);
		await this.init();
		const config = this.config.getGodotConfig(() => { this.rtenv = null; });
		this.rtenv.initConfig(config);
		for (const file of this.preloader.preloadedFiles) {
			this.copyToFS(file.path, file.buffer);
		}
		this.preloader.preloadedFiles.length = 0;
		this.rtenv.callMain(this.config.args);
	}

	async startGame(override) {
		this.config.update(override);
		const pack = this.config.mainPack || this.config.executable + '.pck';
		await Promise.all([this.init(this.config.executable), this.preloadFile(pack)]);
		return this.start({ args: ['--main-pack', pack, ...this.config.args] });
	}

	copyToFS(path, data) {
		this.rtenv.copyToFS(path, data);
	}

	requestQuit() {
		if (this.rtenv) {
			this.rtenv.request_quit();
		}
	}

	addDebuggerSession(port) {
		if (this.rtenv) {
			this.rtenv.add_debugger_session(port);
		}
	}

	installServiceWorker() {
		return Promise.resolve();
	}
}

// Testing support by allocating another WebGL context can break the first
// canvas on WeChat. The loader already chose and created the only context.
Features.isWebGLAvailable = () => true;
Features.isFetchAvailable = () => typeof wx.request === 'function';
Object.assign(Engine, Features);
Engine.prototype.load = Engine.load;
Engine.prototype.unload = Engine.unload;
GameGlobal.Engine = window.Engine = root.Engine = Engine;
