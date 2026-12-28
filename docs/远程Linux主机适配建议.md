# 远程模式支持 Linux 主机：整改建议

> **状态：已实现（v1.9.0 起，目录映射自 v1.9.1）。** 一至七节是动手前的分析与方案，其中「现在」指当时的代码；实际做法与出入见第八、九节。v2.0.0 起容器还可以用 docker 直连，见 `src-tauri/src/commands/remote_docker.rs` 开头的说明。

> 写于 2026-12-24，起因是用远程模式连接本机 GoldCage 容器（Docker 里的 Debian 桌面）失败。下文的现象、命令和路径都是当天实测的结果；标「需实测」的是推断，动手前先验证。同日已合并 ClaudeDeck 侧对照代码的评审意见（前端路径处理 3.8、主机保存覆盖字段、平台识别规则、错误提示放在前端翻译等）。

## 一、现象与原因

### 1.1 现象

在「远程主机」页添加 GoldCage 容器（连接目标 `goldcage`，端口 2222），点「测试连接」和「查看远端配置」都报错：

```
bash: line 1: powershell: command not found
```

这时 SSH 已经连上，认证也通过了，失败出在远端执行命令这一步。

### 1.2 实际发给远端的命令

在容器里放了一个只记录参数、不执行任何东西的假 `powershell`，抓到的调用是：

```
powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand <UTF-16LE 的 Base64>
```

解码后：
- 「测试连接」：`PS_ASCII_HELPER` 加上 `& claude --version`
- 「查看远端配置」：`PS_ASCII_HELPER` 加上读取 `<配置目录>/tokenicode_archived_sessions.json`（对应 `read_remote_json_file`）

### 1.3 根本原因

`src-tauri/src/commands/remote.rs` 从设计上就假定远端是 **Windows 加 Windows PowerShell 5.1**（文件开头的注释写明了是"在远端 Windows 主机上运行 claude"）。所有远端操作都经 `powershell_command()` 或 `encode_powershell()` 包装，固定调用 `powershell`。另外还有不少只在 Windows 上成立的写法：

| 位置 | Windows 专用的写法 |
|---|---|
| `build_remote_claude_command` | `remote_path.replace('/', "\\")`；用 `cmd /c --% claude ...` 启动；`quote_cmd_arg` 按 cmd 规则加引号 |
| `REMOTE_PROXY_DETECT` / `REMOTE_PROXY_APPLY` | 探测 `127.0.0.1:7890/7897/6152/1080`，找到就注入 `HTTPS_PROXY` 等变量 |
| `REMOTE_NET_STATUS` | `curl.exe`、`--ssl-no-revoke`（Schannel 专用）、防火墙 COM `HNetCfg.FwPolicy2`、注册表里的系统代理 |
| `SCAN_TREE_SCRIPT`、`SCAN_SKILLS_SCRIPT`、`prepare_remote_tmp_dir`、`remote_paths_exist_batch`、`probe_remote_git`、`delete_remote_session` 等，以及约第 1246、1319、1440、1474、1530、1690、1743 行 | 路径统一换成反斜杠，拼接时用 `\` |
| `delete_remote_session` | 判断目标是否在 projects 目录内用 `OrdinalIgnoreCase`（不区分大小写），Linux 文件系统区分大小写 |
| `to_uri` | 远端路径直接拼在 `ssh://<主机>/` 后面，Linux 绝对路径会变成双斜杠 `ssh://goldcage//workspace/...` |
| `LIST_TERMINAL_SESSIONS_SCRIPT` | 用 `StartTime.ToFileTimeUtc()`（Windows FILETIME）和 CLI 写的 `procStart` 比对，Linux 上 CLI 写的格式不一定相同 |
| `remote_terminal_args` | `powershell -NoLogo -NoExit -EncodedCommand`，用 `Set-Location` 切目录 |
| `vscode_remote_path` | 处理盘符（`C:` 转小写） |
| 前端 `RemoteTab.tsx` | 路径输入框的占位文字是 `C:/Users/me/proj`（词条 `remote.pathPlaceholder`）；报错原样显示 stderr；保存时只发 4 个字段 |
| 前端 `src/lib/remote.ts` | `remoteUri` 去掉路径开头的 `/`；`remoteNativePath` 把 `/` 全换成 `\`；`toSessionFilePath` 只认带盘符的绝对路径，详见 3.8 |
| 前端 `src/lib/resume-command.ts` | 生成 PowerShell 语法的 `Set-Location -LiteralPath '...'; claude --resume ...` |

### 1.4 已经确认没问题的部分

- `session_process.rs` 启动远程会话时只注入 `CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING`、`CLAUDE_CODE_ENTRYPOINT`、`CLAUDE_CODE_MAX_OUTPUT_TOKENS`、`CLAUDE_CODE_EFFORT_LEVEL`、`CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION` 这几个变量，**不带本机的服务商配置**（与 CLAUDE.md「不注入本机服务商配置」一致）。这一点对 GoldCage 很关键，必须保持
- `ssh_command` 的公共选项（`BatchMode`、`accept-new`、`-p`、`-i`）对 Linux 同样适用

## 二、方案选择

远端操作分两类，分开处理：

| 类别 | 包括 | Linux 上的做法 |
|---|---|---|
| **启动会话**（核心） | `build_remote_claude_command`：切目录、设环境变量、启动 claude，之后整个会话的 stdin/stdout 都走这条连接 | **用 sh 直接执行，不经 PowerShell**：`cd '<路径>' && export K='V' && exec claude '<参数>' ...`。Windows 套 PowerShell 是为了绕开"远端默认 shell 不确定"和"cmd 会弄坏引号"两个问题，Linux 上都不存在 |
| **辅助功能** | 会话列表、用量统计、查看远端配置、会话改名和归档、附件上传前的准备和存在性检查、文件树、技能扫描、Git 探测、网络与安全检测 | **用远端的 `pwsh`（PowerShell 7）跑现有脚本**，只把 Windows 专用的片段按平台分支 |

为什么辅助功能不也改成 sh：这些脚本有十几个，其中解析 JSONL 的（会话列表、用量统计）用 sh 写很麻烦，还要依赖 jq 或 python，而且以后要维护两套脚本。用 pwsh 的话，一套脚本两个平台都能用。

**前提**：远端要装 `pwsh`。**GoldCage 已经装好了**（v7.7.1，2026-12-24）；其他 Linux 主机需要用户自己装。远端没有 pwsh 时，启动会话照样能用（走 sh），辅助功能显示"远端未安装 PowerShell 7，会话列表等功能不可用"，不要整个主机都报错。

实测数据（GoldCage，2026-12-24）：经 ssh 调一次 `pwsh -EncodedCommand` 跑辅助脚本，加上 ssh 握手，总共约 0.3 秒；ClaudeDeck 现有的 `& claude --version` 和读 `tokenicode_archived_sessions.json` 两条脚本，只把 `powershell` 换成 `pwsh` 就原样跑通了，中文经 `Out-AsciiJson` 转义后也正常。

## 三、后端整改清单（`remote.rs` 为主）

### 3.1 主机配置增加平台字段

- `RemoteHost` 加 `platform: Option<String>`，取值 `"windows"` 或 `"linux"`，缺省按 `windows` 处理，兼容旧的 `remote_hosts.json`。`#[serde(default)]` 不能漏
- 「测试连接」时自动识别：先执行一条跟 shell 无关的探测命令，比如 `ssh <目标> uname -s`。**只有输出正好是 `Linux` 才判为 Linux**；输出 `Darwin` 时报"不支持 macOS 远端"；其余情况（命令失败，或输出 `MINGW64_NT-...`、`MSYS_NT-...`：远端 Windows 的 PATH 里有 Git 的 `usr/bin` 时，`uname` 能执行）都当作 Windows。识别结果写回主机配置，界面上显示出来，也允许手动改
- 前端 `RemoteHost` 类型（`tauri-bridge.ts`）同步加字段。已确认：主机列表由后端 `remote_hosts.json` 保存，前端只在 `sessionStore.remoteHosts` 里放一份内存副本，`settingsStore` 不涉及，不需要做迁移
- **`save_remote_host` 是按 id 整条替换**，而 `RemoteTab.tsx` 的 `handleSave` 现在只发 `id`、`destination`、`port`、`identityFile` 四个字段：新加的 `platform`、网络方式等字段如果不放进表单一起提交，编辑一次主机就会被清掉。测试连接把识别结果写回配置时，也不要覆盖用户正在编辑、还没保存的表单（建议后端单独提供"只更新平台字段"的命令）

