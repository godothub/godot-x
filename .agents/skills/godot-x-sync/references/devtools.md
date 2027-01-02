# 微信开发者工具小游戏实测

本节使用 `empty-tips4.7` 的真实导出目录。旧侧为原始 4.7.0.8 TPZ 配套运行时和 4.7 导出的项目 PCK。新侧为当前源码、本地模板和内置「小游戏」平台。先完成 [自动化对照](acceptance.md)，确认所有应用文件的哈希、分包清单和 SDK 相同。每次升级都要重新执行本节。禁止沿用上次截图、替换打包文件来迁就结果，或把 Chromium 宿主和 Node 的结果算成微信实测。

## 实测环境

1. 从输出根目录的 `audio` 组开始。在一个空白目录中复制两端，观察脚本只写副本。使用同一个有权限的小游戏 AppID 或同样的游客设置、基础库和机型。真实 AppID 只放在本地临时配置或 `WX_MINIGAME_APP_ID` 环境变量，避免通过命令行参数和日志传递。不得在最终模板中带入 TPZ 的示例 AppID。
2. 打开包含 `game.js` 和 `game.json` 的根目录。确认 `compileType=game`，游客的 `isGameTourist=true`，正式 AppID 为 false。检查私有配置，**亲眼核对标题栏「小游戏模式」和模拟器真正显示的画面**。看到小程序、找不到 app.json、等待信任、白屏、只返回 CLI 成功，均不能算通过。不要添加 app.json。信任和登录由用户处理。禁止上传、预览发布或关闭主机安全检查。
3. 记录完全默认的首次结果。Stable 2.01.2510290 在启用「将 JS 编译成 ES5」时可能在引擎分包内插入无法解析的 `@swc/runtime` 或 `@babel/runtime` 导入。只允许在旧版**测试副本**把 `setting.es6`、`setting.enhance` 设为 false。新导出必须已经关闭这两项，私有配置不得重新打开。验证其他编译设置仍与参考匹配，不改 TPZ 或旧项目。保存报错和处理后的两轮结果。
4. 参考机型为 iPhone 12/13 (Pro)，逻辑画布 390 × 844，DPR 3，WebGL2 物理画布 1170 × 2532。两端基础库一致，本轮为 3.15.2。逐一打开项目，另一份关掉，避免音频串音。做性能对比时先停下编译任务，在相同缓存条件下交错重复运行。冷启动与热重编分组，首次回调耗时不代表手机启动耗时。

**重开时也要重新核对产品类型。** 已经跑过小游戏的目录换 AppID 或重开，工具仍可能改按小程序启动。若标题栏为「小程序模式」，立即关闭该项目窗口。该下拉菜单可能只有小程序、插件和多端应用，无法直接切成小游戏。等待原窗口彻底退出，用两份完全相同的游客配置（`touristappid`、`isGameTourist=true`、`compileType=game`）从小游戏入口打开，或选用当前账号有权限的小游戏 AppID。不要从旧 TPZ 搬来样例 AppID。只有同时看到「小游戏模式」、小游戏运行时和游戏画面才开始操作。旧窗口退出前 CLI 可能报告 open 成功但没有实际窗口。

## 采集

Windows 上安装可选验收依赖 `Pillow` 和 `pycaw`，无需给引擎添加这些依赖。在两个终端从仓库根目录运行以下命令。两个终端设置同样的 `WX_RESULTS` 和新的 `WX_CAPTURE`，后者必须在导出目录外。先运行第一个终端，再运行第二个。

~~~powershell
$dt = "platform/web/wechat/tests/devtools"
python "$dt/capture.py" --pairs "$env:WX_RESULTS/audio" --output "$env:WX_CAPTURE" --sides old new debug --seconds 5400
~~~

~~~powershell
$dt = "platform/web/wechat/tests/devtools"
python "$dt/peak_meter.py" "$env:WX_CAPTURE/peaks.csv" --seconds 5400
~~~

