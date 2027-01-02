---
name: godot-x-sync
description: 同步 godotengine/godot 官方分支到 Godot-X，预检并解决引擎冲突，升级微信小游戏 WebAssembly 运行时、原生导出器和本地模板。适用于官方 master 跟进或同系列稳定分支维护。
---

# Godot-X 同步流程

先用 git remote -v 确认远端角色。这里 upstream 指向 godothub/godot-x，origin 指向 godotengine/godot。其他克隆可能反过来。按实际映射传参。主线同步 main 与 master，维护线要明确指定同一系列，例如 upstream/4.8 与 origin/4.8。若目标分支尚无微信移植，先定位包含移植的提交，再单独规划回移。

## 预检与合并

在仓库根目录执行以下预检。它只使用两条远端跟踪分支上的提交，未提交的工作和本地功能分支不会加入合并。

    python .agents/skills/godot-x-sync/scripts/sync.py --fetch --base upstream/main --source origin/master

记录两个 SHA、合并基点、双方修改的文件及重点检查清单。预检用 git merge-tree，返回 1 可能代表冲突，其他错误先检查 Git 输出。已经包含官方提交时不要新建分支。需要实际合并时使用刚检查过的跟踪分支，不再 fetch。

    python .agents/skills/godot-x-sync/scripts/sync.py --base upstream/main --source origin/master --prepare ../godot-x-review

脚本在新的工作树建立 sync/godot-<sha>，执行无自动提交的合并。已有同名分支时先检查 git worktree list，恢复原先的任务。后续命令切换到新目录。对冲突文件分别查看 git show :1:路径、:2:路径和 :3:路径。保留新版官方接口，在新版入口重新接入下列差异。不要用旧版整文件覆盖官方代码。

## 即使自动合并成功也要核查

- platform/web/SCsub 与 detect.py 负责选择 wechat=yes。普通 Web 编译保留官方线程、SIMD、JS 和 ZIP。核对官方 .github/workflows/web_builds.yml 中的 Emscripten 版本，以及平台配置、构建后缀、导出方法和模板标记。
- platform/web/wechat/js 在链接期扩展官方库。逐项比对 GodotAudio 的驱动协议和暂停参数、GodotFS 挂载、MEMFS 节点、GodotRuntime 整数、输入回调和 display swap。模板入口要能通过 WXWebAssembly 加载实际的 .wasm.br 文件。不要恢复基于压缩 JS 字符串匹配的发布后补丁。
- 检查 GDExtension 加载、GLES3 查询和九宫格入口的编译条件。仅有匹配工具链的外部 GLX 库时构建可选路径，标准 WebGL2 保持独立可用。不要提交二进制 SDK。
- 对照 EditorExportPlatform 和 Web 导出器的最新接口，核对注册、通知、错误返回、预设键、debug/release 查找和输出目录。保留已有「小游戏」预设。本地导出不读取远端 Release 或插件缓存。

## 验收

按 platform/web/wechat/README.md 执行本地构建和验证，分别覆盖普通 Web 与微信模板。运行完整导出测试，确保用本次工作树的编辑器和 ZIP。同步时更新必要的兼容性文档和断言，不通过删除断言来解决失败。缺少真机或匹配的 GLX 时单列未验证项目。

检查 git diff --name-only --diff-filter=U 为空、git diff --cached --check、git diff --check 以及 git status。仅暂存解决冲突和本次升级的文件。需要落地时保留官方历史的合并提交，向 Godot-X 提交同步 PR 时选择保留提交历史的合并方式。压缩整个上游同步会破坏下次 merge-base。报告两个 SHA、人工决策、验证命令、未验证项和建议 PR 标题。远端操作遵循用户授权。