### 3.2 命令入口按平台分开

- `powershell_command` / `encode_powershell` 改成接收平台参数：Windows 用 `powershell`，Linux 用 `pwsh`，其余参数不变（`-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ...`）。已实测：Linux 上的 pwsh 7.7.1 接受 `-ExecutionPolicy Bypass`，不会报错，所以两边只需要换程序名
- 所有调用点（`run_remote` 的各处调用、`test_remote_connection`、`get_remote_net_status`、上传、Git 探测、会话列表、用量统计等）都把 `host` 的平台传进去。建议直接给 `RemoteHost` 加一个 `fn ps(&self, script) -> String`，免得漏掉某处
- 现有的测试 `decode_encoded_command`、`build_command` 改成两种平台都测

### 3.3 启动 claude（`build_remote_claude_command`）

Linux 分支**不经过 PowerShell，也不经过 cmd**，新写一个 `build_remote_claude_command_posix`，生成一条交给远端登录 shell（`bash -c`）执行的命令：

```sh
cd '/workspace/code/proj' && export CLAUDE_CODE_ENTRYPOINT='...' CLAUDE_CODE_MAX_OUTPUT_TOKENS='64000' && exec claude '--output-format' 'stream-json' '--settings' '{"alwaysThinkingEnabled":true}'
```

- **每个路径、变量值、参数都用 POSIX 单引号括起来**；值里的单引号要写成 `'\''`（先结束引号，转义一个单引号，再重新开始引号）。**不能**照搬 `ps_quote` 的 `''` 写法：已实测，sh 会把 `'it''s'` 拼成 `its`，单引号就丢了。建议新写 `sh_quote()` 并补单元测试
- 已实测：单引号括起来的 `'{"alwaysThinkingEnabled":true}'` 经 ssh 和 sh 传给程序后，内嵌双引号原样保留，Windows 上那个"Invalid JSON provided to --settings"的问题在这里不会出现
- 变量名照旧只允许 `[A-Za-z0-9_]`；路径和参数里出现 `\n`、`\r`、`\0` 直接拒绝
- 用 `exec`：让 claude 替换掉 shell 进程，本机结束 ssh 时远端的 claude 能收到挂断信号退出，不会留下孤儿进程（需实测：本机中断或关闭标签页后，远端 `pgrep claude` 应该为空）
- 路径不换成反斜杠；`cd` 失败时 `&&` 会阻止启动 claude，stderr 里是 `cd: ... No such file or directory`，按 3.7 转成中文提示
- 代理：按 3.4 的"网络方式"处理。`auto` 模式要在 sh 里做端口探测（比如 bash 的 `/dev/tcp/127.0.0.1/7890`），比较麻烦；建议 Linux 分支第一版只支持 `transparent` 和 `fixed` 两种，选 `auto` 时按 `transparent` 处理，并在界面上说明
- `compact_script` 和 cmd 的 8191 字符限制与 Linux 分支无关

