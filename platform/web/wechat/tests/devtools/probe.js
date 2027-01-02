// Local acceptance probe for the empty-tips fixture, never included in the export template.
// It records real calls and callbacks, preserving return values and using the game's own canvas.
(function () {
	if (!wx.getDeviceInfo || wx.getDeviceInfo().platform !== 'devtools') { return; }
	const start = Date.now();
	const addr = 'RECEIVER_URL/' + start + '/';
	let sequence = 0;
	let pending = [];
	let timer = null;
	const output = console.log.bind(console);
	function post(path, data) {
		wx.request({
			url: addr + path, method: 'POST', data,
			header: { 'content-type': 'text/plain' },
			success(r) { if (r.statusCode !== 200) { output('[WX audit]', path, r.statusCode); } },
			fail(e) { output('[WX audit]', path, e.errMsg); },
		});
	}
	function flush() {
		const events = pending;
		pending = [];
		timer = null;
		if (events.length) { post('events', JSON.stringify(events)); }
	}
	function record(type, info) {
		if (sequence >= 1800) { return; }
		pending.push(Object.assign({ i: ++sequence, t: Date.now() - start, type }, info || {}));
		if (pending.length === 100) { clearTimeout(timer); flush(); }
		if (!timer) { timer = setTimeout(flush, 175); }
	}
	function monitor(obj, name, call) {
		const fn = obj && obj[name];
		if (typeof fn !== 'function') { record('missing', { name }); return; }
		try {
			const wrap = function () { return call.call(this, fn, Array.from(arguments)); };
			obj[name] = wrap;
			if (obj[name] === fn) { record('immutable', { name }); }
		} catch (e) { record('wrapError', { name, detail: String(e).slice(0, 80) }); }
	}
	const base = wx.getAppBaseInfo ? wx.getAppBaseInfo() : wx.getSystemInfoSync();
	const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
	const device = wx.getDeviceInfo();
	const capabilities = {
		platform: device.platform, model: device.model, sdk: base.SDKVersion,
		width: info.windowWidth, height: info.windowHeight, dpr: info.pixelRatio,
		rng: typeof wx.getRandomValues, manager: typeof wx.getUserCryptoManager,
	};
	output('WX_AUDIT', JSON.stringify(capabilities));
	record('host', capabilities);
	if (typeof wx.getUserCryptoManager === 'function') {
		monitor(wx, 'getUserCryptoManager', function (fn, args) {
			const manager = fn.apply(this, args);
			record('wx.cryptoManager', { rng: manager && typeof manager.getRandomValues });
			return manager;
		});
	}
	let count = 0;
	let first = 0;
	let playing = false;
	let scene = 0;
	const requested = new Map();
	let lastTouch = 0;
	function mark(name, offset) { requested.set(count + offset, name); }
	function capture(name, canvas) {
		const stamp = Date.now() - start;
		try {
			const data = canvas.toDataURL('image/png').split(',')[1];
			record('capture', { name, stamp, count, w: canvas.width, h: canvas.height, size: data.length });
			setTimeout(() => post(name + '.png', data), 1);
		} catch (error) { record('captureError', { name, detail: String(error).slice(0, 100) }); }
	}
	function traceFrames() {
		const loader = GameGlobal.godotLoader;
		if (!loader || !loader.gl) { record('noGL'); return; }
		const gl = loader.gl;
		const canvas = GameGlobal.canvas;
		record('surface', { width: canvas.width, height: canvas.height, glx: !!GameGlobal.__godotMinigameWXGLXEnabled,
			download: loader.progress, rect: canvas.getBoundingClientRect(), version: gl.getParameter(gl.VERSION) });
		monitor(gl, 'flush', function (fn, args) {
			const result = fn.apply(this, args);
			if (playing) {
				count++;
				if (count === 1 || count === 2 || count === 30 || count === 60 || count === 120 || count === 300) {
					record('frame', { count });
				}
				if (count === 1) { first = Date.now() - start; }
				if (requested.has(count)) { capture(requested.get(count), canvas); requested.delete(count); }
			}
			return result;
		});
	}
	for (const method of ['log', 'warn', 'error']) {
		monitor(console, method, function (fn, args) {
			const value = fn.apply(this, args);
			const text = args.filter((x) => typeof x === 'string' || typeof x === 'number').join(' ').slice(0, 390)
				.replace(/wx[a-f0-9]{16}/gi, '[id]').replace(/https?:\/\/[^\s]+/g, '[url]');
			if (/^(Godot Engine|WeChat GLX|OpenGL|Build configuration|engine init|Engine has started|fs util|PARITY_|播放|暂停|效果音|开始加载|分包|Load Subpackage failed|当前为|---load|load data|\[(FS测试|SubpackRuntime|ShortAudioRegression))/.test(text)
				|| method === 'error' || /ERROR:|SCRIPT ERROR/.test(text)) {
				record(method, { text: text.replace(/^load data.*/, 'load data'), count });
			}
			// Restrict network and persistence diagnostics to the demo's
			// numeric status codes and counter. Never retain bodies or headers.
			const response = /^(Result|Response Code):\s*(\d+)\s*$/.exec(text);
			if (response) {
				record(response[1] === 'Result' ? 'http.result' : 'http.status', { value: Number(response[2]) });
			}
			const saved = /^load data.*?"counter"\s*:\s*(\d+)/.exec(text);
			if (saved) { record('save.counter', { value: Number(saved[1]) }); }
			if (text === 'engine init') { traceFrames(); }
			if (/^Engine has started/.test(text)) { playing = true; mark('first', 1); mark('main', 12); }
			if (/PARITY_SECOND_SCENE/.test(text)) { scene++; mark('second', 4); mark('rotation', 22); }
			if (/写入文本读取完成|数据流转换完成/.test(text)) { mark(/数据流/.test(text) ? 'images' : 'text', 4); }
			if (/ShortAudioRegression/.test(text) && (!/播放器池/.test(text) || /8\/8/.test(text))) { mark('short' + lastTouch, 3); }
			return value;
		});
	}
	wx.onError((msg) => record('uncaught', { text: String(msg).split('\n')[0].slice(0, 180).replace(/wx[a-f0-9]{16}/gi, '[id]') }));
	if (wx.onUnhandledRejection) {
		wx.onUnhandledRejection(() => record('unhandledRejection'));
	}
	wx.onTouchStart((evt) => {
		const p = evt.changedTouches[0];
		record('touch', { number: ++lastTouch, x: p.clientX, y: p.clientY, count, first, scene });
		if (p.clientY > 470 && p.clientY < 505 && p.clientX > 150 && p.clientX < 236) { mark('dismissed', 10); }
	});
	wx.onTouchEnd((evt) => {
		const p = evt.changedTouches[0];
		if (p) { record('release', { number: lastTouch, x: p.clientX, y: p.clientY, count }); }
	});
	if (wx.onKeyboardInput) {
		wx.onKeyboardInput((event) => {
			record('keyboard.input', { length: event.value.length, expected: event.value === 'Godot47测试' });
			mark('keyboard', 8);
		});
	}
	if (wx.onKeyboardComplete) {
		wx.onKeyboardComplete((event) => record('keyboard.complete', { length: event.value.length, expected: event.value === 'Godot47测试' }));
	}
	if (wx.showKeyboard) {
		monitor(wx, 'showKeyboard', function (fn, args) {
			record('keyboard.show');
			return fn.apply(this, args);
		});
	}
	if (wx.hideKeyboard) {
		monitor(wx, 'hideKeyboard', function (fn, args) {
			record('keyboard.hide');
			return fn.apply(this, args);
		});
	}
	wx.onShow(() => record('show', { count }));
	wx.onHide(() => record('hide', { count }));
	if (wx.onAudioInterruptionBegin) { wx.onAudioInterruptionBegin(() => record('interruption.begin', { count })); }
	if (wx.onAudioInterruptionEnd) { wx.onAudioInterruptionEnd(() => record('interruption.end', { count })); }
	if (wx.onWindowResize) {
		wx.onWindowResize((size) => record('resize', { count, width: size.windowWidth, height: size.windowHeight }));
	}
	monitor(wx, 'loadSubpackage', function (fn, args) {
		const target = Object.assign({}, args[0]);
		const name = target.name;
		record('package', { name, count });
		for (const result of ['success', 'fail']) {
			const cb = target[result];
			target[result] = function () {
				record('package.' + result, { name, count });
				if (cb) { return cb.apply(this, arguments); }
			};
		}
		const task = fn.call(this, target);
		if (task && task.onProgressUpdate) {
			let last = -1;
			task.onProgressUpdate((p) => {
				const step = Math.floor(p.progress / 25);
				if (step !== last) { record('progress', { name, progress: p.progress }); last = step; }
			});
		}
		return task;
	});
	let next = 0;
	monitor(wx, 'createInnerAudioContext', function (fn, args) {
		const ctx = fn.apply(this, args);
		const id = ++next;
		record('inner.created', { id });
		let tick = 0;
		let active = false;
		let sample = null;
		const data = () => ({ id, time: ctx.currentTime, duration: ctx.duration, volume: ctx.volume, paused: ctx.paused, loop: ctx.loop });
		monitor(ctx, 'play', function (play, params) {
			const file = String(ctx.src).split('/').pop().slice(-72);
			record('inner.play', Object.assign(data(), { file }));
			active = true;
			tick = 0;
			// The SDK resets listeners on checkout of a pooled context. Observe
			// once it has installed its own handlers and immediately before play.
			for (const ev of ['Play', 'Canplay', 'Stop', 'Pause', 'Ended', 'Error']) {
				if (ctx['on' + ev]) {
					ctx['on' + ev]((event) => record('inner.on' + ev, Object.assign(data(), { code: event && event.errCode })));
				}
			}
			if (sample) { clearInterval(sample); }
			let lastVolume = -1;
			sample = setInterval(() => {
				if (!active || ++tick > 2400) { clearInterval(sample); return; }
				if (tick < 7 || tick % 10 === 0 || ctx.volume !== lastVolume) {
					record('inner.clock', data());
					lastVolume = ctx.volume;
				}
			}, 250);
			return play.apply(this, params);
		});
		for (const method of ['pause', 'stop', 'destroy']) {
			monitor(ctx, method, function (raw, params) {
				if (active) { record('inner.' + method, data()); }
				active = false;
				return raw.apply(this, params);
			});
		}
		return ctx;
	});
	// Keep a checksum of every float in each audio channel, never the samples.
	function channelChecksums(buffer) {
		if (!buffer || !buffer.getChannelData || buffer.length > 10000000) { return null; }
		const checksums = [];
		for (let c = 0; c < buffer.numberOfChannels; c++) {
			const samples = buffer.getChannelData(c);
			const words = new Uint32Array(samples.buffer, samples.byteOffset, samples.length);
			let value = 2166136261;
			for (let i = 0; i < words.length; i++) { value = Math.imul(value ^ words[i], 16777619); }
			checksums.push(value >>> 0);
		}
		return checksums;
	}
	monitor(wx, 'createWebAudioContext', function (fn, args) {
		const ctx = fn.apply(this, args);
		if (!ctx) { return ctx; }
		record('web.context', { sampleRate: ctx.sampleRate, state: ctx.state });
		monitor(ctx, 'createBufferSource', function (create, params) {
			const node = create.apply(this, params);
			const id = ++next;
			monitor(node, 'start', function (startNode, p) {
				const buffer = this.buffer;
				const result = startNode.apply(this, p);
				let peak = 0;
				if (buffer && buffer.getChannelData) {
					const pcm = buffer.getChannelData(0);
					for (let k = 0; k < Math.min(pcm.length, 88200); k += 4) { peak = Math.max(peak, Math.abs(pcm[k])); }
				}
				const long = buffer && buffer.length > 88200;
				record('web.start', { id, state: ctx.state, time: ctx.currentTime, peak,
					loop: !!this.loop, loopStart: this.loopStart, loopEnd: this.loopEnd,
					duration: buffer && buffer.duration, frames: buffer && buffer.length,
					rate: buffer && buffer.sampleRate, channels: buffer && buffer.numberOfChannels, checksums: long ? null : channelChecksums(buffer) });
				if (long) {
					// Hash the replay only. Do not delay the first game frame.
					if (lastTouch) {
						setTimeout(() => record('web.pcm', { id, checksums: channelChecksums(buffer) }), 500);
					}
					const interval = setInterval(() => record('web.clock', { id, state: ctx.state, time: ctx.currentTime }), 2500);
					if (this.addEventListener) { this.addEventListener('ended', () => clearInterval(interval)); }
				}
				if (this.addEventListener) { this.addEventListener('ended', () => record('web.ended', { id, time: ctx.currentTime })); }
				return result;
			});
			return node;
		});
		monitor(ctx, 'createScriptProcessor', function (create, params) {
			const node = create.apply(this, params);
			record('web.processor', { size: node.bufferSize });
			if (node.addEventListener) {
				let audible = false;
				monitor(node, 'connect', function (connect, p) {
					const value = connect.apply(this, p);
					node.addEventListener('audioprocess', (evt) => {
						const samples = evt.outputBuffer.getChannelData(0);
						let peak = 0;
						for (let i = 0; i < samples.length; i += 4) { peak = Math.max(peak, Math.abs(samples[i])); }
						if ((peak > 0.0001) !== audible) {
							audible = !audible;
							record('web.output', { peak, time: ctx.currentTime, audible, state: ctx.state });
						}
					});
					return value;
				});
			}
			return node;
		});
		return ctx;
	});
})();