按顺序用开发者工具打开 `$env:WX_CAPTURE/old`、`new`、`debug`。保存每个会话的 `observations/<毫秒时间戳>-<侧别>`。采集器仅在 127.0.0.1 的临时端口接收真实回调、画布 PNG 和筛选过的控制台记录。观察脚本在游戏入口前加载，调用原生 API 并透传结果。不要设置 `__godotXAudit` 或自动调用项目按钮信号。电平记录只读取 wechatdevtools.exe 的 Windows 音频会话，不录音，不改变音量。没有会话时记 -1，不能当作静音。若本机不允许采集，保持安全设置，保留人工截图并明确缺失的指标。

## 第一轮，主场景、交互和分包

- 等待「引擎初始化中」结束和初始背景音真正响起，检查控制台，至少运行 300 帧。不得有缺模块、entropy、证书、脚本、WASM、资源或音频错误。以 `game.js` 入口前开始计时，记录 `Engine has started!` 后第一次 `gl.flush`，在转 PNG 前打时间戳。核对加载器进度 1、字体、说明、按钮、分辨率、动画持续刷新。该项目的背景随时间变化，整张首帧哈希不能替代视觉检查。比较说明区域 [264, 1004, 907, 1520) 的逐通道最大差，参考机型容差 5/255。不得因场景错位放宽。
- 在模拟器中实际依次点「知道了、静音、恢复、暂停、短音效、播放」，每个动作间隔至少 4 秒。首次应关闭弹窗，不能进入短音频页。该项目的「暂停」实际调用 stop。必须在没有背景音时单独测一次短音效。分别将主滑块和背景音滑块点到逻辑坐标 (198, 798) 和 (162, 812)，各留 4 秒。参考增益依次为 0、0.1、0.051、0.102。核对真实输出、实际静音区间、重播、短音频结束事件和声道数。48 kHz 下 dao.mp3 应为 30,719 帧。必须扣除 MP3 编码延迟和末尾填充。只核对峰值会漏掉多出的 3,135 帧。相同设备、系统音量和单独播放区间下，比较短音效、各组连发、内嵌音乐重播与循环后相同段落的输出峰值。考虑 20 毫秒采样间隔，校验器允许较大峰值的 10% 以内偏差。触及电平表上限时单独标记，不能据此证明音质无失真。
- 左右各点一次文本和图片读写，核对写入的随机值与读回值、两种路径的 128 × 128 图像及两张预览。记录 PNG 字节数。SVG 导入器可能导致抗锯齿边缘有所变化，需单列差异，并比较两张预览的非透明主体区域。基准机型使用 [239, 803, 414, 962) 和 [738, 794, 919, 945)，逐通道最大差 1/255。点「输入文字测试」，在微信原生输入框输入 `Godot47测试` 并点完成。确认游戏内文字只出现一次。4.7.0.8 首次聚焦有时自动收起键盘，记录后可再点一次。新侧必须一次点击就能保持键盘，不得出现抢先完成。
- 让背景音完整自然循环一次，播放计时应从接近 157.15 秒回到开头并继续，不能手动 seek。然后点「进入分包」。检查真实的 `wx.loadSubpackage` 成功、0 到 100 的进度、`pack_mounted`、`PARITY_SECOND_SCENE`、背景音暂停和旋转图标。与旧侧对比切换后第 4、第 22 个提交帧，两组对应帧的像素都要相同，两帧之间必须有动画变化。

## 第二轮，播放器池

冷启动或重新编译，生成独立会话。关闭弹窗，点上方「短音频回归」。确认背景音已停，按界面顺序逐行点击 Master、静态总线、动态总线的 Sample 单播与八连发，再点 Stream 动态总线八连发，最后点重置、返回。每次等待至少 4 秒。核对 27 次 Sample 启动与结束、各组八个不同播放器、真实输出、Stream 回调、每组结束后的归零、重置和返回后的背景音。逐像素对比初始化、七次测试、重置这九个状态的 PNG。对照时保留源工程的字体和布局，示例单独修改后的结果另列。

## 第三轮，切前后台、网络和存档

对两端重新启动，进入主界面后等待至少 300 帧。点右上角胶囊的圆形关闭按钮，在模拟器的场景选择画面停留至少 5 秒。使用相同的场景值重新进入，观察实际的 hide、show 回调、游戏刷新及返回前后的会话电平。然后依次点「知道了、暂停、短音效、网络请求测试」，每次间隔至少 4 秒。检查单次短音效的每声道全量 PCM 校验值。该项目的网络按钮请求 httpbin.org，需在允许该测试请求的环境中执行，验收只记录结果码 0 和状态码 200，不采集正文、凭据或响应头。网络不通须按实际情况报告。不得关闭域名校验来使检查通过。

