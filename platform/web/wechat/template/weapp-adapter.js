// Only provide the browser surface used by Emscripten and the Web display driver.
// The very first wx canvas is the on-screen canvas. All others are off-screen.
const root = globalThis;
const screenCanvas = GameGlobal.canvas || wx.createCanvas();
GameGlobal.canvas = screenCanvas;
root.GameGlobal = GameGlobal;
root.wx = wx;

function events(target) {
	const listeners = new Map();
	target.addEventListener = function (type, callback) {
		if (!listeners.has(type)) {
			listeners.set(type, new Set());
		}
		listeners.get(type).add(callback);
	};
	target.removeEventListener = function (type, callback) {
		if (listeners.has(type)) {
			listeners.get(type).delete(callback);
		}
	};
	target.dispatchEvent = function (event) {
		if (listeners.has(event.type)) {
			listeners.get(event.type).forEach((callback) => callback(event));
		}
	};
	return target;
}

const windowInfo = () => wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
const appInfo = wx.getAppBaseInfo ? wx.getAppBaseInfo() : wx.getSystemInfoSync();
const info = windowInfo();
const host = root.window || root;
if (!root.window) {
	root.window = host;
}
if (!host.addEventListener) {
	events(host);
}
if (!root.navigator) {
	root.navigator = { language: appInfo.language || 'en', userAgent: 'WeChat Mini Game', platform: 'WeChat' };
}
if (!root.performance) {
	const start = Date.now();
	root.performance = { now: () => Date.now() - start };
}
if (!root.Image) {
	root.Image = function () { return wx.createImage(); };
}
if (!host.screen) {
	host.screen = { width: info.screenWidth, height: info.screenHeight };
}
if (!host.innerWidth) {
	host.innerWidth = info.windowWidth;
	host.innerHeight = info.windowHeight;
}
if (!host.location) {
	host.location = { href: '', pathname: '/', search: '', protocol: '' };
}
if (!root.location) {
	root.location = host.location;
}
if (!root.document) {
	root.document = events({
		activeElement: screenCanvas,
		visibilityState: 'visible',
		createElement: (type) => type === 'canvas' ? wx.createCanvas() : events({ style: {} }),
		getElementById: (id) => id === screenCanvas.id ? screenCanvas : null,
		querySelector: (name) => name === '#' + screenCanvas.id || name === 'canvas' ? screenCanvas : null,
	});
}
if (!screenCanvas.id) {
	screenCanvas.id = 'canvas';
}
if (!screenCanvas.style) {
	screenCanvas.style = {};
}
screenCanvas.focus = () => {};
screenCanvas.getBoundingClientRect = () => {
	const size = windowInfo();
	return { x: 0, y: 0, left: 0, top: 0, width: size.windowWidth, height: size.windowHeight };
};
events(screenCanvas);
for (const action of ['Start', 'Move', 'End', 'Cancel']) {
	wx['onTouch' + action]((event) => {
		screenCanvas.dispatchEvent({
			type: 'touch' + action.toLowerCase(),
			changedTouches: event.changedTouches,
			cancelable: false,
		});
	});
}
wx.onHide(() => {
	screenCanvas.dispatchEvent({ type: 'blur' });
	host.dispatchEvent({ type: 'blur' });
});
wx.onShow(() => screenCanvas.dispatchEvent({ type: 'focus' }));
if (wx.onWindowResize) {
	wx.onWindowResize(() => {
		GameGlobal.__godotResizePending = true;
		host.dispatchEvent({ type: 'resize' });
	});
}