### 3.4 代理处理（对 GoldCage 最关键）

GoldCage 容器的网络由 sing-box 在网络层**透明接管**：容器里不能出现 `HTTP_PROXY` 之类的变量，也没有本机代理端口。按现在的逻辑：
- 严格模式（「代理不可用时禁止直连」打开时）：探测不到 `127.0.0.1:7890` 等端口，会直接报"远程主机上没有找到可用的代理"，**会话起不来**
- 非严格模式：不注入代理变量，能用，但「网络与安全」页会误报"没有代理"

建议给每台主机加一个"网络方式"设置：

| 取值 | 行为 |
|---|---|
| `auto`（默认，保持现状） | 按现在的逻辑探测、注入 |
| `transparent`（透明代理或直连环境，GoldCage 用这个） | **不探测、不注入任何代理变量**（`NO_PROXY` 也别加）。选这一项就等于用户声明"网络由远端环境接管"，**启动会话前不做联网检查**，严格模式也不拦截。原因：住宅 IP 下单次请求约 4 秒、可能 20 秒后失败（见六.4），每开一个会话都要等，还可能误判失败；而且能访问 Anthropic 也证明不了没有直连。链路状况放到「网络与安全」页和测试连接里查看：访问 `https://api.anthropic.com/v1/models`，有 HTTP 状态码就算通（GoldCage 里返回 401 即说明链路正常），并显示出口 IP |
| `fixed`（手动填代理地址） | 用填写的地址，不探测 |

「网络与安全」页的远端检测（`REMOTE_NET_STATUS`）也要按平台分开：
- Linux 上程序名用 `curl`（不是 `curl.exe`）。`--ssl-no-revoke` 是 Windows 证书组件专用的参数，已实测 Linux 版 curl（Debian 13）能接受它，不会报错，留着也行；`-o NUL` 要改成 `-o /dev/null`
- 防火墙、注册表里的系统代理两项在 Linux 上显示"不适用"，不要显示成报错或"未开启"
- 显示"出口 IP"：最初的方案是在 `transparent` 模式下访问 `https://ipinfo.io/json`。后来改为向 `https://api.anthropic.com/cdn-cgi/trace` 查询（Cloudflare 返回 `ip=`、`loc=`），而且有可用代理时也经这个代理查。原因是代理多半按域名分流，只有 Anthropic 的域名走专线：查 ipinfo 这类第三方可能按 DIRECT 规则直连出去，既把真实 IP 暴露给第三方，查到的也不是 claude 实际走的线路。向 Anthropic 自己的域名查，走的分流规则和 claude 一样，对方本来就会看到这个地址。没有可用代理时不查（否则就是直连）。出口 IP 默认不查：网络页和测试连接结果里只放一个「查询出口 IP」按钮，点了才经 `get_remote_egress` 查一次
- `auto` 模式什么代理都没找到时，再看远端有没有透明代理的迹象：TUN 网卡（名称如 `tun0`、`Meta`，或描述含 wintun、mihomo 等；Tailscale、WireGuard 不算），或 sing-box、mihomo、clash 等代理程序进程。有迹象就提示把网络方式改为 `transparent`（普通代理则改用 `fixed`）。只读网卡列表和进程名，不发外网请求。GoldCage 的 sing-box 跑在共享网络的另一个容器里，进程看不到，靠 `tun0` 网卡认出

### 3.5 路径相关

