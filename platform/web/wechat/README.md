# Godot-X 微信小游戏

桌面编辑器在「项目 → 导出 → 添加」中内置「小游戏」。它和「Web」是两个独立的导出平台。小游戏复用 Godot 的 WebAssembly 后端和项目打包器。导出时只读本机模板，无需安装项目插件、下载 Release 或启动本地服务器。

## 从源码构建

准备好 Godot 桌面端的编译环境，在同一个终端激活 Emscripten。这个分支与 [官方 Web CI](../../../.github/workflows/web_builds.yml) 一样使用 6.0.12。以下命令在引擎仓库根目录运行。依赖安装只在准备构建环境时需要。

~~~sh
python -m pip install scons zstandard brotli
python platform/web/wechat/build.py -j 12
~~~

构建脚本依次编译两个模板和当前桌面平台的编辑器。可用 `--editor-option=platform=windows` 选择桌面平台，用 `--web-option=lto=none` 传入模板选项。两个参数均可重复。加 `--dry-run` 查看命令。也可单独运行任一步。

~~~sh
python -m SCons platform=web target=template_release wechat=yes
python -m SCons platform=web target=template_debug wechat=yes
python -m SCons target=editor
~~~

分发桌面编辑器时，把 `bin/wechat_release.zip` 和 `bin/wechat_debug.zip` 一起放在编辑器可执行文件旁。只需要一种构建模式时可仅分发对应 ZIP。单独编译桌面编辑器会得到导出入口，WASM 由 Web 编译器生成。普通 Web 模板依旧用 `platform=web` 构建，省略 `wechat` 即可。

## 导出项目

1. 使用 Compatibility 渲染器和非 .NET 编辑器。迁移旧项目时先停用旧插件的导出平台注册，避免出现两个同名入口。可沿用 `export_presets.cfg` 中 platform 为「小游戏」的预设。项目脚本若依赖插件提供的其他 API，需单独保留或迁移这些依赖。
2. 添加「小游戏」预设，例如把预设命名为 WeChat。填写 AppID、项目名、横竖屏和可选的 PNG 或 JPEG 启动图。默认的 `touristappid` 仅供测试。导出前请核对真实项目的 AppID。
3. 在项目资源目录外新建专用目录，例如 `../wxgame`。选择 `../wxgame/demo-pck.bin` 作为导出路径。为兼容旧预设，文件名只用于选择目录。导入微信开发者工具时选择整个 wxgame 目录。
4. 确认选择的 Debug 或 Release 模式有对应模板。查找顺序为预设的 `custom_template/debug` 或 `custom_template/release`、编辑器同目录、当前 Godot 版本的 `export_templates` 目录。明确指定的文件无效时直接报错。模板标记校验格式版本、引擎主次版本、构建模式和 GLX 标志。升级开发版时仍应同时重建编辑器和模板。

命令行导出使用预设名。下面的路径相对于游戏项目。

~~~sh
godot --headless --path /path/to/project --export-release WeChat ../wxgame/demo-pck.bin
godot --headless --path /path/to/project --export-debug WeChat ../wxgame/demo-pck.bin
~~~

### 输出与更新

| 文件 | 重新导出时的行为 |
| --- | --- |
| project.config.json | 更新 compileType、appid 和 projectname，保留开发者工具的其他选项 |
| game.json | 更新 deviceOrientation，合并 engine 分包，保留其他分包和已有字段 |
| game.js、game-config.js、weapp-adapter.js、godot-loader.js、godot-sdk.js | 重新生成启动代码和配置 |
| engine/game.js、engine/godot.js、engine/godot.wasm.br、engine/demo-pck.bin | 替换为当前模板和项目包 |
| images/background.*、images/logo.* | 复制当前选择的启动图片 |

内置导出器先在临时目录校验和解压模板、合并配置并打包。模板损坏、已有配置无法解析或分包冲突时终止导出。成功后按文件复制到目标目录。建议把手写逻辑放在单独的文件中，并在版本控制中保存定制改动。更换图片格式或从老插件迁移时，用新目录检查有无旧资源残留。

## 运行时约定

- 新增逻辑集中在 platform/web/wechat，编辑器入口位于 [wechat_export_plugin.cpp](../export/wechat_export_plugin.cpp)。[构建器](../wechat_builders.py) 生成独立 ZIP。链接时扩展官方 JS 库，避免对生成、压缩后的代码做字符串替换。
- 默认使用单线程 wasm32 和 WebGL2。关闭 SIMD、动态执行和动态扩展。可用 `OS.has_feature("wechat")` 判断平台，保留 web、wasm、minigame、wxgame 标记。通过 `JavaScriptBridge.get_interface("GameGlobal")` 调用宿主接口。`JavaScriptBridge.eval` 不可用。
- `user://` 映射到微信的本地文件系统，遵循 Godot 项目配置的用户目录。WXMEMFS 按需加载文件，关闭时写回。HTTP 使用 `wx.request`。随机数使用 Web Crypto 或宿主的 `getRandomValues`，无安全来源时返回错误。
- 短音效沿用 Web Audio。长采样优先走 `InnerAudioContext`，在本机缓存 MP3 或解码后的 PCM WAV。默认阈值 3 秒，缓存上限 8 MiB。原生音频不可用或超出缓存限制时回到 Web Audio。导出器默认将资源装入主 PCK，未内置第三方音频分包工具。
- 可选 GLX 是实验路径。需自行提供与当前 Emscripten 匹配的厂商静态库，在两次模板构建中传入 `wx_glx_lib=/absolute/path/libemscriptenglx.a`。运行时还要检查宿主能力。不要复用旧版工具链的库。标准构建无需此文件。
- 上线前在微信开发者工具和目标真机上核对 WASM 执行、主包和分包大小、域名配置、横竖屏、触摸和中文输入、切后台恢复、音频和存档。项目资源很大时要单独规划分包。

## 回归测试与官方同步

从仓库根目录运行 Node.js 测试。下面以 PowerShell 为例。

~~~powershell
Get-ChildItem platform/web/wechat/tests/test_*.js | ForEach-Object {
    node $_.FullName
    if ($LASTEXITCODE) { throw $_.Name }
}
~~~

将下面的路径替换为本次构建的编辑器。Windows 可用 `.console.exe`。测试需要 Node.js 和编辑器同目录的两个 ZIP。只测一种模式可追加 `--variant release` 或 `--variant debug`。

~~~sh
python platform/web/wechat/tests/test_export.py bin/godot.windows.editor.x86_64.console.exe
~~~

该测试新建无插件项目，检查重复导出、图片、配置合并、错误模板保护，并在模拟微信 API 的 Node.js 进程中加载真实 WASM 和 PCK，验证场景、存档与 JS 调用。还应构建普通 Web 模板，确认 ZIP 内保留 `godot.html`、`godot.js` 和 `godot.wasm`，并在浏览器里验证游戏。

同步官方代码时使用 [godot-x-sync](../../../.agents/skills/godot-x-sync/SKILL.md)。同步脚本仅做预检或创建独立工作树，保留人工处理接口变化和验证的机会。运行时源自 Godot-X 的 4.7 移植工作和 GodotHub 小游戏项目，启动模板保留了 [MIT 许可](template/LICENSE)。
