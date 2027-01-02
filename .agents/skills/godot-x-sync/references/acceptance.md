# 微信小游戏升级验收

每次跟进 Godot 官方分支，在新工作树按这份清单执行。用户同意改变基准之前，功能基准固定为发布版 4.7.0.8。允许变更编辑器集成方式和模板来源，升级引擎与编译器时允许生成二进制不同。不得删模块、用空 SDK 或样例包填充、忽略故障、删除旧断言来换取通过。升级前保留上次成功的原始报告和日志。

## 1. 锁定输入

- 在发布仓库核实 `resources/versions.yaml` 中 4.7.0 指向 `minigame4.7.0.8.tpz`。本次参照为 `099277108e30c0af92bcbbbe7171fa073ae37606`。TPZ SHA-256 固定为 `6e9938ec4f8de0cd9b693a1d851a6b361a7397d6f3ee6a6de4909b053bac8a23`。不要使用本地过期分支、预览版 ZIP 或后续未发布源码代替。发布 TPZ 内运行时自报 4.7.2.rc，仍以归档哈希识别。
- 旧引擎移植参考提交为 `df3cdd9bc9941a20cb5575d781cde6f937637bcb`。原始 `libemscriptenglx_4.0.10.a` SHA-256 为 `c70b6255285aa4e5b987f18cf24d59d56227c67d44d60b734755f33f6a8ab33a`。检查新工具链能链接、模块导出可调用、宿主能启动。更换库时先提供独立回归和升级说明，不要静默退回无 GLX 版。
- 保留同一份 `empty-tips4.7` 源项目、Godot 4.7 编辑器和原项目随附的 `godot_subpack` 编辑器扩展。该工程使用 4.7 的 Web pack 导出及原分包扩展同步 TPZ。它不代表已测过历史上每一个独立插件二进制。若还需验收业务工程或另一发布插件，另做同输入 A/B。
- 记录 Godot-X、官方、模板构建源码版本、编译器、编辑器、库、模板哈希和全量参数。普通 Web 与微信分别在干净目录或依次编译，禁止多个 SCons 同写生成头与签名数据库。按默认 Web 模块构建，保留高级文本、glTF、Jolt、导航、CSG、Basis Universal 等。4.7 对应的单线程、无 SIMD、无动态链接、无 raycast 为平台约束。

## 2. 自动化对照

按 [构建说明](../../../../platform/web/wechat/README.md) 构建两个本机模板和编辑器。把路径环境变量指向上述输入，用空目录保存本轮证据。Python 环境需要 brotli 与 playwright，Node 测试需要 Node.js。以下用 PowerShell，其他系统使用等效参数。

~~~powershell
$tests = "platform/web/wechat/tests"
$env:PYTHON = (Get-Command python).Source
Get-ChildItem "$tests/test_*.js" | ForEach-Object {
    node $_.FullName
    if ($LASTEXITCODE) { throw $_.Name }
}
python "$tests/test_export.py" "$env:GODOT_X"
if ($LASTEXITCODE) { throw "Offline export failed" }
python "$tests/compare_release.py" --matrix --project "$env:WX_PROJECT" --output "$env:WX_RESULTS" --baseline "$env:WX_TPZ" --editor47 "$env:GODOT_47" --editor "$env:GODOT_X" --chrome "$env:CHROME"
if ($LASTEXITCODE) { throw "A/B export or boot failed" }
python "$tests/check_release.py" --baseline "$env:WX_TPZ" --glx "$env:WX_GLX" --editor "$env:GODOT_X" --pairs "$env:WX_RESULTS" --report "$env:WX_RESULTS/comparison.json"
if ($LASTEXITCODE) { throw "Release comparison failed" }
python "$tests/test_pack_updates.py" "$env:GODOT_X" "$env:WX_RESULTS/audio/new"
if ($LASTEXITCODE) { throw "Subpackage update failed" }
python "$tests/test_audio_packages.py" --project "$env:WX_PROJECT" --output "$env:WX_RESULTS/codecs" --baseline "$env:WX_TPZ" --editor47 "$env:GODOT_47" --editor "$env:GODOT_X"
if ($LASTEXITCODE) { throw "Audio subpackage comparison failed" }
~~~

对照脚本在副本中移除两端相同的历史生成清单，避免 4.7 的旧 JSON 重复入包。保留相同配置源和运行时脚本，给两个场景添加相同的测试代码。仅自动化宿主会调用测试方法。微信实测时由操作员实际点击，第二场景只增加一条就绪日志。另用 `--no-scene-probe` 复跑没有这些改动的工程。旧端安装项目自带的编辑器扩展，新端使用内置平台，双方使用游客小游戏配置。不要用 TPZ 自带 PCK 当作重新导出。保留每个样本的 inputs.json、import.log、export.log、host.log、导出目录。另用 `--keep-manifest --only new` 在新目录回归旧清单冲突。

