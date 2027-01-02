// These symbols are used only by the template built with wechat=yes.
const wechatLibrary = LibraryManager.library;

wechatLibrary.godot_js_display_is_wx_glx_enabled = function () {
	return Number(GameGlobal.__godotMinigameWXGLXEnabled === true);
};
wechatLibrary.godot_js_wechat_present = function () {
	if (!GameGlobal.__godotMinigameWXGLXEnabled && GL.currentContext) {
		const context = GL.currentContext.GLctx;
		if (context.flush) {
			context.flush();
		}
		if (context.commit) {
			context.commit();
		}
	}
};

// The Mini Game adapter returns { left, top, width, height }, not a DOMRect.
// Passing undefined x/y to the Web driver turns every touch into NaN.
wechatLibrary.$GodotInput.computePosition = function (event, rect) {
	const canvas = GodotConfig.canvas;
	const x = event.clientX - (rect.x ?? rect.left ?? 0);
	const y = event.clientY - (rect.y ?? rect.top ?? 0);
	return [x * canvas.width / rect.width, y * canvas.height / rect.height];
};

// JS bridge IDs, booleans and integers still cross the ABI as two 32-bit
// words when Emscripten is built without BigInt views.
wechatLibrary.$GodotRuntime.getHeapValue = function (ptr, type) {
	if (type === 'i64') {
		return HEAPU32[ptr >> 2] + HEAP32[(ptr + 4) >> 2] * 4294967296;
	}
	return getValue(ptr, type);
};
wechatLibrary.$GodotRuntime.setHeapValue = function (ptr, value, type) {
	if (type === 'i64') {
		const number = Number(value);
		HEAPU32[ptr >> 2] = number >>> 0;
		HEAP32[(ptr + 4) >> 2] = Math.floor(number / 4294967296);
		return;
	}
	setValue(ptr, value, type);
};

wechatLibrary.$initRandomFill = function () {
	return function (view) {
		if (globalThis.crypto && globalThis.crypto.getRandomValues) {
			globalThis.crypto.getRandomValues(view);
			return 0;
		}
		return GameGlobal.GODOTSDK.fillRandom(view);
	};
};

// Keep upstream's copy_to_fs, sync and teardown hooks. WXMEMFS persists on close.
wechatLibrary.godot_js_wechat_set_user_dir = function (ptr) {
	WXMEMFS.userDir = GodotRuntime.parseString(ptr);
};
wechatLibrary.$GodotFS.init = function (paths) {
	GodotFS._mount_points = paths.slice();
	for (const path of paths) {
		FS.mkdirTree(path);
		FS.mount(WXMEMFS, {}, path);
	}
	GodotFS._idbfs = !!WXMEMFS.wxBasePath;
	return Promise.resolve();
};

// The WeChat text input event contains the complete value, including committed
// IME text. Feed the Web driver's replacement callback once per changed value.
wechatLibrary.$GodotIME = {
	active: false,
	init: function () {},
	ime_active: function () {},
	ime_position: function () {},
	clear: function () {},
};
wechatLibrary.$GodotDisplayVK = {
	available: function () {
		return typeof wx.showKeyboard === 'function';
	},
	init: function (callback) {
		GodotDisplayVK.callback = callback;
	},
	show: function (text, type) {
		// LineEdit requests the keyboard on both focus and touch release.
		// A hide/show pair would deliver the previous keyboard's asynchronous
		// complete event to the new one, dismissing it on the first tap.
		const active = GodotDisplayVK.active;
		if (active) {
			if (active.text === text && active.type === type) {
				return;
			}
			active.detach();
		}
		const session = { text, type, detach };
		GodotDisplayVK.active = session;
		function input(event) {
			if (GodotDisplayVK.active !== session || !event || typeof event.value !== 'string' || event.value === session.text) {
				return;
			}
			session.text = event.value;
			const ptr = GodotRuntime.allocString(session.text);
			try {
				GodotDisplayVK.callback(ptr, Array.from(session.text).length);
			} finally {
				GodotRuntime.free(ptr);
			}
		}
		function finish(event) {
			input(event);
			if (GodotDisplayVK.active === session) {
				GodotDisplayVK.hide();
			}
		}
		function detach() {
			if (GodotDisplayVK.active !== session) {
				return;
			}
			GodotDisplayVK.active = null;
			wx.offKeyboardInput(input);
			wx.offKeyboardConfirm(finish);
			wx.offKeyboardComplete(finish);
		}
		wx.onKeyboardInput(input);
		wx.onKeyboardConfirm(finish);
		wx.onKeyboardComplete(finish);
		wx.showKeyboard({ defaultValue: text, maxLength: -1, multiple: type === 1, confirmType: 'done', fail: detach });
	},
	hide: function () {
		if (GodotDisplayVK.active) {
			GodotDisplayVK.active.detach();
			wx.hideKeyboard({});
		}
	},
	clear: function () {
		GodotDisplayVK.hide();
	},
	updateSize: function () {},
};

