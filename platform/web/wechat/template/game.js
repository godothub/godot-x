// The loader and the engine must agree on the context before the first getContext().
require('./weapp-adapter');
const settings = require('./game-config');
GameGlobal.__GODOT_DISABLE_WXGLX = !settings.glx;
GameGlobal.__godotMinigameNativeAudioMinDurationSeconds = settings.audioSeconds;
GameGlobal.__godotMinigameNativeAudioCacheLimitBytes = settings.audioBytes;
require('./godot-sdk');
require('./godot-loader');

const config = {
	textConfig: {
		firstStartText: '首次加载请耐心等待',
		downloadingText: ['正在加载资源', '加载中...', '请稍候...'],
		compilingText: '编译中',
		initText: '引擎初始化中',
		completeText: '开始游戏',
		textDuration: 1500,
		style: {
			color: '#ffffff',
			fontSize: 14,
		},
	},
	barConfig: {
		style: {
			width: 240,
			height: 25,
			backgroundColor: 'rgba(0, 0, 0, 0.5)',
			foregroundColor: '#4CAF50',
			borderRadius: 20,
			padding: 2,
		},
	},
	iconConfig: {
		visible: true,
		style: {
			width: 74,
			height: 30,
			bottom: 20,
		},
	},
	materialConfig: {
		backgroundImage: settings.background,
		iconImage: settings.logo,
	},
};
GameGlobal.godotLoader = new GameGlobal.GodotLoader(GameGlobal.canvas, config);