首次存档需要预热一次。确认日志只记录读取的计数值，按旧、新顺序重开后相邻两次应递增 1。每一轮使用同样的 AppID 和存储环境，避免同时开两份工程。外置音频在当前工具中可能在后台继续出声，应记录实际行为，并与同环境基准对照。不要将该行为套用到内嵌 Web Audio 或手机。

## 第四轮，项目默认的内嵌音频

重新运行采集命令，把 `--pairs` 指向 `$env:WX_RESULTS/clean`，换用新的采集根目录与电平文件。确认预设关闭长音频外置，保留两个场景的测试日志。按照第三轮操作完成切前后台，返回后依次点「知道了、静音、恢复、暂停、短音效、播放」，各等至少 4 秒。让重播自然跨过 157.153 秒的循环点并再等至少 10 秒。点「进入分包」后观察 5 秒以上。

检查隐藏时 Web Audio 时钟挂起和静音，返回后恢复。48 kHz 双声道下背景音应为 7,543,327 帧，短音效 30,719 帧。观察器遍历两声道所有 Float32 位模式，保留每声道校验值。长音频在重播后才计算，避免阻塞首帧。旧运行时可能在结束回调另起音源，新运行时可使用原生循环。核对跨周期的实测输出、解码内容、场景退出后的静音和分包动画，不要把内部节点个数或上下文时间当作播放证据。

## 第五轮，交错测量首帧与分包

使用第一轮的 `audio` 组和设备条件，在没有编译任务的情况下按旧版、Release 交错执行至少三组。每次重新打开单个项目，保持相同的缓存策略，不重编、中断或切到后台。等 300 帧后只点「知道了」和「进入分包」。记录每次入口至首帧、引擎包、场景包和点击至场景就绪的毫秒数、中位数及每次存档计数。先用旧版、再用新版的一对会话单独校验，两个会话之间不得运行该存档的其他副本。时长变化要保留原始数值和负载背景，切勿将采集工具本身的开销归入手机实测。

## 第六轮，分包错误与重试

在新的隔离副本执行以下命令。这一轮有意发起错误请求，不能与正常场景混用。拒绝用假回调或屏蔽错误的方式通过。

~~~powershell
$tests = "platform/web/wechat/tests"
python "$tests/compare_release.py" --project "$env:WX_PROJECT" --output "$env:WX_RESULTS/retry" --baseline "$env:WX_TPZ" --editor47 "$env:GODOT_47" --editor "$env:GODOT_X" --audio --retry-probe
if ($LASTEXITCODE) { throw "Retry fixture export failed" }
python "$tests/devtools/capture.py" --pairs "$env:WX_RESULTS/retry" --output "$env:WX_RETRY" --sides old new --seconds 1200
~~~

给 WX_RETRY 指定新的目录，在另一终端同时采集电平。两端各自关闭弹窗，分三次点「进入分包」。先请求未声明的包名，再请求合法包内不存在的文件，最后请求真实文件。均由小游戏运行时处理，失败后等记录到「分包加载失败」才重试，动作之间至少 4 秒。4.7.0.8 会把读取失败误记为进度 100 和加载完成，随后项目报告挂载失败。保留旧侧诊断。新侧前两次必须各回调失败一次，不允许进度误报完成、Promise 拒绝未处理、JSBridge 异常、提前停音乐或悬挂。第三次仅有一次挂载、一次切场景，画面应与旧侧重试成功后相同。故障用例只容许有意触发的失败回调和对应项目警告，正常用例不放宽。

~~~powershell
$csv = "$env:WX_RETRY/peaks.csv"
python "$tests/devtools/verify.py" --retry --old "$env:WX_OLD_RETRY" --new "$env:WX_NEW_RETRY" --old-meter "$csv" --new-meter "$csv" --report "$env:WX_RETRY/retry.json"
if ($LASTEXITCODE) { throw "Retry comparison failed" }
~~~

## 校验和交付

