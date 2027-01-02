const Godot = require('./godot');
GameGlobal.GODOTSDK.startGame(Godot, '/engine/godot', '/engine/demo-pck.bin').catch((error) => {
	console.error('Godot startup failed', error);
	const loader = GameGlobal.godotLoader;
	if (loader) {
		loader.updateProgress(loader.progress, '游戏启动失败');
	}
});
