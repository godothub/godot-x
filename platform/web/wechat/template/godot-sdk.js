(function (global) {
	const root = global;
	const windowObject = root.window || root;
	const gameGlobal = root.GameGlobal || (root.GameGlobal = {});
	const wxApi = root.wx;

	const nowStart = Date.now();
	function nowPolyfill() {
		return Date.now() - nowStart;
	}

	root.nowPolyfill = nowPolyfill;
	windowObject.nowPolyfill = nowPolyfill;
	gameGlobal.nowPolyfill = nowPolyfill;

	const fsUtils = {
		localFetch(filePath) {
			return new Promise(function (resolve, reject) {
				if (!wxApi || !wxApi.getFileSystemManager) {
					reject(new Error("wx.getFileSystemManager is not available"));
					return;
				}

				wxApi.getFileSystemManager().readFile({
					filePath: filePath,
					success: function (res) {
						resolve(res.data);
					},
					fail: function (err) {
						reject(new Error(err && err.errMsg ? err.errMsg : "readFile failed"));
					},
				});
			});
		},

		loadSubpackage(name, onProgress, onComplete) {
			if (!wxApi || typeof wxApi.loadSubpackage !== "function") {
				const error = new Error("wx.loadSubpackage is not available");
				if (typeof onComplete === "function") {
					onComplete(error);
				}
				return null;
			}

			const task = wxApi.loadSubpackage({
				name: name,
				success: function () {
					if (typeof onComplete === "function") {
						onComplete(null);
					}
				},
				fail: function (res) {
					const message = res && res.errMsg ? res.errMsg : "loadSubpackage failed";
					if (typeof onComplete === "function") {
						onComplete(new Error(message));
					}
				},
			});

			if (task && typeof onProgress === "function" && typeof task.onProgressUpdate === "function") {
				task.onProgressUpdate(onProgress);
			}

			return task;
		},
	};

	root.fsUtils = fsUtils;
	windowObject.fsUtils = fsUtils;
	gameGlobal.fsUtils = fsUtils;

	const globalAdapter = root.__globalAdapter || {};
	root.__globalAdapter = globalAdapter;
	windowObject.__globalAdapter = globalAdapter;

	[
		"showKeyboard",
		"hideKeyboard",
		"updateKeyboard",
		"onKeyboardInput",
		"onKeyboardConfirm",
		"onKeyboardComplete",
		"offKeyboardInput",
		"offKeyboardConfirm",
		"offKeyboardComplete",
	].forEach(function (method) {
		if (wxApi && typeof wxApi[method] === "function") {
			globalAdapter[method] = wxApi[method].bind(wxApi);
		} else if (typeof globalAdapter[method] !== "function") {
			globalAdapter[method] = function () {};
		}
	});

	const WEBAudio = {
		audioContext: null,
	};

	function initAudio() {
		if (WEBAudio.audioContext || !wxApi || typeof wxApi.createWebAudioContext !== "function") {
			return WEBAudio.audioContext;
		}

		WEBAudio.audioContext = wxApi.createWebAudioContext();

		if (typeof wxApi.onHide === "function") {
			wxApi.onHide(function () {
				if (WEBAudio.audioContext && typeof WEBAudio.audioContext.suspend === "function") {
					WEBAudio.audioContext.suspend();
				}
			});
		}

		if (typeof wxApi.onShow === "function") {
			wxApi.onShow(function () {
				if (WEBAudio.audioContext && typeof WEBAudio.audioContext.resume === "function") {
					WEBAudio.audioContext.resume();
				}
			});
		}

		return WEBAudio.audioContext;
	}

	const audio = {
		WEBAudio: WEBAudio,
		init: initAudio,
	};

	if (initAudio()) {
		windowObject.AudioContext = function () {
			return WEBAudio.audioContext;
		};
	}

	// getentropy() is synchronous, whereas the Mini Game API uses callbacks.
	// Preload before WASM starts and never substitute pseudo-random data.
	let reserve = new Uint8Array(0);
	let pending = null;
	function refill() {
		if (root.crypto && root.crypto.getRandomValues) {
			return Promise.resolve();
		}
		if (!wxApi.getRandomValues) {
			// Leave entropy requests unavailable on hosts without a secure source.
			return Promise.resolve();
		}
		if (!pending) {
			pending = new Promise((resolve, reject) => {
				wxApi.getRandomValues({
					length: 65536,
					success(result) {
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
		if (!wxApi.getRandomValues) {
			return 58; // WASI ENOTSUP.
		}
		if (view.length > reserve.length) {
			return 6; // WASI EAGAIN.
		}
		view.set(reserve.subarray(0, view.length));
		reserve.fill(0, 0, view.length);
		reserve = reserve.subarray(view.length);
		if (reserve.length < 16384) {
			refill().catch(console.error);
		}
		return 0;
	}

	// WXWebAssembly loads a packaged path directly. Fetch only the PCK into JS memory.
	async function startGame(Godot, executable, pack) {
		const loader = gameGlobal.godotLoader;
		const wasm = gameGlobal.WXWebAssembly || root.WXWebAssembly;
		if (!wasm) {
			throw new Error("WXWebAssembly is unavailable");
		}
		if (loader) {
			loader.currentText = loader.config.textConfig.compilingText;
		}

		await refill();
		const runtime = new Promise((resolve, reject) => {
			Godot({
				thisProgram: executable,
				locateFile: (name) => "/engine/" + name,
				instantiateWasm(imports, receive) {
					wasm.instantiate(executable + ".wasm.br", imports)
						.then((result) => receive(result.instance, result.module))
						.catch(reject);
					return {};
				},
				onAbort: reject,
			}).then(resolve, reject);
		});
		const [engine, data] = await Promise.all([runtime, fsUtils.localFetch(pack)]);
		const fsError = await engine.initFS(["/userfs"]);
		if (fsError) {
			throw fsError;
		}
		GODOTSDK.engine = { rtenv: engine };
		const info = wxApi.getAppBaseInfo ? wxApi.getAppBaseInfo() : wxApi.getSystemInfoSync();
		engine.initConfig({
			pid: 0,
			canvas: gameGlobal.canvas,
			canvasResizePolicy: 2,
			virtualKeyboard: true,
			godotPoolSize: 0,
			locale: (info.language || "en").replace("-", "_"),
			onExit: () => wxApi.exitMiniProgram({}),
		});
		engine.copyToFS(pack, data);
		if (loader) {
			loader.cleanup();
		}
		engine.callMain(["--main-pack", pack]);
	}

	const GODOTSDK = gameGlobal.GODOTSDK || {};
	GODOTSDK.audio = audio;
	GODOTSDK.fillRandom = fillRandom;
	GODOTSDK.startGame = startGame;
	GODOTSDK.copy_to_fs = function (path, buffer) {
		const engine = GODOTSDK.engine;
		if (!engine || !engine.rtenv || typeof engine.rtenv.copyToFS !== "function") {
			throw new Error("GODOTSDK.engine.rtenv.copyToFS is not available");
		}
		engine.rtenv.copyToFS(path, buffer);
	};
	GODOTSDK.load_pack = function (subpackage, pck, progressCall, onTaskDone) {
		fsUtils.loadSubpackage(subpackage, progressCall, function (error) {
			if (error) {
				if (typeof onTaskDone === "function") {
					onTaskDone(error);
				}
				return;
			}

			const engine = GODOTSDK.engine;
			if (!engine) {
				if (typeof onTaskDone === "function") {
					onTaskDone(new Error("GODOTSDK.engine is not available"));
				}
				return;
			}

			fsUtils.localFetch(pck).then(function (buffer) {
				engine.rtenv.copyToFS(pck, buffer);

				if (typeof progressCall === "function") {
					progressCall(100);
				}
				if (typeof onTaskDone === "function") {
					onTaskDone(null);
				}
			}).catch(function (loadError) {
				if (typeof onTaskDone === "function") {
					onTaskDone(loadError);
				}
			});
		});
	};
	gameGlobal.GODOTSDK = GODOTSDK;

	if (gameGlobal.WXWebAssembly || root.WXWebAssembly) {
		gameGlobal.WXWebAssembly = gameGlobal.WXWebAssembly || root.WXWebAssembly;
		root.WebAssembly = gameGlobal.WXWebAssembly;
		windowObject.WebAssembly = gameGlobal.WXWebAssembly;
		gameGlobal.WebAssembly = gameGlobal.WXWebAssembly;
		gameGlobal.CCWebAssembly = gameGlobal.WXWebAssembly;
	}
})(typeof globalThis !== "undefined" ? globalThis : this);