用前五轮会话的实际目录替换变量。执行每一对检查时都使用同一版本的观察脚本。下例的 `WX_OLD` 和 `WX_NEW` 是主场景目录，带 `_POOL` 后缀的是第二轮。其余后缀 LIFE、EMBED、TIMING 对应第三至第五轮，WX_EMBEDDED 是第四轮采集的根目录，WX_PAIR 是当前组的唯一名称。若分时采集，分别传入对应的 CSV。结束后在采集根目录创建 STOP 或在两个终端按 Ctrl+C。

~~~powershell
$dt = "platform/web/wechat/tests/devtools"
$csv = "$env:WX_CAPTURE/peaks.csv"
python "$dt/verify.py" --old "$env:WX_OLD" --new "$env:WX_NEW" --old-meter "$csv" --new-meter "$csv" --report "$env:WX_CAPTURE/main.json"
if ($LASTEXITCODE) { throw "Mini Game comparison failed" }
python "$dt/verify.py" --pools --old "$env:WX_OLD_POOL" --new "$env:WX_NEW_POOL" --old-meter "$csv" --new-meter "$csv" --report "$env:WX_CAPTURE/pools.json"
if ($LASTEXITCODE) { throw "Audio pool comparison failed" }
python "$dt/verify.py" --lifecycle --old "$env:WX_OLD_LIFE" --new "$env:WX_NEW_LIFE" --old-meter "$csv" --new-meter "$csv" --report "$env:WX_CAPTURE/lifecycle.json"
if ($LASTEXITCODE) { throw "Lifecycle comparison failed" }
$embedded = "$env:WX_EMBEDDED/peaks.csv"
python "$dt/verify.py" --embedded --old "$env:WX_OLD_EMBED" --new "$env:WX_NEW_EMBED" --old-meter "$embedded" --new-meter "$embedded" --report "$env:WX_EMBEDDED/embedded.json"
if ($LASTEXITCODE) { throw "Embedded audio comparison failed" }
python "$dt/verify.py" --timing --old "$env:WX_OLD_TIMING" --new "$env:WX_NEW_TIMING" --old-meter "$csv" --new-meter "$csv" --report "$env:WX_CAPTURE/$env:WX_PAIR.json"
if ($LASTEXITCODE) { throw "Timed startup comparison failed" }
~~~

对 Release 和 Debug 分别记录完成范围。修复后用最新源码重建对应模板，重新导出，再在工具里重复发生问题的操作。最后用无采集脚本、无场景探针的同一项目启动两端，验证主界面、短音效、分包场景。核对正式交付包不含测试探针、临时端口、实际 AppID 和临时配置。采集目录禁止作为发布包。归档前检查截图和日志，并脱敏。

用下列命令重做无探针对照。使用新目录，不向已经通过的两份工程写文件。此模式仍会隔离旧版编辑器插件、设置导出预设和去掉两侧相同的历史生成清单。核对两端 `inputs.json` 中所有文件与原工程逐字节相等，尤其是 `main.gd` 和 `subpack/second.gd`。只在旧版测试副本应用前述两项编译兼容设置，双端保持相同的 AppID 条件。不要用 `capture.py` 覆盖这份无探针结果。可单独记录进程电平。

~~~powershell
$tests = "platform/web/wechat/tests"
python "$tests/compare_release.py" --project "$env:WX_PROJECT" --output "$env:WX_RESULTS/unmodified" --baseline "$env:WX_TPZ" --editor47 "$env:GODOT_47" --editor "$env:GODOT_X" --audio --no-scene-probe
if ($LASTEXITCODE) { throw "Unmodified project export failed" }
python "$tests/compare_release.py" --project "$env:WX_PROJECT" --output "$env:WX_RESULTS/plain-default" --baseline "$env:WX_TPZ" --editor47 "$env:GODOT_47" --editor "$env:GODOT_X" --no-scene-probe
if ($LASTEXITCODE) { throw "Unmodified default export failed" }
~~~

凡是仅在桌面微信开发者工具完成的测试，结论限定于该版本、基础库和模拟机型。iOS、Android 真机、GLX、审核包体与网络环境按 [总验收标准](acceptance.md) 另列，不得推断为已经通过。
