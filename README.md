<div align="center">

<img src="assets/icons/128x128@2x.png" width="128" alt="ClaudeDeck 图标">

# ClaudeDeck

**Claude Code CLI 的 Windows 桌面界面**

多会话并行，claude 可以跑在本机、容器或远程主机上，互相隔离

[![最新版本](https://img.shields.io/github/v/release/chengzhirenchaoshuai/ClaudeDeck?label=%E7%89%88%E6%9C%AC&color=F7A6B6)](https://github.com/chengzhirenchaoshuai/ClaudeDeck/releases/latest)
[![许可证](https://img.shields.io/github/license/chengzhirenchaoshuai/ClaudeDeck?label=%E8%AE%B8%E5%8F%AF%E8%AF%81&color=6CCB8B)](LICENSE)
![平台](https://img.shields.io/badge/%E5%B9%B3%E5%8F%B0-Windows%2010%2B-2A2730)
![Tauri 2](https://img.shields.io/badge/Tauri-2-F6C25B)

[下载](https://github.com/chengzhirenchaoshuai/ClaudeDeck/releases/latest) · [更新日志](CHANGELOG.md) · [接入 API 提供商](docs/自定义API配置教程.md) · [开发指南](docs/开发指南.md)

</div>

> [!NOTE]
> 个人自用项目，非 Anthropic 官方产品。基于 [TOKENICODE](https://github.com/yiliqi78/TOKENICODE) 及其分支 [TOKENICODE DeepSeek Alpha](https://github.com/mistydew/tokenicode-deepseek-alpha) 修改，已独立维护，不再合并上游。

## 三种运行模式

在「设置 → 会话」顶部选择 claude 在哪里运行，点对话区左上角的模式标签可直接打开：

```mermaid
flowchart LR
    A["ClaudeDeck<br/>Windows 桌面"]
    A -->|直接启动| B["直装<br/>本机的 claude"]
    A -->|docker exec 或 SSH| C["容器<br/>容器里的 claude"]
    A -->|SSH| D["远程主机<br/>Windows / Linux"]
```

- **各记各的**：会话、工作目录、模型、思考档位和权限模式按环境分开保存，切换后各自恢复。
- **不会退回本机**：容器或远程主机连不上时只报错，不会悄悄改在本机运行。
- **使用对方的配置**：容器和远程主机用自己的登录信息与配置，本机的 API 提供商设置不会带过去。

## 功能

**对话**

- 多标签页并发运行，流式显示回复、思考过程和工具调用
- 权限请求、提问和计划审阅以卡片形式处理，运行中可切换权限模式与模型
- 回退到之前的轮次，可只恢复对话、只恢复代码或全部恢复
- 后台任务面板，可查看输出、单独停止；额度恢复后可自动继续

**会话与文件**

- 直接读取 CLI 的会话记录，按项目分组，支持搜索、置顶、归档、项目备注和自动标题
- 会话可导出为 Markdown 或图片
- 文件树、变更标记、代码编辑器、HTML / 网页预览，文件可拖出窗口
- 顶栏显示 Git 分支与未提交改动

**模型与扩展**

- 内置 Anthropic、DeepSeek、智谱 GLM、Kimi、MiniMax、通义千问、OpenRouter、小米 MiMo 预设，也可自定义
- 对接 Ollama 本地模型
- 斜杠命令、命令面板、Skills、MCP 服务器和插件管理

**用量与网络**

- 用量统计、5 小时 / 每周限额、上下文占用，自动压缩阈值可调
- 检测代理与防火墙状态，默认在代理不可用时禁止直连

**桌面体验**

- 9 套浅色 / 深色主题，自定义背景，中英文界面
- 系统通知、任务栏未读角标、最小化到托盘、应用内更新

### 权限模式

| 模式 | 对应的 CLI 模式 |
|---|---|
| 标准自动 | `acceptEdits` |
| 询问 | `default` |
| 计划 | `plan` |
| 智能自动 | `auto` |
| 全自动 | `bypassPermissions`（跳过权限确认，谨慎使用） |

### 快捷键

| 按键 | 作用 |
|---|---|
| `Ctrl+K` | 命令面板 |
| `Ctrl+Tab` | 在最近两个会话之间切换 |
| `Ctrl+=` / `Ctrl+-` / `Ctrl+0`、`Ctrl+滚轮` | 放大 / 缩小 / 恢复默认大小、滚轮缩放 |
| `Ctrl+S` | 保存正在编辑的文件 |

## 安装

需要 Windows 10 或以上。从 [Releases](https://github.com/chengzhirenchaoshuai/ClaudeDeck/releases/latest) 下载：

| 文件 | 说明 |
|---|---|
| `ClaudeDeck_<版本>_x64_en-US.msi` | 安装版 |
| `ClaudeDeck_<版本>_x64_portable.exe` | 免安装版，直接运行；需要系统已有 WebView2（Windows 11 自带） |

首次启动会检查 [Claude Code CLI](https://code.claude.com/docs)，没装时向导会引导安装和登录；只用容器或远程主机的话，可以直接去添加主机，不必在本机安装 CLI。

有新版本时顶栏会出现更新按钮，两种版本都能在应用内更新。

## 连接容器和远程主机

在「设置 → 容器与远程」添加主机，再点「测试连接」逐步检查。

| 连接方式 | 适用 | 前提 |
|---|---|---|
| docker 直连 | 本机 Docker 上的 Linux 容器 | 容器已启动；填写容器名和平时运行 claude 的用户 |
| SSH | 容器、远程 Windows 或 Linux 主机 | 系统 ssh 能免密登录 |

- 对方环境里要先装好并登录 Claude Code CLI。
- Linux 环境建议安装 PowerShell 7（`pwsh`）：没有它仍可对话，但会话列表、用量统计、文件浏览等不可用。
- 本机目录已挂进容器时，可以登记「目录映射」，文件由本机直接读写，会话里的宿主机路径也能点开。
- docker 直连暂不支持用 VS Code 打开。

## 从源码运行

需要 Node.js、pnpm 和 Rust 工具链：

```bash
pnpm install
pnpm dev:app    # 开发版，可与正式版同时运行
pnpm release    # 打包到 release/，需要更新签名私钥
```

架构、发布步骤和排查入口见[开发指南](docs/开发指南.md)。

**技术栈**：Tauri 2 · React 19 · TypeScript · Tailwind CSS 4 · Zustand 5 · TipTap 3 · CodeMirror 6 · Vite 7 · Rust

## 许可证与致谢

[Apache License 2.0](LICENSE)。本项目是修改后的再分发版本，原作者署名与修改说明见 [NOTICE](NOTICE)。

- [TOKENICODE](https://github.com/yiliqi78/TOKENICODE)（TinyZ）：原始项目
- [TOKENICODE DeepSeek Alpha](https://github.com/mistydew/tokenicode-deepseek-alpha)：中间分支
- [Claude Code](https://code.claude.com/docs)（Anthropic）与 [Tauri](https://tauri.app)
