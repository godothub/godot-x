# Godot-X 微信小游戏

在编辑器的「项目 → 导出 → 添加」中选择「小游戏」。选择 Compatibility 渲染器，填写小游戏 AppID、项目名、方向和启动图。在单独的目录中导出。命令行示例中的 WeChat 是预设名称。

~~~sh
godot --headless --path /path/to/project --export-release WeChat /path/to/wxgame/empty-tips.bin
~~~

在微信开发者工具中按**小游戏**导入包含 `game.js` 和 `game.json` 的目录。项目配置写入 `compileType=game`。本地游客预设 `touristappid` 使用 `isGameTourist=true`，正式小游戏 AppID 使用 false。旧窗口若显示“小程序模式”或查找 app.json，检查 AppID 对应的产品类型、项目私有配置和工具内记录，再按小游戏重新导入。不要创建 app.json。运行与提交前还需在目标基础库和真机验收。

导出器会关闭「将 JS 编译成 ES5」，对应 `setting.es6` 和 `setting.enhance`，再次导出也会修正旧值和私有覆盖。部分微信开发者工具版本会在转译时插入引擎分包无法加载的 SWC 或 Babel 依赖。遇到相关报错时，核对实际导入目录和这两个字段。其他自定义编译设置保留。

运行时保留 `GODOTSDK.load_pack(name, path, progress, done)` 接口。微信的下载进度事件原样透传，成功将文件写入虚拟文件系统后再传数字 100 并调用 `done()`。包名、文件读取或写入失败时异步调用一次 `done(message)`，调用方可以重试。发布归档中的 SDK 字节保持不变，错误处理位于 [Engine 适配代码](template/engine/engine.js)。

## 模板来源

编辑器先读取预设中的 `custom_template/debug` 或 `custom_template/release`，其次读取编辑器旁的 `wechat_debug.zip` 或 `wechat_release.zip`，最后查本机版本模板目录。显式路径无效时导出失败。无需项目编辑器插件、旧版 TPZ、在线更新器或本地 HTTP 服务。使用分包加载脚本的项目仍应保留自己的运行时脚本。

从源码编译时，构建机需要原发布版 `minigame4.7.0.8.tpz` 和移植分支中的 `platform/web/libemscriptenglx/libemscriptenglx_4.0.10.a`。二者放在仓库内被忽略的 `bin/wechat-vendor/`，或用以下参数指定本地路径。二进制及其分发授权由构建方管理。校验值见 [验收标准](../../../.agents/skills/godot-x-sync/references/acceptance.md)。

在激活 [官方 Web CI](../../../.github/workflows/web_builds.yml) 使用的 Emscripten 环境后，从引擎仓库根目录运行以下命令。本次对照使用 6.0.12。

~~~sh
python -m pip install scons zstandard brotli
python platform/web/wechat/build.py -j 12 --baseline /path/to/minigame4.7.0.8.tpz --glx /path/to/libemscriptenglx_4.0.10.a --web-option=lto=none
~~~

脚本依次编译两个微信模板和当前系统的编辑器。可重复传入 `--editor-option` 和 `--web-option`，用 `--dry-run` 检查参数。也可单独执行 SCons，默认从上述本地目录读取材料。

~~~sh
python -m SCons platform=web target=template_release wechat=yes lto=none
python -m SCons platform=web target=template_debug wechat=yes lto=none
python -m SCons target=editor
~~~

原始 TPZ 提供发布 SDK、适配器、加载器、GLX 配置、图片、说明和项目配置默认值。打包器去除示例 AppID、项目名和示例分包，重新生成当前引擎 JS 与 Brotli WASM。每次导出由当前编辑器生成新 PCK。微信模板保持单线程，无 SIMD 和动态链接，采用 4.7 的 raycast 设置。保留 Web 默认的高级文本、glTF、Jolt、导航等模块。GLX 库随模板链接，支持时优先使用 wxwebgl2。可通过 glx-config.js 的 `__GODOT_DISABLE_WXGLX` 强制 WebGL2。普通 Web 导出不需要这些材料。

## 导出内容与覆盖规则

- 保留原预设平台名「小游戏」和中文字段。导出路径决定工程目录。入口调用 `GODOTSDK.startGame('/engine/godot', '/engine/empty-tips.bin')`。启动页提供默认图、进度、更新确认和重启。
- `subpack/enabled` 启用分包。读取旧工程的 `res://subpacks/subpack_profile.tres`，支持 SubpackPackDefinition 的 name、roots、dependencies、enabled。没有配置源时可用 `subpacks/subpack_manifest.json` 的 owned_source_roots 和 dependencies。没有分包配置的工程只生成 engine 包。
- 分包内容写入 `subpackages/<name>/<name>.bin`，清单放在主包和输出目录的 `subpacks/subpack_manifest.json`。保留主场景、自动加载项、全局类和分包脚本预加载。外部清单记录哈希与长度。运行时通过原 SDK 的 `load_pack` 和 Godot 的资源包挂载接口加载。
- 普通工程的长采样使用 InnerAudioContext，默认阈值 3 秒，缓存上限 8 MiB。分包工程通过 `subpack/wechat_native_audio_enabled` 单独启用音频资源外置，`subpack/wechat_native_audio_min_duration_seconds` 指定阈值。原始 MP3 和 WAV 按内容哈希去重。Ogg 转换使用本机 `subpack/wechat_ffmpeg_path`。主包保留占位资源、UID 和时长，清单包含音频路径、源文件别名和分包。短音效走 Web Audio。
- 编辑器在暂存目录准备文件。再次导出更新引擎、包、音频配置和受管清单，合并 JSON 字段，保留手工分包和改写的入口、适配器、加载器、GLX 开关。仅按受管路径与上次记录的哈希清理过期产物。手工修改的旧入口也需要符合双参数 SDK 和新主包路径，必要时在新目录查看默认入口。
- WXMEMFS 支持 `user://` 存档。保留 JS 桥、分块 HTTP、触摸、输入法和退出回调。动态求值关闭。随机字节仅使用宿主安全随机源。

## 回归

先运行 Node 测试与独立的离线导出测试。Node 测试默认从 bin/wechat_release.zip 读取真实加载器。

~~~powershell
$env:PYTHON = (Get-Command python).Source
Get-ChildItem platform/web/wechat/tests/test_*.js | ForEach-Object {
    node $_.FullName
    if ($LASTEXITCODE) { throw $_.Name }
}
python platform/web/wechat/tests/test_export.py bin/godot.windows.editor.x86_64.console.exe
~~~

再按 [godot-x-sync](../../../.agents/skills/godot-x-sync/SKILL.md) 的 [4.7.0.8 验收标准](../../../.agents/skills/godot-x-sync/references/acceptance.md) 执行同项目 A/B、普通 Web 对照、[微信开发者工具实测](../../../.agents/skills/godot-x-sync/references/devtools.md) 和真机测试。实测用的本地采集器和校验器在 [tests/devtools](tests/devtools)，不打入引擎模板。启动模板保留 [原始许可](template/LICENSE)。