逐项检查下面的行为。

1. 同项目普通分包、原生音频分包各做三次运行。分别使用旧版 TPZ、新 Release、新 Debug。应用源码、字体、图片、原始音频、运行时脚本、分包配置的文件名和哈希逐项相等。新项目中不得有必需的编辑器插件、系统模板下载、远端 Release 请求或旧 WASM。
2. 检查 ZIP、版本和 Brotli 解压、WASM 头、GLX 导出和模块标记。实际源码和模块清单也要核对，字符串和文件大小都不足以证明运行成功。校验发布 SDK、适配器、加载器、默认启动图、原始 GLX 配置、说明文件的逐字节一致性。入口调用双参数 `GODOTSDK.startGame`。验证更新弹窗确认、加载进度、毫秒时钟、场景首帧和持续帧。
3. 在主包和分包解析实际 PCK 目录，逐条比较资源所属包。忽略已移除的编辑器插件与生成目录哈希。主包内只能有一份有效的 minigame 清单。主包保留预加载脚本及 remap，场景和纹理按根目录分包。外部清单中的每个包的哈希、长度与具体文件对应。确保用户分包不被覆盖或误删。通过项目自己的运行时调用 `GODOTSDK.load_pack`，挂载并进入第二场景。仅检查文件存在不合格。
4. 比较音频清单、资源 SHA-256、路径和 UID 别名、编码、时长、子包归属、JS/JSON 一致性及 PCK 内占位元数据。原始 MP3 不得重复进入主包。确认长音频进入 InnerAudioContext，短音频仍正常，播放、暂停、重播、循环、停止、总线与缓存上限均无回归。额外在子包中加入五秒静音 WAV 及其 Ogg 副本。WAV 保持逐字节相同，Ogg 经 FFmpeg 转 MP3，核对清单与文件哈希。覆盖转码失败、开关切换后清理。
5. 独立小工程执行 Debug/Release 无网络导出、旧预设字段、自定义图、横竖屏切换、手写 JS、未知 JSON、手动分包、缺失或错误模板、故障后原目录完整性和两个独立进程的存档读取。测试 JS 桥整数、禁用动态求值、HTTP 不等长分块、响应头、小响应、键盘与帧提交。普通 Web 打包并启动，确认 web 为真、wechat 为假。
6. 负向用例至少包括坏 TPZ、缺 GLX、空分包、冲突名称、循环依赖和无效目标路径。对失败用例保留原始输出和修复后结果。

## 3. 微信开发者工具与真机

按 [小游戏实测步骤](devtools.md) 在桌面工具运行主场景、短音频、前后台与网络、内嵌音频、交错启动、分包失败与重试六轮实测。用 `capture.py` 在临时副本记录真实微信事件和画面，用 `peak_meter.py` 核实进程实际音频输出，再用 `verify.py` 检查两端。控制台无错误、事件序列完整、解码帧数正确、对应帧像素一致、无探针工程也能启动是不同的检查项。保留通过及失败证据。

- 按**小游戏**打开 game.js 和 game.json 所在目录。核对 `compileType=game`，体验用 `touristappid` 时写入 `isGameTourist=true`，正式 AppID 使用 false。检查项目私有配置和 IDE 缓存，确认标题、模拟器实际使用小游戏模式。出现小程序模式、查找 app.json、欢迎页、信任提示、白屏、只有 CLI 打开成功都不能记通过。不要补造 app.json。信任和登录由用户操作。
- 对相同项目和相同 AppID 条件，记录工具版本、基础库、设备、系统、分包和总体积、首帧、加载器进度、更新处理、中文字体、触摸、键盘、横竖屏和高 DPI。检查音频输出、真实网络响应、后台恢复、重启存档、分包加载失败重试与退出。保留日志、截图或录屏，去掉 AppID、用户目录、账号和令牌。
- 在支持 GLX 的真机分别验证 wxwebgl2 优先和强制 WebGL2，另在不支持设备验证回退。核对上下文 ID、帧提交、连续动画、九宫格及触摸坐标。覆盖 iOS 高性能模式和 Android。模拟 API 无法代替这些检查。
- 只有全部适用项都有证据时才写“4.7.0.8 完整验收通过”。否则报告自动化通过数、失败原因、未验证项和风险。禁止将本地报告当作上架许可或擅自上传。