- `to_uri`、`parse_remote_uri`：URI 里统一存成单斜杠 `ssh://goldcage/workspace/code/proj`。换算规则**按路径本身判断，不查主机平台**：URI 里的路径以盘符开头（`C:/...`）就是 Windows 路径；否则是 Linux 绝对路径，转回远端路径时在前面补 `/`。`to_uri` 生成 URI 时去掉开头的 `/`。前后端用同一条规则（见 3.8），补测试。现在的情况是前端 `remoteUri` 已经去掉开头的 `/`，后端 `to_uri` 却保留，生成双斜杠，两边对不上
- `is_same_as_local`：**不用改**。它比较的是远端的 `$env:COMPUTERNAME`，Linux 的 pwsh 里这个变量为空，函数本来就返回 false
- `probe_remote_git`（约第 1690 行）、`delete_remote_session`（约第 1743 行）：同样不换反斜杠；`delete_remote_session` 的 `StartsWith(..., OrdinalIgnoreCase)` 在 Linux 分支改成区分大小写（`Ordinal`）
- 上传附件（`prepare_remote_tmp_dir`、`scp_upload`）：远端临时目录 `<项目>/.tokenicode/tmp` 在 Linux 上也能用；拼路径改成 `/`。scp 的目标路径本来就是正斜杠
- `remote_paths_exist_batch`、`SCAN_TREE_SCRIPT`、`SCAN_SKILLS_SCRIPT`、约第 1246、1319 行读远端文件的地方：Linux 分支一律不换反斜杠；`Join-Path` 在 pwsh 里会自动用 `/`，可以直接用
- `check_remote_file_path`（防目录穿越）已经同时处理了 `/` 和 `\`，保持不变

### 3.6 终端和 VS Code

- `remote_terminal_args`：Linux 分支改成 `ssh -t <目标> "cd '<路径>' && exec bash -l"`（路径要转义单引号），不要用 pwsh 做交互终端，用户在 Linux 上更习惯 bash
- `vscode_remote_path`：Linux 路径没有盘符，不需要处理；VS Code 的 Remote-SSH 对 Linux 远端是标准用法。按现有规则，非默认端口要求使用 ssh 别名，GoldCage 用的正是别名，能满足

### 3.7 错误信息翻译成人话

`test_remote_connection` 等地方现在把 stderr 原样显示出来。建议把常见错误转成中文提示和处理建议。

**在哪一层翻译**：后端现有报错都是写死的中文字符串，如果再在后端写这张表就绕开了 i18n。建议后端只识别出错误类型（如 `{ kind: "pwshMissing", raw: "<原始 stderr>" }`），前端按 `remote.err.<类型>` 词条显示提示，原始 stderr 折叠在下面备查。

| stderr 里包含 | 提示 |
|---|---|
| `powershell: command not found` | "远端是 Linux，平台设置成了 Windows：请把主机平台改为 Linux（或重新测试连接让它自动识别）" |
| `pwsh: command not found` | "远端没有安装 PowerShell 7（pwsh）：对话可以正常用，会话列表、用量统计等功能不可用。需要的话在远端安装 pwsh" |
| `Connection refused` | "连不上 SSH 端口：远端没开机、SSH 服务没启动，或者端口不对。GoldCage 请先确认 Docker Desktop 和容器都在运行" |
| `Permission denied (publickey` | "密钥认证失败：检查私钥文件，以及远端的 authorized_keys" |
| `incorrect passphrase` / `Enter passphrase` | "私钥设了密码短语，本应用用 BatchMode 连接，无法输入密码：请改用无密码短语的密钥，或者先把密钥加进 ssh-agent"（我这次就踩到了：PowerShell 里 `-N '""'` 会生成一个以 `""` 为密码的密钥） |
| `REMOTE HOST IDENTIFICATION HAS CHANGED` | "远端的主机指纹变了。如果是你重装或重建了远端，在本机执行 `ssh-keygen -R "[主机]:端口"` 后重试；否则可能有安全问题" |
| `claude: command not found` / `无法将“claude”项识别` / `The term 'claude' is not recognized`（pwsh 的英文报错） | "远端找不到 claude 命令。Linux 远端要确认 claude 在非交互 shell 的 PATH 里（例如写在 `~/.bashrc` 开头）" |
| `cd: ... No such file or directory` | "远端项目目录不存在：检查路径，或先在远端创建" |

### 3.8 前端路径处理（`src/lib/remote.ts` 等）

前端同样按 Windows 路径写死，只改后端不够：

- **`remoteUri`**：保持"去掉开头的 `/`"不变，与 3.5 的单斜杠规则一致
- **`remoteNativePath`**：现在把 `/` 全换成 `\`。改成按 3.5 的规则：盘符开头的换成反斜杠，否则在前面补 `/`、保持正斜杠。调用方有 `FileExplorer.tsx`（复制路径、插入对话、拖入文件）、`FileLinkMenu.tsx`（复制路径）、`resume-command.ts`
- **`toSessionFilePath`**：现在只把带盘符的绝对路径转成 `ssh://`。远端 claude 给出的 `/workspace/x.ts` 会被当成本机路径去读：读不到，或者读到本机上恰好同名的另一个文件。当前处于远程项目时，以 `/` 开头的路径也要转成 `ssh://<主机>/workspace/x.ts`。`file-path-link.ts`、`MarkdownRenderer.tsx`（`file://` 前缀的正则只处理了盘符）都经过它
- **`resume-command.ts`**：Linux 远端要生成 `cd '<路径>' && claude --resume <ID>`（POSIX 单引号转义），而不是 PowerShell 的 `Set-Location`。前端需要知道会话所属主机的平台，可以从 `sessionStore.remoteHosts` 查
- `src/lib/__tests__/remote.test.ts` 里补上 Linux 路径的用例

## 四、「远程主机」配置页优化

以这次 GoldCage 的配置过程为例：

1. **主机卡片显示平台标签**（Windows / Linux），由测试连接自动识别，编辑时也能手动选
2. **连接目标填 ssh 别名时，显示实际生效的参数**：后端执行 `ssh -G <别名>`，取 `hostname`、`port`、`user`、`identityfile` 显示在输入框下面，比如"实际连接：abc@127.0.0.1:2222，密钥 ~/.ssh/id_ed25519_goldcage"。别名里已经有端口时，提示"端口可不填"。这次的配置就是端口在别名和表单里各写了一遍，用户不确定该填哪个
3. **私钥文件**：加一个"选择文件"按钮；保存时检查文件是否存在；测试连接时识别出"有密码短语"，按 3.7 的提示显示
4. **测试连接改成分步检查**，每一步单独显示 ✓ 或 ✗，第一个失败的步骤给出处理建议：
   1. SSH 连接和认证
   2. 识别平台（显示 Linux 发行版或 Windows 版本）
   3. 找到 PowerShell（Windows：`powershell`，必需；Linux：`pwsh` 及版本，可选，没有时这一步显示黄色"辅助功能不可用"，不算失败）
   4. 找到 claude 及版本；低于本应用要求的最低版本时提示升级（stream-json 和 SDK 控制协议依赖 CLI 版本）
   5. claude 已登录：用 CLI 自带的 `claude auth status`（已查证：GoldCage 里的 2.1.358 有 `claude auth login/logout/status` 子命令），只看退出码和登录方式，不要把输出里的账号信息存下来或写回远端；不行再退回检查 `<配置目录>/.credentials.json` 是否存在（**只看有没有，不读内容**）。未登录时提示"请到远端桌面里登录一次"。经 ssh 的非 pty 通道没法完成交互式登录
   6. 网络：按 3.4 的"网络方式"测试访问 Anthropic；`transparent` 模式下顺便显示出口 IP
5. **网络方式下拉框**（自动探测 / 透明代理·直连 / 手动指定），每个选项带一行说明
6. **远端项目目录**：
   - 占位文字按平台显示：Windows `C:/Users/me/proj`，Linux `/workspace/code/proj`
   - 新建对话前先检查目录是否存在（复用 `remote_paths_exist_batch`），不存在时询问"要创建吗"
   - 记住每台主机最近用过的几个目录，做成下拉选择
7. **"远程项目暂不支持文件浏览与预览"**：如果 Linux 分支的 `SCAN_TREE_SCRIPT` 用 pwsh 能跑通，这条限制可以一起解决
8. 文案全部走 i18n，不要在组件里写死中文（现在 `handleSave` 里有一处写死的 `'端口无效'`）。注意没有 `zh/remote.ts`：现有的 `remote.*` 词条都在 `src/lib/i18n/zh/settings.ts` 和 `en/settings.ts` 里，新词条接着加在这两个文件中

## 五、GoldCage 专项要点

在另一个会话里动手时，需要知道的事实：

| 项目 | 值 |
|---|---|
| ssh 别名 | `goldcage`（在 `~/.ssh/config` 里：`127.0.0.1:2222`，用户 `abc`，密钥 `~/.ssh/id_ed25519_goldcage`，无密码短语） |
| 远端系统 | Debian 13（trixie），XFCE 桌面，linuxserver webtop 底座 |
| 用户和主目录 | `abc`，`HOME=/config`，sudo 不需要密码 |
| claude | `/config/.local/bin/claude`（官方脚本安装），2.1.358；非交互 ssh 时的 PATH 已经包含它（来自 `/config/.bashrc`） |
| 配置目录 | `/config/.claude`（没有设置 `CLAUDE_CONFIG_DIR`），里面的 `CLAUDE.md` 是精简版 |
| 项目目录 | `/workspace/code`。2026-12-25 起挂载本机 `F:\AI\mywork`（GoldCage 的 `.env` 设 `CODE_DIR`），其中 `ProjectKey` 在 `compose.yaml` 里用 tmpfs 盖住，容器里是空目录；ClaudeDeck 里登记了对应的目录映射（第九节） |
| 网络 | 透明代理，出口是首尔机房 IP；**不能注入任何代理环境变量** → 网络方式选 `transparent` |
| 时区和语言 | `Asia/Seoul`，`en_US.UTF-8`（ssh 会话里也是这样） |
| pwsh | **已安装** 7.7.1（`/usr/bin/pwsh`，官方 GitHub 发布包，SHA-256 校验过）。ssh 会话里 `POWERSHELL_TELEMETRY_OPTOUT=1`、`POWERSHELL_UPDATECHECK=Off`（遥测和更新检查都关了），`$PSNativeCommandArgumentPassing` 是 `Standard` |
| 主机密钥 | 存在数据卷里，重建容器不会变，不会触发"指纹变了" |

注意事项：
- **不要往远端写入本机信息**：比如本机用户名、路径、硬件信息，否则就违背了 GoldCage 隔离的初衷。现有的 `tokenicode_session_names.json`、`tokenicode_archived_sessions.json` 只存会话 ID 和名称，没有问题；以后新增往远端写文件的功能时，要遵守这一条
- **登录只能在容器桌面里完成**（`http://127.0.0.1:3000`）。遇到 Cloudflare 人机验证时，要先用 GoldCage 的 `local\出口切换.bat` 临时切到住宅 IP，这和 ClaudeDeck 无关，但远程会话报"未登录"时，提示文案可以引导用户去做

## 六、日常维护与可能不适配的地方

1. **容器没运行**：Docker Desktop 没开或者容器停了，ssh 会报 `Connection refused`，按 3.7 给出提示。主机列表刷新失败时，不要清掉本地缓存的远程会话
2. **远端 CLI 版本和本机不一致**：容器里的 claude 只在用户点 Update Claude 或运行 `claude update` 时升级。远端版本过旧时，本应用依赖的协议功能可能不可用；测试连接时显示远端版本，过旧就提醒
3. **登录过期**：远端会话报认证错误时，提示"到远端桌面重新登录"，不要自动重试刷屏
4. **住宅 IP 慢**：切到住宅 IP 时，请求慢、偶尔会卡住（实测单次请求约 4 秒，3 次里可能有 1 次 20 秒后失败）。远端命令的超时（`run_remote` 用的 30 秒、45 秒）基本够用，但会话列表、用量统计这类大量输出的脚本，在慢线路上可能超时，建议失败后自动重试一次
5. **出口切换会短暂断网**：切换出口是热加载 sing-box，正在进行的连接可能断开，会话会报网络错误。这属于正常情况，重发即可；提示文案别写成"远端出错了"
6. **WebRTC 和 UDP**：与本应用无关，不用处理
7. **一机多开**：GoldCage 可能有多个实例（不同端口、不同别名），每个实例当作一台独立的主机，不要按 hostname 去重：多个实例的主机名都是随机的，`is_same_as_local` 也别把它们误认成本机
8. **换行和编码**：pwsh 在 Linux 上默认输出 UTF-8，`Out-AsciiJson` 继续保留，两边都能用；远端写文件不要写 BOM
9. **项目 CLAUDE.md 要同步修改，而且要在写代码之前先改**：第 25 行「远程主机」说明要补上 Linux 远端（启动会话走 sh，辅助功能需要 pwsh）和"网络方式"；第 4 行"只支持 Windows，不要加回 macOS/Linux 分支"指的是本机应用，要写明"远端可以是 Windows 或 Linux"。不先改的话，后面的会话照着现有约束，可能把新加的 Linux 分支删掉
10. **远端终端会话列表**：`LIST_TERMINAL_SESSIONS_SCRIPT` 拿 Windows 的 FILETIME 和 `<配置目录>/sessions/<pid>.json` 里的 `procStart` 比对。Linux 上 CLI 写的 `procStart` 格式如果不同，正在运行的终端会话会全被当成残留过滤掉（需实测：GoldCage 里目前还没有 `sessions/` 目录，先在远端桌面开一个 claude 再看文件内容）

## 七、验收清单

Windows 远端（`self`，本机自连）作为回归测试，GoldCage 作为新功能测试，两边都要过：

- [ ] 测试连接：平台识别正确，各步骤结果正确；故意填错端口、私钥，提示是中文且准确
- [ ] 查看远端配置：MCP、技能、命令、settings 都能列出来（GoldCage 目前基本是空的）
- [ ] 新建对话：`/workspace/code/test` 能启动，问一句话能正常回复；`--settings` 的 JSON 参数没有被破坏；路径里带空格和单引号（比如 `/workspace/code/it's a test`）也能启动
- [ ] 关闭标签页或中断会话后，远端 `pgrep -a claude` 里没有残留的进程
- [ ] 临时把 GoldCage 的 pwsh 改名（`sudo mv /usr/bin/pwsh /usr/bin/pwsh.off`）：对话照样能用，辅助功能显示"未安装 PowerShell 7"，测完改回来
- [ ] 权限确认、切换模式、中断、回退文件（`rewind_files`）在远程会话里都正常
- [ ] 上传附件（粘贴图片）：文件到了 `<项目>/.tokenicode/tmp/`，claude 能读到
- [ ] 会话列表、会话改名、归档、用量统计都能读写远端
- [ ] 打开终端：ssh 进去后直接在项目目录里；打开 VS Code：Remote-SSH 能打开对应目录
- [ ] 路径：新建对话后的会话和会话列表里读到的会话分在同一个项目下（URI 一致，没有双斜杠）；会话里点开 claude 给出的 `/workspace/...` 文件链接，读的是远端文件；复制路径、"在终端恢复"命令给出的都是 Linux 路径
- [ ] 编辑一次 GoldCage 主机（只改私钥或端口）后保存，平台和网络方式没有被清掉
- [ ] 在远端桌面的终端里开一个 claude，ClaudeDeck 的远程会话列表能显示它正在运行
- [ ] 在 GoldCage 里检查远程会话的 claude 进程环境：`cat /proc/<pid>/environ | tr '\0' '\n'`，**确认没有任何 `*_PROXY` 变量，也没有 `ANTHROPIC_BASE_URL`、`ANTHROPIC_API_KEY` 等服务商变量**
- [ ] 网络与安全页：GoldCage 显示"透明代理"和出口 IP，防火墙一项显示"不适用"；Windows 远端的显示和原来一样
- [x] `cargo test`、`cargo clippy`、`pnpm vitest run` 全部通过；`git ls-files --eol | grep w/crlf` 没有新增的 CRLF 文件

## 八、实施进度（2026-12-24）

### 8.1 已实现

| 内容 | 提交 |
|---|---|
| CLAUDE.md 说明远端可以是 Linux（六.9） | `6f0ef7e` |
| 平台字段与 `uname -s` 识别（3.1）、命令入口分平台（3.2）、Linux 用 sh 启动（3.3）、路径（3.5）、终端（3.6） | `8e758ed` |
| 网络方式 auto / transparent / fixed（3.4），网络页显示透明代理与出口 IP | `8226ae6` |
| 前端路径处理（3.8）、平台和网络方式下拉、卡片平台标签、`'端口无效'` 改走 i18n（四.1、四.5、四.8） | `75efc54` |
| 错误提示（3.7）：设置页的测试结果与远端错误、网络页；测试连接检查 `claude auth status` 登录状态（4.4.5） | `01cf92e` |
| 对话里远程会话启动失败也显示原因；测试连接结果改为结构化字段、文案由前端走 i18n；`auth status` 只在远端 ≥ 2.1.325 时调用 | `c860084` |
| 后台标签页的远程报错提示；远端命令超时改为错误码，按界面语言显示 | `438e0d3` |
| `remote.rs` 其余写死的中文报错全部改为错误码，含远端启动脚本里严格模式拦截直连的报错 | `a107d4c` |
| `sessions.rs`、`files.rs` 的中文报错改为错误码；宏挪到 crate 级 `errors.rs` | `e266fe1` |
| 其余后端文件的中文报错改为错误码；下载进度、防火墙检测这类放在返回值字段里的原因也翻译 | `e5b6878` |
| 托盘菜单文字跟随界面语言 | `194c83f` |
| 测试检查后端正式代码里没有写死的中文（白名单见 `backend-error-coverage.test.ts`） | `32ac692` |
| 测试连接改为分步显示（四.4）：SSH、远端系统（含发行版或 Windows 版本）、PowerShell、claude、登录状态、访问 Anthropic | `fd1e280` |
| 表单里显示 `ssh -G` 展开后实际生效的用户、主机、端口、私钥（四.2） | `115fb09` |
| 私钥「选择…」按钮、保存时检查私钥文件存在（四.3）；新建对话前检查远端目录、不存在时询问创建，记住每台主机最近 8 个目录（四.6） | `50063b3` |
| 远程文件浏览（四.7）：确认 Linux 上经 pwsh 可用；文件树读取失败时显示原因；Linux 远端路径比较区分大小写；设置页去掉过时的"暂不支持" | `f846426` |
| 链接是否存在的缓存在 Linux 远端也区分大小写，与文件树共用同一条路径比较规则 | `1fbea26` |
| 收尾：测试连接丢弃过期结果；刷新后重新接上的进程 stderr 也有原因提示；切换语言后已显示的报错跟着变；私钥路径没改时保存不检查；实机测试改用环境变量指定主机 | `da064aa` |
| 首次识别出 Windows 后卡片显示平台标签 | `b0e0594` |
| 网络检测：出口 IP 改向 api.anthropic.com 查询并经代理查；auto 没找到代理时识别 TUN 网卡和代理进程，提示改网络方式 | `a90305e` |
| 出口 IP 默认不查，改为点「查询出口 IP」按钮才查 | `abbfd89` |
| 出口 IP 默认打码，国家/地区代码显示名称 | `e355f8e` |
| 网络与安全页有时不显示远程主机（没打开过远程设置页时主机列表没加载） | `8d3b6d1` |
| 目录映射（第九节） | `4a37b95`、`805e741` |

实现与文档的出入：

- 登录状态只在远端截出 `loggedIn` 一项，邮箱等字段不传回本机。`auth status` 从 2.1.41 才有，2.1.325 之前有打断令牌刷新导致登出、留锁让下一个会话卡一分钟等问题（见 Claude Code CHANGELOG），所以低于 2.1.325 时不查，按"未知"处理；Linux 上另加 15 秒超时
- 中文 Windows 远端的 PowerShell 报错经 ssh 传回后是 GBK 乱码，3.7 表里的中文报错实际匹配不到。改按不随语言变化的分类信息识别：`(claude:String) [], CommandNotFoundException`、`PathNotFound,...SetLocationCommand`。对话里只保留 stderr 最后一行，PowerShell 的最后一行是不带命令名的 `FullyQualifiedErrorId : CommandNotFoundException`，启动会话时把它当作缺 claude
- 后台标签页的 stderr 仍逐行显示，远程会话认得出原因时另补一条提示，同一进程同一原因只提示一次。哪些进程是远程的，在 `bridge.startSession` 时按 cwd 记下（`src/lib/remote-stdin.ts`）
- 分步测试没有做 4.4.4 的"低于最低版本时提示升级"：项目里没有定下最低 CLI 版本，不凭空设门槛。Windows 上 `powershell` 不存在时单独归为 `noPowershell`（判断依据是输出里没有 `PS:` 版本行）。访问 Anthropic 这一步复用网络页的 `get_remote_net_status`，在前几步都通过后才检测
- `ssh -G` 只读本机 ssh 配置、不连接远端，在表单里输入停顿 0.4 秒后查询。私钥只列本机确实存在的文件（`ssh -G` 会列出不存在的默认路径）。没有按文档写"端口可不填"：表单里的端口传给 ssh 的 `-p` 会覆盖配置，所以改为表单端口与配置不同时提示"会覆盖配置里的端口"，实际连接一行显示的就是最终端口
- 私钥有密码短语的识别在 3.7 已做（`remote.err.passphrase`），分步测试的失败步骤会显示这条提示。保存时私钥路径支持 `~/` 开头
- 检查目录没有复用 `remote_paths_exist_batch`：它在 Linux 上依赖 pwsh，没装 pwsh 的主机就查不了。新命令 `remote_dir` 在 Linux 用 sh（`[ -d ]`、`mkdir -p`），Windows 用 .NET 的 `Directory.Exists` / `CreateDirectory`，两边都在实机上验证过。检查本身失败（如连不上）时询问"仍然新建对话吗"，不硬拦。最近目录存在 `settingsStore.recentRemotePaths`（version 30），只记成功新建过对话的目录，删除主机时一并清掉
- 远程文件浏览其实早在 `2084e6a` 就有了（只读文件树、预览、下载），设置页"暂不支持文件浏览与预览"是过时文案。Linux 上 `SCAN_TREE_SCRIPT`、读文件脚本经 pwsh 原样可用，在 GoldCage 上用测试目录实测：中文名、带空格的名字、隐藏文件正常，`node_modules` 跳过，指向上级的循环软链接不进入，目录 / 超大文件 / 不存在的文件报错正确（实机测试 `linux_remote_files` 标了 `#[ignore]`，用环境变量 `CLAUDEDECK_TEST_LINUX_HOST` 指定主机后手动运行）。没装 pwsh 的 Linux 主机仍不能浏览，文件面板会显示缺 pwsh 的提示；原来读取失败时面板只是空白
- 文件树定位和链接是否存在的缓存（`pathExistStore.pathKey`）用的路径比较原来一律转小写，Linux 远端改为区分大小写（按路径判断：`ssh://<主机>/` 后不是盘符即 Linux），规则统一放在 `src/lib/path-compare.ts`
- 原先 `run_remote` 超时报"连接超时"并不准确：ssh 有 `ConnectTimeout=15`，连不上由 ssh 自己报错；这个超时是连上后远端命令没在时限内结束。现在返回错误码 `ERR:remote_timeout:<秒>`，前端在 `tauri-bridge` 的 invoke 里按界面语言翻译（`src/lib/backend-error.ts`），也不再套用"主机不可达"的提示

### 8.2 已验证（经 ssh 直接跑脚本，未经界面）

- GoldCage：auto 模式启动 `claude --version`；严格模式没有代理时报错退出；单引号、中文、JSON 参数原样传到远端；端口探测注入代理；transparent 网络检测（API 401、出口 IP、防火墙为 null）；测试连接脚本输出 claude、pwsh 版本与登录状态；删除会话的前缀判断不会误删 `projects-evil`
- self（Windows）：auto 网络检测与启动、transparent 启动、测试连接脚本与登录状态
- 错误识别的单元测试用的是两台机器上实测得到的报错原文

### 8.3 界面实测

2026-12-25 在开发版界面里走过（GoldCage 与 self 两台主机）：

- 平台为空的 Linux 主机测试连接时，提示"找不到 powershell，可能是 Linux 主机"；测试连接分步显示系统（Debian 13 / Windows 10）、PowerShell 版本、claude 版本、登录状态和访问 Anthropic 的结果，识别出平台后卡片显示平台标签，目录占位文字换成对应平台的路径
- 表单里 ssh -G 展开的实际连接参数、端口被覆盖的提示正确；填不存在的私钥时保存被拦下
- 新建对话前目录不存在时弹窗询问，确认后在远端创建目录并新建草稿；最近目录出现在输入框下方
- 远程文件面板在 Linux 上列出中文目录，`README.md` 与 `readme.md` 分开显示，预览正常
- 切到英文界面后远程页的按钮和分步结果为英文

还没在界面里走过的：完整对话流程（发消息）、关闭标签页后远端有没有残留进程、procStart 格式（六.10）、中文 Windows 远端的错误提示、远端 claude 进程环境里没有代理和服务商变量、托盘菜单的英文。切换语言时已显示的报错重翻，因为切页会卸载组件，靠单元测试覆盖。

原先列的已知问题已处理：

- 页面刷新后重新接上的进程，stderr 改为交给 InputBar 的同一套处理（`dispatchStderrLine`），远程进程的记录存进 sessionStorage，刷新后仍认得出
- 切换语言：`localizeBackendError` 记下"译文 → 原文"，界面渲染报错时再调用一次即可按新语言重翻（设置页、网络页、文件面板）。对话里已经写进去的系统消息不重翻，和其他历史消息一样保持原样
- GoldCage 上空的 `/config/.claude/projects` 已用 `rmdir` 删除（2026-12-24 22:55 创建，确认为空）；会话列表和用量脚本在目录不存在时返回空结果

### 8.4 未做

第四节已全部完成。远程文件面板仍是只读（不能新建、重命名、删除、拖入），这是原有设计；落在目录映射里的项目例外，见第九节。

## 九、目录映射

用途：本机目录已经挂进远端（典型是 Docker 容器的 bind mount，如 GoldCage 把 `F:\AI\mywork` 挂到 `/workspace/code`），让容器里的 claude 处理本机项目。ClaudeDeck 这边只登记对应关系，实际挂载要在远端配好。

- **配置**：主机表单里的「目录映射」，每行一个本机目录 ↔ 远端目录，存在 `remote_hosts.json` 的 `mounts` 字段（`[{ "local": "F:/AI/mywork", "remote": "/workspace/code" }]`）。保存时两边规范化为正斜杠、去掉末尾斜杠；本机目录必须是盘符开头、已存在的目录，远端目录按平台检查（Linux 以 `/` 开头且不是根目录，Windows 以盘符开头），都不能含 `..`。只改别的字段时不传 `mounts`，原有映射保留
- **匹配规则**（后端 `remote_mount.rs` 与前端 `src/lib/remote-mount.ts` 一致）：本机路径和 Windows 远端路径不区分大小写，Linux 远端区分；多条映射都匹配时取最长的那条；剩余部分含 `..` 时不映射
- **读取**：文件树、读文件、预览、链接是否存在，路径落在映射里且本机目录存在时直接读本机，不经 ssh；文件树节点路径换回 `ssh://` URI，前端照旧当远程路径处理（插入对话、复制路径给的仍是远端原生路径）。本机目录不存在（没挂、移动硬盘没插）时退回 ssh
- **写入**：新建、重命名、删除（进回收站）、复制、保存编辑，以及在资源管理器中显示、用默认程序 / VS Code 打开，后端统一经 `local_only` 把映射里的 `ssh://` 路径换成本机路径，映射以外的远程路径照旧拒绝。前端按 `isMountedRemotePath` 放开文件面板的新建按钮、完整右键菜单和预览里的编辑
- **选本机文件夹**：主机配了映射时，侧栏「添加文件夹」和设置页远程卡片的目录框旁多一个「选择本机文件夹」，选中的目录按映射换算成远端路径；选到映射以外的目录会提示
- **链接换算**：Linux 远端会话里出现的 Windows 盘符路径（claude 告诉用户的宿主机路径，如 `F:\AI\mywork\P\a.zip`）落在映射里时换算成远端路径，文件链接可以点开；不在映射里的显示成普通文字。Windows 远端不换算，盘符路径就是远端自己的路径
- **目录不在这台电脑上**（`linkOnly`）：从另一台电脑连进宿主机的容器时勾选。保存时不检查本机目录；只用于链接换算，文件一律经 ssh 读，绝不碰本机的同名目录；文件面板仍是只读，也不出现「选择本机文件夹」
- **没做**：映射目录不监听文件变化（远端 claude 改了文件要点刷新）；拖文件进文件树仍只对本机项目开放
- **注意**：本机读取看到的是本机的真实内容。GoldCage 里 `ProjectKey` 被 tmpfs 盖住，但 ClaudeDeck 的文件面板会列出本机 `ProjectKey` 里的文件——这只在本机界面里显示，容器里的 claude 仍然读不到

文件树另修了一处原有问题：条目额度（2 万）用完后，排在后面的目录原来整个不显示（`F:\AI\mywork` 下只列出了前两个仓库），现在顶两层的条目照常列出、目录显示为空。
