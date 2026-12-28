# CLAUDE.md

ClaudeDeck：Claude Code CLI 的桌面 GUI（个人自用，fork 自 TOKENICODE，不再合并上游）。
Tauri 2 + React 19 + TypeScript + Tailwind CSS 4 + Zustand 5，pnpm。**本机应用只支持 Windows**，不要加回 macOS/Linux 分支；远程模式的远端主机可以是 Windows 或 Linux，`remote.rs` 等处按远端平台分支的代码是有意保留的，不要删。
模块划分、数据目录、排查入口、发布步骤见 `docs/开发指南.md`；README 只写给使用者看，功能有增减时两边各改对应部分。

## 命令

```bash
pnpm dev:app                       # 开发版，可与正式版同时运行
pnpm release                       # 打包，MSI + 免安装版 exe 收集到 release/
pnpm build                         # tsc + vite build
pnpm vitest run                    # 测试在 src/**/__tests__/
cd src-tauri && cargo check && cargo clippy
scripts/bump-version.sh <版本号>    # 同步三处版本号
```

## 关键约束

- **IPC**：前端调后端一律经 `src/lib/tauri-bridge.ts`。后端命令按领域放在 `src-tauri/src/commands/`，新模块用 `use crate::*;`，条目用 `pub(crate)`。
- **CLI 进程**：首条消息由 `start_claude_session` 启动 CLI，之后的消息、权限响应（`can_use_tool`）、`set_permission_mode`/`set_model`/`interrupt`/`rewind_files` 都走 stdin 上的 SDK 控制协议，不新建进程。模式映射 `code/ask/plan/auto/bypass` → `acceptEdits/default/plan/auto/bypassPermissions`。
- **流解析**：`useStreamProcessor.ts` 按 stdinId 路由到标签页，分发给 `src/hooks/stream/handlers/`，前后台共用；依赖 InputBar ref、`agentStore` 或当前选中标签页的操作要用 `isForeground` 限定。消息类型见 `src/lib/stream-message.ts`：**实时 stream-json 用蛇形字段，磁盘 JSONL 用驼峰**，不要混用。
- **多标签页**：`chatStore` 的方法都带 `tabId`；`agentStore` 只存当前标签页，切换时 `saveToCache`/`restoreFromCache`；后台会话按 `sessionStore.stdinToTab` 路由。
- **状态持久化**：`settingsStore` 存 localStorage（version 33），改结构必须加迁移。
- **运行模式**：直装 / 容器 / 远程主机。唯一依据是 `settingsStore.activeEnv`（`local` 或主机 id），模式由 `src/lib/run-env.ts` 的 `runModeOf` 按主机配置的 `kind` 推导，不要另存。判断路径或会话属于哪个环境一律用 `envOfPath` / `isInEnv`；切换环境走 `lib/remote.ts` 的 `switchEnv`。`setWorkingDirectory` 会清空不属于当前环境的目录，`start_claude_session` 再核对 `run_env` 与 cwd，不一致就拒绝启动：**任何情况下都不能从容器 / 远程主机退回本机运行**。工作目录、模型、思考档位、权限模式、跟随 CLI、1M 上下文、压缩阈值按环境存在 `envPrefs`，加新的按环境设置要同时改 `EnvPrefs`、`setActiveEnv` 和迁移。判断「是不是本机」用 `activeEnv === LOCAL_ENV`，不要用 `isRemotePath(workingDirectory)`：容器里还没选目录时它是空串。界面上写环境名用 `envLabel` / `useRunMode`。设置页按作用范围分组、随运行模式增减（`src/lib/settings-tabs.ts`），对当前模式不起作用的项不显示。
- **远程主机**：项目路径 `ssh://<主机别名>/<远端路径>`，经系统 ssh 在远端运行，不注入本机服务商配置。URI 里的路径不带开头的 `/`：以盘符开头（`C:/...`）是 Windows 路径，否则是 Linux 绝对路径（转回远端路径时补 `/`）。主机配置的 `platform` 区分远端平台：Windows 一律经 `powershell -EncodedCommand`；Linux 启动会话用 sh（`cd ... && exec claude ...`），会话列表等辅助脚本用 `pwsh`（PowerShell 7）。每台主机还有「网络方式」（`auto` 探测注入代理 / `transparent` 不注入任何代理变量 / `fixed` 手动地址）。设计与验收见 `docs/远程Linux主机适配建议.md`。
- **API 提供商**：只对本机会话生效，经 `ANTHROPIC_BASE_URL` 等变量注入 CLI，不做协议转换，所以地址必须是 Anthropic 兼容接口且不带 `/v1`；`apiFormat` 只影响测试连接和 Skills 翻译。
- **docker 直连**：容器主机的 `transport` 为 `docker` 时走 `docker exec`（`remote_docker.rs`），项目路径仍是 `ssh://<主机 id>/...`（只是环境标识）。远端命令一律经 `remote::exec_command` 按连接方式分派，不要直接用 `ssh_command`；必须带容器用户，失败时不退回 ssh 或本机。
- **窗口**：主窗口 `create: false`，新窗口也必须在后端用 `data_directory` 创建（数据目录见 `app_paths.rs`）。
- **Windows**：`.cmd`/`.bat` 经 `cmd /C` 启动，子进程加 CREATE_NO_WINDOW。
- 用户文案全部走 `src/lib/i18n`（zh/en，默认 zh）：词条按 key 前缀分在 `zh/<领域>.ts`，`en/` 下同名文件逐条对应（`satisfies` 约束，缺漏编译报错）；新前缀要在两边同一领域文件里加。后端给用户看的报错不写死中文：用 `err_code!` / `err_detail`（`src-tauri/src/errors.rs`）生成 `ERR:<代码>:<参数>`，`tauri-bridge` 的 invoke 和对话里的 stderr 按 `backendErr.<代码>` 翻译（`src/lib/backend-error.ts`），新错误码要在 `zh/en/common.ts` 加词条（`backend-error-coverage.test.ts` 会检查）。素材放 `assets/`。
- 残留的 `tokenicode` 命名（事件名、`tokenicode_session_names.json`、`.tokenicode/tmp`）用于兼容用户数据，不要改名。
- **CSS 前缀**：`backdrop-filter` 等只写标准写法，不要手写 `-webkit-` 版本。两条都写时 Lightning CSS 只保留 `-webkit-` 那条，而 WebView2 不认它，正式版里效果会整个失效（毛玻璃踩过）。
- **换行符一律 LF**（`.bat/.cmd/.ps1` 除外）。Python 改文件用 `read_bytes()/write_bytes()` 或 `open(..., newline="")`；改完用 `git ls-files --eol | grep w/crlf` 自查。

## 调试开发版 UI

用户可能正用正式版 ClaudeDeck 作为当前 Claude Code 的界面：

1. **绝不杀正式版进程**（`target/release` 或安装目录下的 `claudedeck.exe`），只按 `target/debug` 路径或 PID 结束开发版。
2. 用 `pnpm dev:app` 启动（`tauri.dev.conf.json` 覆盖 identifier，避开单实例），无需改 `tauri.conf.json`。
3. 开发版与正式版共用 `config/`，测试时不要误改真实配置。