wechatLibrary.$GodotDisplayScreen.getPixelRatio = function () {
	return GodotDisplayScreen.hidpi ? GameGlobal.__godotMinigamePixelRatio || 1 : 1;
};
wechatLibrary.$GodotDisplayScreen.updateSize = function () {
	const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
	const scale = GodotDisplayScreen.getPixelRatio();
	const canvas = GodotConfig.canvas;
	const width = Math.round(info.windowWidth * scale);
	const height = Math.round(info.windowHeight * scale);
	if (canvas.width === width && canvas.height === height) {
		return 0;
	}
	canvas.width = width;
	canvas.height = height;
	canvas.style.width = info.windowWidth + 'px';
	canvas.style.height = info.windowHeight + 'px';
	if (GL.currentContext && GL.resizeOffscreenFramebuffer) {
		GL.resizeOffscreenFramebuffer(GL.currentContext);
	}
	return 1;
};
wechatLibrary.godot_js_display_size_update = function () {
	// Polling getWindowInfo every frame across the bridge is expensive.
	if (!GameGlobal.__godotResizePending) {
		return 0;
	}
	GameGlobal.__godotResizePending = false;
	return GodotDisplayScreen.updateSize();
};
wechatLibrary.godot_js_display_screen_dpi_get = function () {
	return Math.round(96 * (GameGlobal.__godotMinigamePixelRatio || 1));
};
wechatLibrary.godot_js_display_touchscreen_is_available = function () {
	return 1;
};
wechatLibrary.godot_js_display_has_webgl = function (version) {
	return Number(version === 2);
};
wechatLibrary.godot_js_display_window_title_set = function () {};
wechatLibrary.godot_js_display_window_icon_set = function () {};
wechatLibrary.godot_js_display_cursor_set_custom_shape = function () {};
wechatLibrary.godot_js_display_alert = function (ptr) {
	wx.showModal({ content: GodotRuntime.parseString(ptr), showCancel: false });
};
wechatLibrary.godot_js_input_vibrate_handheld = function (duration) {
	if (duration > 100) {
		wx.vibrateLong({});
	} else {
		wx.vibrateShort({});
	}
};
if (wechatLibrary.$GodotJSWrapper) {
	// Retain JavaScriptBridge interfaces and callbacks without dynamic execution.
	wechatLibrary.godot_js_eval = function () {
		return 0;
	};
	wechatLibrary.godot_js_wrapper_interface_get = function (ptr) {
		const name = GodotRuntime.parseString(ptr);
		for (const scope of [globalThis, GameGlobal, window]) {
			try {
				const value = scope[name];
				if (value !== undefined) {
					return GodotJSWrapper.get_proxied(value);
				}
			} catch (error) {
				// Some host properties are inaccessible through a bridged window.
			}
		}
		return 0;
	};
}
