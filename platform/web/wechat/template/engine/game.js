require('./godot-sdk');
require('./godot');
GameGlobal.GODOTSDK.startGame('/engine/godot', '/engine/empty-tips.bin').catch((error) => {
	console.error('Godot startup failed', error);
	GameGlobal.godotLoader.updateProgress(GameGlobal.godotLoader.progress, '游戏启动失败');
});
