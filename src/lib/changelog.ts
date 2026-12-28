import type { Locale } from '../stores/settingsStore';

export interface ChangelogCategory {
  label: Record<Locale, string>;
  items: Record<Locale, string[]>;
}

export interface ChangelogEntry {
  version: string;
  date: string;
  highlights: Record<Locale, string[]>;
  categories?: ChangelogCategory[];
}

/**
 * 设置页“更新内容”弹窗的数据，只显示与当前应用版本号一致的那一条。
 * 发布新版本时在最前面追加一条，旧条目可以删除；完整历史见 CHANGELOG.md。
 */
export const CHANGELOG: ChangelogEntry[] = [
  {
    version: '2.0.1',
    date: '2026-12-28',
    highlights: {
      zh: ['修复没确认就删除主机、MCP 服务器和技能的问题；运行模式切换移到设置，设置和主界面更精简'],
      en: ['Fixed hosts, MCP servers and skills being deleted before you confirmed; run mode switching moved to Settings, with leaner settings and main window'],
    },
    categories: [
      {
        label: { zh: '调整', en: 'Changed' },
        items: {
          zh: [
            '运行模式和主机在「设置 → 会话」顶部切换，点对话区左上角的模式标签可直接打开',
            '设置只显示对当前运行模式起作用的项，切换后立即生效',
            '重新调整侧栏、顶栏和欢迎页布局；容器 / 远程主机模式下「添加文件夹」改用弹窗输入路径',
            '顶栏直接写明未提交和待推送的数量；用不上 gh 时不再显示和提醒',
          ],
          en: [
            'Switch run mode and host at the top of Settings → Session; click the mode label at the top left of the chat to open it',
            'Settings show only what applies to the current run mode, and switching takes effect immediately',
            'Reworked sidebar, top bar and welcome page layout; in container / remote host mode, adding a folder now opens a dialog to enter the path',
            'The top bar spells out uncommitted and unpushed counts; gh is no longer shown or flagged when it is not needed',
          ],
        },
      },
      {
        label: { zh: '修复', en: 'Fixed' },
        items: {
          zh: [
            '删除主机、MCP 服务器、技能时，没等确认就已经删除',
            '远程项目文件夹改名后，同一个会话可能在列表里出现两次',
            '远程会话文件已不存在时，打开一直转圈、删除报错',
            '刚删掉的远程会话又被刷新放回列表',
          ],
          en: [
            'Hosts, MCP servers and skills were deleted before you confirmed',
            'After renaming a remote project folder, the same session could be listed twice',
            'When a remote session file no longer existed, opening it loaded forever and deleting it failed',
            'A remote session you had just deleted could reappear after a refresh',
          ],
        },
      },
    ],
  },
  {
    version: '2.0.0',
    date: '2026-12-28',
    highlights: {
      zh: ['新增运行模式：直装、容器、远程主机互相隔离，各记各的设置；容器可以用 docker 直连，不必运行 sshd'],
      en: ['New run modes: native, container and remote host are isolated from each other and keep their own settings; containers can connect directly through docker, without sshd'],
    },
    categories: [
      {
        label: { zh: '新增', en: 'Added' },
        items: {
          zh: [
            '侧栏顶部切换直装 / 容器 / 远程主机，工作目录、模型、思考档位、权限模式按环境分开记',
            '容器可用 docker 直连（docker exec），可与 SSH 来回切换，历史会话不变',
            '标题栏、窗口标题和输入框写明当前模式和主机，侧栏圆点和系统通知提示其他环境的会话动态',
            '打开远端目录前先检查是否存在，并列出最近用过的目录',
          ],
          en: [
            'Switch between native, container and remote host at the top of the sidebar; working folder, model, thinking level and permission mode are kept per environment',
            'Containers can connect directly through docker (docker exec); switch to and from SSH without losing past sessions',
            'The title bar, window title and input box show the current mode and host; sidebar dots and system notifications show session activity in other environments',
            'Remote folders are checked before opening, and recently used ones are listed',
          ],
        },
      },
      {
        label: { zh: '调整', en: 'Changed' },
        items: {
          zh: [
            '设置分成应用 / 当前环境 / 仅本机 / 主机四组，新增「会话」页',
            '第一次进入某个环境时不沿用「跳过权限」',
            '「今日」用量只算当前环境，合计在用量面板选「全部来源」查看',
            '当前主机从配置里消失时不再悄悄退回本机',
            '容器和远程主机的用量统计、会话列表读取更快',
          ],
          en: [
            'Settings are grouped into app, current environment, this machine only and hosts, with a new Session page',
            'Skipping permissions is not carried over when you first enter an environment',
            'Today\'s usage counts only the current environment; choose "All sources" in the usage panel for the total',
            'The app no longer silently falls back to this machine when the current host disappears from the configuration',
            'Usage statistics and session lists load faster for containers and remote hosts',
          ],
        },
      },
      {
        label: { zh: '修复', en: 'Fixed' },
        items: {
          zh: [
            '在容器或远程主机里按 Ctrl+Tab 后，界面显示远程、claude 却在本机运行',
            '「删除项目全部会话」会连带删除其他位置同名项目的会话',
            '换 API 提供商或切 MCP 开关后，远程会话会多余地重启',
            '远程会话用不带路径的 /export 时保存位置不对',
          ],
          en: [
            'After Ctrl+Tab in a container or remote host, the UI showed the remote while claude ran on this machine',
            'Deleting all sessions of a project also deleted sessions of same-named projects elsewhere',
            'Remote sessions restarted needlessly after changing the API provider or the MCP switch',
            '/export without a path saved to the wrong place in remote sessions',
          ],
        },
      },
    ],
  },
  {
    version: '1.9.1',
    date: '2026-12-26',
    highlights: {
      zh: ['远程主机支持目录映射，挂进远端的本机目录直接读写；限额、模型和思考档位按厂商与远程主机分开显示'],
      en: ['Remote hosts support folder mappings, so local folders mounted on the remote are read and written directly; limits, models and thinking levels are shown per provider and remote host'],
    },
    categories: [
      {
        label: { zh: '新增', en: 'Added' },
        items: {
          zh: [
            '远程主机可登记目录映射：映射目录里的文件直接读写本机，文件面板可新建、重命名、删除',
            '映射可设为「只用于换算链接」，从另一台电脑连接时把宿主机路径换算成远端路径',
            'Linux 远程会话里映射内的 Windows 盘符路径可点开',
            '选「CLI 默认」时显示实际使用的模型，按本机、远程主机、厂商分开记录',
          ],
          en: [
            'Register folder mappings for a remote host: files in mapped folders are read and written locally, and the file panel can create, rename and delete',
            'A mapping can be marked "only for converting links" to translate host paths when connecting from another computer',
            'Windows drive paths inside a mapping open as links in Linux remote sessions',
            '"CLI default" now shows the model actually in use, tracked separately for this machine, each remote host and each provider',
          ],
        },
      },
      {
        label: { zh: '调整', en: 'Changed' },
        items: {
          zh: [
            '猜错的文件链接改为普通文字，文件出现后自动变回链接',
            '文件树条目达到上限后，顶两层的目录仍然列出',
            '限额按本机和各远程主机分开记录，第三方厂商时隐藏；思考菜单只列有区别的档位',
          ],
          en: [
            'Wrongly guessed file links show as plain text and become links once the file appears',
            'Top-level folders still show after the file tree hits its entry limit',
            'Usage limits are tracked per machine and remote host and hidden for third-party providers; the thinking menu lists only levels that differ',
          ],
        },
      },
      {
        label: { zh: '修复', en: 'Fixed' },
        items: {
          zh: ['「网络与安全」页有时不显示远程主机', '远程会话的 /usage 和切换厂商后的余额显示不对'],
          en: ['The Network & Security page sometimes showed no remote hosts', '/usage in remote sessions and the balance after switching providers were wrong'],
        },
      },
    ],
  },
  {
    version: '1.9.0',
    date: '2026-12-25',
    highlights: {
      zh: [
        '远程模式支持 Linux 主机，平台在测试连接时自动识别',
        '远程主机可选网络方式：自动探测 / 透明代理 / 手动指定',
        '测试连接分步显示，失败时给出原因和处理提示',
      ],
      en: [
        'Remote mode supports Linux hosts; the platform is detected when testing the connection',
        'Remote hosts have a network mode: auto-detect / transparent proxy / manual',
        'Test connection shows each step, with the reason and a hint when one fails',
      ],
    },
    categories: [
      {
        label: { zh: '新增', en: 'Added' },
        items: {
          zh: [
            'Linux 远端经 sh 启动 claude；会话列表、用量、文件浏览需要 pwsh，没装只影响这些功能',
            '远端有 TUN 网卡或代理程序时提示改网络方式；「查询出口 IP」点了才查，IP 默认打码',
            '主机表单显示 ssh 实际生效的连接参数；私钥可选文件，保存时检查是否存在',
            '新建远程对话前检查目录，不存在时询问创建；记住每台主机最近用过的目录',
            '压缩上下文时显示「正在压缩上下文」，失败时提示',
          ],
          en: [
            'Linux hosts start claude through sh; the session list, usage and file browsing need pwsh, which only affects those features',
            'Suggests changing the network mode when the remote host has a TUN interface or proxy program; “Check egress IP” only runs when clicked and masks the IP by default',
            'The host form shows the connection settings ssh actually uses; the key file can be picked, and is checked when saving',
            'New remote chats check the folder first and offer to create it; recent folders are remembered per host',
            'Shows “Compacting context” while the CLI compacts, and a hint when it fails',
          ],
        },
      },
      {
        label: { zh: '修复', en: 'Fixed' },
        items: {
          zh: [
            '远程报错按界面语言显示原因，切换语言后跟着变；刷新后重新接上的会话出错也有提示',
            '连续测试连接时旧结果覆盖新结果',
            'Linux 远端的文件浏览和链接检查区分大小写',
          ],
          en: [
            'Remote errors show the reason in the interface language and follow language changes; sessions reattached after a reload also show hints',
            'An older test result could overwrite a newer one when testing repeatedly',
            'File browsing and link checks are case-sensitive on Linux hosts',
          ],
        },
      },
      {
        label: { zh: '调整', en: 'Changed' },
        items: {
          zh: ['托盘菜单文字跟随界面语言'],
          en: ['The tray menu follows the interface language'],
        },
      },
    ],
  },
  {
    version: '1.8.9',
    date: '2026-12-22',
    highlights: {
      zh: ['修复经 ssh 远程发消息没有回应：远程主机上的代理现在会传给 claude'],
      en: ['Fixed remote (ssh) sessions not responding: the proxy on the remote host is now passed to claude'],
    },
    categories: [
      {
        label: { zh: '修复', en: 'Fixed' },
        items: {
          zh: [
            '远程会话在远程主机上找代理并传给 claude；开着禁止直连且没有可用代理时直接显示原因',
            '远程启动命令过长可能导致会话起不来',
          ],
          en: [
            'Remote sessions find the proxy on the remote host and pass it to claude; with direct connections blocked and no proxy, the reason is shown',
            'An overly long remote launch command could stop the session from starting',
          ],
        },
      },
      {
        label: { zh: '调整', en: 'Changed' },
        items: {
          zh: [
            '「网络与安全」页单独显示每台远程主机的代理、Anthropic 连通性和防火墙状态',
            '本机只用来远程时，没开代理不再显示警告',
          ],
          en: [
            'Network & Security shows the proxy, Anthropic reachability and firewall status of each remote host',
            'No more warnings about a missing local proxy when this computer is only used for remote sessions',
          ],
        },
      },
    ],
  },
  {
    version: '1.8.8',
    date: '2026-12-20',
    highlights: {
      zh: ['新增「网络与安全」页：检测代理和防火墙，一键修复防火墙规则'],
      en: ['New Network & Security page: checks the proxy and firewall, one-click firewall repair'],
    },
    categories: [
      {
        label: { zh: '新增', en: 'Added' },
        items: {
          zh: [
            '「网络与安全」页：代理、经代理访问 Anthropic、系统代理、防火墙保护状态',
            '一键修复防火墙规则；CLI 安装或更新后自动检查',
          ],
          en: [
            'Network & Security page: proxy, Anthropic reachability through the proxy, system proxy, firewall protection',
            'One-click firewall repair; checked automatically after the CLI is installed or updated',
          ],
        },
      },
      {
        label: { zh: '修复', en: 'Fixed' },
        items: {
          zh: ['更新 CLI 时没有走代理'],
          en: ['Updating the CLI did not use the proxy'],
        },
      },
    ],
  },
  {
    version: '1.8.7',
    date: '2026-12-20',
    highlights: {
      zh: ['登录和发消息始终走代理，新增「代理不可用时禁止直连」'],
      en: ['Sign-in and sessions always go through the proxy; new "block direct connections without a proxy" option'],
    },
    categories: [
      {
        label: { zh: '新增', en: 'Added' },
        items: {
          zh: ['设置新增「网络」分区：可指定代理地址，代理不可用时默认禁止直连'],
          en: ['New Network section in Settings: set a proxy address; direct connections are blocked by default when no proxy is available'],
        },
      },
      {
        label: { zh: '修复', en: 'Fixed' },
        items: {
          zh: [
            '登录时 CLI 没走代理，换令牌被拒绝（EACCES）',
            '开着「跟随 CLI 配置」时 CLI 没走代理，发消息连不上',
          ],
          en: [
            'Sign-in failed with EACCES because the CLI did not use the proxy',
            'With "Follow CLI config" on, the CLI did not use the proxy and messages failed to send',
          ],
        },
      },
    ],
  },
  {
    version: '1.8.6',
    date: '2026-12-19',
    highlights: {
      zh: ['模型选择器按服务商分组，一键切换；修复 Ollama 接入和连续压缩两次'],
      en: ['Model picker grouped by provider with one-click switching; fixed Ollama setup and double compaction'],
    },
    categories: [
      {
        label: { zh: '新增', en: 'Added' },
        items: {
          zh: [
            '模型选择器按服务商分组，点一下同时切换服务商和模型',
            '粘贴的图片和会话里的图片链接点击后弹出可缩放的大图',
          ],
          en: [
            'The model picker is grouped by provider; one click switches both provider and model',
            'Pasted images and image links in the chat open in a zoomable viewer',
          ],
        },
      },
      {
        label: { zh: '调整', en: 'Changed' },
        items: {
          zh: ['用量条和自动压缩阈值按服务商声明的上下文窗口计算，阈值超过窗口时退回 80%'],
          en: ['The context meter and auto-compact threshold follow the provider-declared context window, falling back to 80% if the threshold exceeds it'],
        },
      },
      {
        label: { zh: '修复', en: 'Fixed' },
        items: {
          zh: [
            'Ollama 一键添加的接口地址错误导致 404，旧配置加载时自动修正',
            '压缩这一轮结束后又自动压缩一次',
            '换服务商后用量条不刷新',
          ],
          en: [
            'Ollama providers added in one click used a wrong URL and got 404; old ones are fixed on load',
            'A compaction turn triggered another auto-compaction right after',
            'The context meter did not refresh after switching providers',
          ],
        },
      },
    ],
  },
  {
    version: '1.8.5',
    date: '2026-12-08',
    highlights: {
      zh: ['项目可设置备注；尚不存在的文件链接弱化显示，相对路径识别更准'],
      en: ['Projects can have notes; links to files that do not exist yet are dimmed, and relative paths are recognized better'],
    },
    categories: [
      {
        label: { zh: '新增', en: 'Added' },
        items: {
          zh: [
            '项目右键可设置备注代替文件夹名显示，远程项目同步到远程主机',
            '指向尚不存在文件的链接虚线半透明显示，文件生成后自动恢复',
          ],
          en: [
            'Set a note for a project from its context menu to show instead of the folder name; remote projects sync it to the host',
            'Links to files that do not exist yet are dashed and dimmed, and return to normal once the file is created',
          ],
        },
      },
      {
        label: { zh: '调整', en: 'Changed' },
        items: {
          zh: [
            '相对路径识别不再限定目录名，找不到时在目录树里按结尾匹配，多个候选可选',
            '预览 Markdown 时相对路径按文档所在目录解析',
          ],
          en: [
            'Relative paths are no longer limited to known folder names; when missing they are matched by suffix in the file tree, with a picker for multiple matches',
            'Relative paths in a Markdown preview resolve against the document folder',
          ],
        },
      },
      {
        label: { zh: '修复', en: 'Fixed' },
        items: {
          zh: [
            '带盘符的路径含括号等符号时不能识别成文件链接',
            '远程主机指向本机时，本地会话归档后被远程同步撤销',
            '远程 PowerShell 脚本的进度输出导致 stderr 乱码、ssh 迟迟不退出',
          ],
          en: [
            'Drive-letter paths containing brackets or similar symbols were not recognized as file links',
            'When the remote host was this machine, archiving a local session was undone by remote sync',
            'Progress output from remote PowerShell scripts garbled stderr and kept ssh from exiting',
          ],
        },
      },
    ],
  },
  {
    version: '1.8.4',
    date: '2026-12-04',
    highlights: {
      zh: ['修复回退后重发丢会话；远程文件下载显示进度，路径代码块可逐行打开'],
      en: ['Fixed losing the session when resending after a rewind; remote downloads show progress; path code blocks open line by line'],
    },
    categories: [
      {
        label: { zh: '新增', en: 'Added' },
        items: {
          zh: [
            '纯路径代码块逐行可预览或打开，右键有文件菜单',
            '远程文件「下载到」「另存为」显示进度、可取消，不再限制 100 MB',
          ],
          en: [
            'Code blocks of plain paths can be previewed or opened line by line, with a file context menu',
            'Remote "Download to" and "Save as" show progress, can be cancelled and no longer cap at 100 MB',
          ],
        },
      },
      {
        label: { zh: '调整', en: 'Changed' },
        items: {
          zh: [
            '回退和切换新会话期间改为只读，切换中只允许终止',
            '回退失败保留编辑文字，排队消息放回输入框',
            '无法预览的文件统一提示并显示定位好的文件树，二进制内容不再显示成乱码',
          ],
          en: [
            'The tab is read-only while rewinding or switching to the new session; only Stop is allowed while switching',
            'A failed rewind keeps the edited text, and queued messages go back to the input box',
            'Unpreviewable files show one notice with the file tree located to them; binary content no longer shows as garbled text',
          ],
        },
      },
      {
        label: { zh: '修复', en: 'Fixed' },
        items: {
          zh: [
            '回退后重发丢会话：新会话没建成时恢复原会话，可直接重发',
            '回退点被中断标记打乱或落在只有思考的回复上',
            '续接启动后立即终止会丢历史',
          ],
          en: [
            'Resending after a rewind lost the session; the original is now restored if the new one fails to start',
            'Rewind points were thrown off by interrupt markers or landed on thinking-only replies',
            'Stopping right after resuming lost the history',
          ],
        },
      },
    ],
  },
  {
    version: '1.8.3',
    date: '2026-11-27',
    highlights: {
      zh: ['远程主机离线也能查看会话缓存；Git 未提交改动可展开为文件列表'],
      en: ['View cached remote sessions while the host is offline; uncommitted Git changes expand into a file list'],
    },
    categories: [
      {
        label: { zh: '新增', en: 'Added' },
        items: {
          zh: [
            '远程会话列表和内容会存本地缓存，主机连不上时可只读查看，连上后自动刷新',
            'Git 信息里的未提交改动可展开为文件列表，标出修改、新增、删除等状态',
          ],
          en: [
            'Remote session lists and content are cached locally and viewable read-only while the host is offline, refreshing once it connects',
            'Uncommitted changes in the Git info expand into a file list marked modified, added, deleted and so on',
          ],
        },
      },
      {
        label: { zh: '调整', en: 'Changed' },
        items: {
          zh: [
            '远程归档只合并改动、不再整份覆盖，推送失败时记下补推',
            '远程会话读取失败后暂停重试，不再堆起等待超时的 ssh 进程',
          ],
          en: [
            'Remote archive changes are merged instead of overwriting the whole file, and failed pushes are retried',
            'Failed remote session reads back off before retrying instead of piling up ssh processes',
          ],
        },
      },
      {
        label: { zh: '修复', en: 'Fixed' },
        items: {
          zh: ['远程主机就是本机时，会话可能取错那一行，导致只读状态解除不了'],
          en: ['When the remote host was this machine, the wrong session row could be picked and stay read-only'],
        },
      },
    ],
  },
  {
    version: '1.8.2',
    date: '2026-11-23',
    highlights: {
      zh: ['会话可导出为图片，支持「仅结论」，可复制或保存为 PNG'],
      en: ['Export conversations as images, with a conclusion-only option, to the clipboard or as PNG'],
    },
    categories: [
      {
        label: { zh: '新增', en: 'Added' },
        items: {
          zh: [
            '用户消息悬停出现「导出为图片」，可选轮次范围、仅结论或包含工具调用',
            '导出图片可复制到剪贴板或保存为 PNG，内容过长时提示减少轮次',
          ],
          en: [
            'Hover a user message to export as an image: pick the turn range, conclusion only or with tool calls',
            'Copy the image to the clipboard or save it as PNG; overly long content asks for fewer turns',
          ],
        },
      },
      {
        label: { zh: '调整', en: 'Changed' },
        items: {
          zh: ['无法预览的文件改为「打开位置」：本机在资源管理器中显示，远程在文件树中定位'],
          en: ['Unpreviewable files now offer "Reveal": in Explorer for local files, in the file tree for remote ones'],
        },
      },
      {
        label: { zh: '修复', en: 'Fixed' },
        items: {
          zh: ['加粗、斜体、删除线包着的网址后紧跟中文时，标记被算进网址导致打开报错'],
          en: ['Bold, italic or struck-through links followed by Chinese text included the markers in the URL and failed to open'],
        },
      },
    ],
  },
  {
    version: '1.8.1',
    date: '2026-11-16',
    highlights: {
      zh: ['修复毛玻璃模糊没生效、远程改名互相覆盖'],
      en: ['Fixed the glass blur having no effect and remote renames overwriting each other'],
    },
    categories: [
      {
        label: { zh: '调整', en: 'Changed' },
        items: {
          zh: [
            '会话列表换位置的间隔阈值由 30 分钟放宽到 1 小时',
            '毛玻璃只做最外层一层，默认不透明度改为 65%',
          ],
          en: [
            'Sessions now move up only after a one-hour gap instead of 30 minutes',
            'Glass blur applies to the outermost layer only, with 65% opacity by default',
          ],
        },
      },
      {
        label: { zh: '修复', en: 'Fixed' },
        items: {
          zh: [
            '自定义背景的毛玻璃模糊在正式版里完全没生效',
            '会话改名写回远程主机时互相覆盖，推不上去的现在能补推',
            '别的窗口或客户端改的会话名要重启才看得到',
            '回退期间继续操作会和回退互相覆盖，现在回退中暂不可操作',
          ],
          en: [
            'The glass blur on custom backgrounds had no effect in release builds',
            'Renaming sessions on a remote host overwrote each other; failed pushes are now retried',
            'Renames from another window or client needed a restart to appear',
            'Acting during a rewind clashed with it; the tab is now locked while rewinding',
          ],
        },
      },
    ],
  },
  {
    version: '1.8.0',
    date: '2026-11-13',
    highlights: {
      zh: ['终止改为只中断当前回合，保留后台任务；补齐新模型与模型说明卡片'],
      en: ['Stop now interrupts only the current turn and keeps background tasks; new models and a model info card'],
    },
    categories: [
      {
        label: { zh: '新增', en: 'Added' },
        items: {
          zh: [
            '模型列表补上 Haiku 5.5 和 Fable 5',
            '新增「新会话默认模型」「新会话默认思考档位」设置',
            '模型说明卡片：上下文、输出上限、知识截止与价格',
            '压缩时默认附上参数，摘要用中文并保留 CLAUDE.md 等长期要求',
            '停止后台任务后按会话状态给出提示，可中断当前回合',
          ],
          en: [
            'Haiku 5.5 and Fable 5 added to the model list',
            'New settings for the default model and thinking level of new sessions',
            'Model info card with context, output limit, knowledge cutoff and pricing',
            'Compaction now passes default instructions so summaries stay in Chinese and keep long-term rules',
            'Stopping a background task now explains the session state and can interrupt the current turn',
          ],
        },
      },
      {
        label: { zh: '调整', en: 'Changed' },
        items: {
          zh: [
            '终止只中断当前回合，保留 CLI 进程和后台任务，排队消息放回输入框',
            '用户主动中断后不再显示成出错',
            '工具卡片区分已中断、已拒绝、失败，不再一律显示对勾',
            '修正过期的模型价格与上下文数据',
            '会话列表换位置的间隔阈值由 30 分钟放宽到 1 小时',
          ],
          en: [
            'Stop interrupts only the current turn, keeping the CLI process and background tasks; queued messages return to the input',
            'Interrupting yourself no longer looks like an error',
            'Tool cards distinguish interrupted, denied and failed instead of always showing a check',
            'Corrected outdated model pricing and context data',
            'Sessions now move up only after a 1-hour gap instead of 30 minutes',
          ],
        },
      },
      {
        label: { zh: '修复', en: 'Fixed' },
        items: {
          zh: [
            '页面刷新后重新接上的会话卡在运行中、回合结束收不到结果',
            '远程会话终止撤回后界面被磁盘上的旧分支盖回',
          ],
          en: [
            'Sessions reconnected after a refresh got stuck running or missed the turn result',
            'After stopping and taking back a remote message, the old branch on disk reappeared',
          ],
        },
      },
    ],
  },
  {
    version: '1.7.0',
    date: '2026-11-07',
    highlights: {
      zh: ['窗口在后台时回复完成或需要确认会弹出系统通知；新增后台任务面板，可查看后台 Bash 的输出、单独停止'],
      en: ['System notifications when a reply finishes or needs you while the window is in the background; a new background tasks panel to view output of background Bash and stop tasks'],
    },
    categories: [
      {
        label: { zh: '新增', en: 'Added' },
        items: {
          zh: [
            '系统通知：回复完成、出错或等待确认时弹出 Windows 通知，可在设置 → 通用中关闭',
            '后台任务面板：查看后台 Bash 的命令、状态和输出，单独停止某个任务',
            '大图查看器支持滚轮缩放、拖动平移',
          ],
          en: [
            'System notifications when a reply finishes, fails or waits for confirmation; can be turned off in Settings → General',
            'Background tasks panel: see command, status and output of background Bash, and stop individual tasks',
            'Image viewer supports wheel zoom and drag to pan',
          ],
        },
      },
      {
        label: { zh: '修复', en: 'Fixed' },
        items: {
          zh: [
            '消息里用 Windows 绝对路径引用的图片无法显示',
            '切换界面语言后，发送时的部分提示仍是旧语言',
          ],
          en: [
            'Images referenced by Windows absolute paths in messages did not display',
            'Some prompts shown while sending stayed in the previous language after switching languages',
          ],
        },
      },
    ],
  },
  {
    version: '1.6.1',
    date: '2026-11-05',
    highlights: {
      zh: ['消息里的文件链接支持右键菜单，远程文件可下载、复制路径'],
      en: ['File links in messages get a context menu; download remote files or copy their paths'],
    },
    categories: [
      {
        label: { zh: '新增', en: 'Added' },
        items: {
          zh: [
            '消息里的文件链接、附件、工具卡片上的路径可右键：预览、复制路径、下载或另存为',
            '远程文件可在文件树中定位，本机文件可在资源管理器中显示或用默认程序打开',
          ],
          en: [
            'Right-click file links, attachments and tool card paths to preview, copy the path, or download / save as',
            'Reveal remote files in the file tree; show local files in Explorer or open them with the default app',
          ],
        },
      },
    ],
  },
  {
    version: '1.6.0',
    date: '2026-11-03',
    highlights: {
      zh: ['文件可拖出窗口到桌面或资源管理器；远程终止不再把撤回的指令执行完'],
      en: ['Drag files out to the desktop or Explorer; stopping a remote session no longer finishes the withdrawn command'],
    },
    categories: [
      {
        label: { zh: '新增', en: 'Added' },
        items: {
          zh: [
            '文件树里的文件可拖到桌面或资源管理器，远程文件自动下载并显示进度',
            '本地 / 远程环境切换改为下拉框',
            '右侧轮次导航条可收起',
          ],
          en: [
            'Drag files from the file tree to the desktop or Explorer; remote files download with progress',
            'Local / remote environment switcher is now a dropdown',
            'The turn navigator on the right can be collapsed',
          ],
        },
      },
      {
        label: { zh: '调整', en: 'Changed' },
        items: {
          zh: [
            '活动记录切换更快，统计口径与用量统计一致',
            '指向本机的远程主机不再重复计入用量',
            '移除「导出任务」菜单和「复制到剪贴板」，导出保留在 /export 与右键菜单',
          ],
          en: [
            'Activity loads faster and counts the same way as usage stats',
            'Remote hosts that point to this machine are no longer counted twice',
            'Removed the Export menu and Copy to clipboard; export remains in /export and the context menu',
          ],
        },
      },
      {
        label: { zh: '修复', en: 'Fixed' },
        items: {
          zh: [
            '终止或撤回后远端 claude 仍执行完被撤回的指令',
            '回退分叉后会话行消失、改的名字丢失',
            '更新提示点打开设置后不消失',
            '设置页开关圆点没有垂直居中',
          ],
          en: [
            'Remote claude kept running a withdrawn command after stop or take-back',
            'Session rows disappeared and renames were lost after a rewind fork',
            'The update dot stayed after opening settings',
            'Toggle knobs in settings were not vertically centered',
          ],
        },
      },
    ],
  },
  {
    version: '1.5.7',
    date: '2026-11-03',
    highlights: {
      zh: ['远程项目可用 VS Code / 终端打开；文件可复制到剪贴板或下载'],
      en: ['Open remote projects in VS Code or a terminal; copy files to the clipboard or download them'],
    },
    categories: [
      {
        label: { zh: '新增', en: 'Added' },
        items: {
          zh: [
            '远程项目可用 VS Code（Remote-SSH）或远程终端打开',
            '文件可复制到剪贴板，直接粘贴为附件；远程文件可下载到本机',
          ],
          en: [
            'Remote projects open in VS Code (Remote-SSH) or a remote terminal',
            'Copy files to the clipboard to paste as attachments; download remote files',
          ],
        },
      },
      {
        label: { zh: '调整', en: 'Changed' },
        items: {
          zh: ['远程文件的「打开位置」改为在文件树中定位'],
          en: ['"Open location" for remote files now reveals the file in the file tree'],
        },
      },
      {
        label: { zh: '修复', en: 'Fixed' },
        items: {
          zh: [
            '在资源管理器中显示文件时打开了「此电脑」',
            '本机「在 VS Code 中打开」无法启动',
            '回退隐藏的旧分支在远程模式下仍然显示',
            '历史会话从斜杠菜单选 /compact 报错',
          ],
          en: [
            'Revealing a file in Explorer opened "This PC" instead',
            '"Open in VS Code" failed to start locally',
            'Branches hidden by rewind still appeared in remote mode',
            'Picking /compact from the slash menu failed in past sessions',
          ],
        },
      },
    ],
  },
  {
    version: '1.5.6',
    date: '2026-11-02',
    highlights: {
      zh: ['目录路径可点击打开；会话列表连续使用时不再跳动；选择框可收起'],
      en: ['Clickable folder paths; the session list stays put while you work; collapsible question cards'],
    },
    categories: [
      {
        label: { zh: '新增', en: 'Added' },
        items: {
          zh: ['消息里的目录路径可点击，在资源管理器中打开', '选择框可收起，查看后面的消息'],
          en: ['Folder paths in messages open in Explorer when clicked', 'Question cards can be collapsed to read the messages behind them'],
        },
      },
      {
        label: { zh: '调整', en: 'Changed' },
        items: {
          zh: ['会话列表连续使用期间不换位置，隔 30 分钟以上再发消息才上移', '选择框高度跟随消息区，选项区单独滚动'],
          en: ['Sessions keep their place while in continuous use and move up only after a 30-minute gap', 'Question cards fit the message area and scroll only the options'],
        },
      },
      {
        label: { zh: '修复', en: 'Fixed' },
        items: {
          zh: ['粘贴带格式文本后输入的字跟着加粗'],
          en: ['Text typed after pasting formatted content stayed bold'],
        },
      },
    ],
  },
  {
    version: '1.5.5',
    date: '2026-11-01',
    highlights: {
      zh: ['排队中的消息可以撤回编辑；上下键翻看已发消息；修复主目录下 CPU 占满'],
      en: ['Queued messages can be taken back for editing; Up/Down browses sent messages; fixed high CPU in the home folder'],
    },
    categories: [
      {
        label: { zh: '新增', en: 'Added' },
        items: {
          zh: [
            '运行中发出、还没被处理的消息可以撤回编辑',
            '输入框按上下键翻看已发消息，空输入框按上键撤回排队中的消息',
            '文件预览可在资源管理器中显示文件',
          ],
          en: [
            'Messages sent while running can be taken back for editing until the CLI picks them up',
            'Up/Down in the input browses sent messages; Up in an empty input takes back the last queued message',
            'Reveal the previewed file in Explorer',
          ],
        },
      },
      {
        label: { zh: '修复', en: 'Fixed' },
        items: {
          zh: ['在主目录发消息时反复扫描文件树导致 CPU 占满'],
          en: ['Repeated file tree scans in the home folder pegged the CPU'],
        },
      },
    ],
  },
  {
    version: '1.5.4',
    date: '2026-10-31',
    highlights: {
      zh: ['额度用完后到恢复时间自动继续会话'],
      en: ['Sessions continue automatically when the usage limit resets'],
    },
    categories: [
      {
        label: { zh: '新增', en: 'Added' },
        items: {
          zh: ['额度用完时显示恢复时间，到点自动发送「继续」；等待期间自己发消息即取消'],
          en: ['When the usage limit is hit, shows the reset time and sends "Continue" automatically; sending a message yourself cancels it'],
        },
      },
      {
        label: { zh: '修复', en: 'Fixed' },
        items: {
          zh: ['裸网址后面紧跟中文或全角标点时被一起识别成链接'],
          en: ['Bare URLs followed by Chinese text or full-width punctuation swallowed the following text'],
        },
      },
    ],
  },
  {
    version: '1.5.3',
    date: '2026-10-30',
    highlights: {
      zh: ['深色主题换成四套新配色；还没回应就终止时撤回消息；远程附件上传更稳'],
      en: ['Four new dark themes; stopping before a reply takes the message back; more reliable remote attachments'],
    },
    categories: [
      {
        label: { zh: '新增', en: 'Added' },
        items: {
          zh: [
            '消息发出后还没回应就终止时，撤回并放回输入框，附件和技能一并恢复',
            '远程项目添加附件时可以取消',
            '支持 /login 命令，主页显示当前登录账号和订阅类型',
          ],
          en: [
            'Stopping before any reply takes the message back into the input, with its attachments and skills',
            'Remote attachment uploads can be canceled',
            '/login command, and the home screen shows the signed-in account and plan',
          ],
        },
      },
      {
        label: { zh: '调整', en: 'Changed' },
        items: {
          zh: [
            '深色主题改为夜樱、墨绿、琥珀、深海，与浅色一一对应；Tokyo Night、Dracula 已删除，选过的自动回退到夜樱',
            '「终端」主题调整配色',
            '消息里的文件名放不下时才截断',
            '更新 CLI 时原地更新当前使用的那一份，官方安装优先',
          ],
          en: [
            'Dark themes are now four counterparts of the light ones; Tokyo Night and Dracula are removed and fall back to the new default',
            'Refined colors for the Terminal theme',
            'File names in messages are truncated only when they do not fit',
            'Updating the CLI updates the copy in use in place, preferring the official install',
          ],
        },
      },
      {
        label: { zh: '修复', en: 'Fixed' },
        items: {
          zh: ['远程项目附件偶发一直「处理中」', '进程启动期间点终止杀不掉进程', '含空格的文件路径不能点击'],
          en: ['Remote attachments sometimes stayed in "processing"', 'Stopping during process startup did not end the process', 'File paths containing spaces could not be clicked'],
        },
      },
    ],
  },
  {
    version: '1.5.2',
    date: '2026-10-29',
    highlights: {
      zh: ['新增「终端」主题；文件可另存为；会话列表显示「待选择」'],
      en: ['New "Terminal" theme; Save as for files; "Needs you" status in the session list'],
    },
    categories: [
      {
        label: { zh: '新增', en: 'Added' },
        items: {
          zh: [
            '「终端」深色主题：命令行控制台风格，纯黑底、荧光绿强调色、等宽字体',
            '文件预览可另存为，本机与远程文件都能直接保存到本机',
            '会话等你确认或选择时，列表显示「待选择」',
          ],
          en: [
            '"Terminal" dark theme: console style with a black background, green accent and monospace font',
            'Save as in the file preview, for both local and remote files',
            'Sessions waiting for your confirmation or choice show "Needs you" in the list',
          ],
        },
      },
      {
        label: { zh: '调整', en: 'Changed' },
        items: {
          zh: ['设置页去掉外观栏，点主题即切到其深浅'],
          en: ['The appearance row is gone from settings; picking a theme switches to its light or dark mode'],
        },
      },
      {
        label: { zh: '修复', en: 'Fixed' },
        items: {
          zh: ['刚发出的消息立即编辑重发时提示「无法定位回退点」'],
          en: ['Editing and resending a just-sent message reported that the rewind point could not be found'],
        },
      },
    ],
  },
  {
    version: '1.5.1',
    date: '2026-10-29',
    highlights: {
      zh: ['项目可在本机隐藏；退出更快；提示建议刷新修复'],
      en: ['Hide projects on this device; faster exit; prompt suggestion refresh fix'],
    },
    categories: [
      {
        label: { zh: '新增', en: 'Added' },
        items: {
          zh: ['项目可在本机隐藏，之后新建的会话也一并隐藏，列表底部可临时显示'],
          en: ['Projects can be hidden on this device, including sessions created later; show them from the bottom of the list'],
        },
      },
      {
        label: { zh: '调整', en: 'Changed' },
        items: {
          zh: ['退出时先隐藏窗口，再在后台结束 CLI 进程', '侧栏文字 Logo 改为 CDeck'],
          en: ['On exit the window hides first while CLI processes shut down in the background', 'Sidebar wordmark is now CDeck'],
        },
      },
      {
        label: { zh: '修复', en: 'Fixed' },
        items: {
          zh: ['提示建议换到下一轮后，输入框仍显示上一轮的内容'],
          en: ['The input kept showing the previous prompt suggestion after a new one arrived'],
        },
      },
    ],
  },
  {
    version: '1.5.0',
    date: '2026-10-28',
    highlights: {
      zh: ['提示建议：每轮回复后预测下一句话，按 Tab 填入'],
      en: ['Prompt suggestions: predicts your next message after each reply, press Tab to fill it in'],
    },
    categories: [
      {
        label: { zh: '新增', en: 'Added' },
        items: {
          zh: [
            '提示建议：输入框为空时显示预测的下一句话，按 Tab 填入，可在通用设置中关闭',
            '新建会话没发消息就切走时自动移除，写了内容的草稿保留',
            '左上角 Logo 旁显示当前版本号',
            '收起项目时一并收起展开的其余会话',
          ],
          en: [
            'Prompt suggestions: an empty input shows the predicted next message, press Tab to fill it in; can be turned off in General settings',
            'New sessions left without sending a message are removed automatically; drafts with text are kept',
            'Current version shown next to the logo',
            'Collapsing a project also collapses its expanded sessions',
          ],
        },
      },
      {
        label: { zh: '调整', en: 'Changed' },
        items: {
          zh: ['双方头像统一为 40px，单行气泡与头像等高'],
          en: ['Both avatars are 40 px, and single-line bubbles match their height'],
        },
      },
      {
        label: { zh: '修复', en: 'Fixed' },
        items: {
          zh: ['回复结束后视图停在回复开头', '右侧轮次导航高亮跳动、显示不准'],
          en: ['The view stopped at the start of a reply instead of the end', 'Turn navigation highlight jumped or was inaccurate'],
        },
      },
    ],
  },
  {
    version: '1.4.5',
    date: '2026-10-28',
    highlights: {
      zh: ['运行指示器显示真实进度；远程会话与附件问题修复'],
      en: ['Activity indicator shows real progress; remote session and attachment fixes'],
    },
    categories: [
      {
        label: { zh: '新增', en: 'Added' },
        items: {
          zh: [
            '运行指示器显示正在执行的动作和对象（读取、运行、搜索），并行时显示其余数量',
            '复制消息文本时，文件链接带上完整路径',
            '主页底部显示当前版本号',
          ],
          en: [
            'Activity indicator shows the current action and target (read, run, search), with a count of parallel tools',
            'Copying message text includes full paths for file links',
            'Home screen shows the current version',
          ],
        },
      },
      {
        label: { zh: '修复', en: 'Fixed' },
        items: {
          zh: [
            '会话列表右侧的时间不刷新',
            '远程模式下新建会话出现影子行、没有自动命名',
            '远程项目添加附件一直显示加载中',
            '回复权限请求或提问后运行状态不正确',
          ],
          en: [
            'Session list times did not update',
            'Shadow rows and missing titles for new sessions in remote mode',
            'Adding attachments in remote projects kept loading forever',
            'Wrong activity status after answering a permission request or question',
          ],
        },
      },
    ],
  },
  {
    version: '1.4.4',
    date: '2026-10-28',
    highlights: {
      zh: ['每轮回复显示用时；修复新建会话后的影子行'],
      en: ['Each reply shows how long it took; fixed ghost rows after starting a new session'],
    },
    categories: [
      {
        label: { zh: '新增', en: 'Added' },
        items: {
          zh: ['每轮回复结束后显示用时，历史会话同样显示'],
          en: ['Each turn shows how long it took once finished, including in past sessions'],
        },
      },
      {
        label: { zh: '调整', en: 'Changed' },
        items: {
          zh: ['发送消息后自动跳到底部', '项目根目录中不存在的文件名链接显示为灰色，不再点开后报错'],
          en: ['Sending a message scrolls to the bottom', 'File-name links not found in the project root are greyed out instead of failing to open'],
        },
      },
      {
        label: { zh: '修复', en: 'Fixed' },
        items: {
          zh: ['新建会话后列表里出现没有标题的影子行，选中一个会同时选中另一个'],
          en: ['A ghost untitled row appeared after starting a new session, and selecting one selected both'],
        },
      },
    ],
  },
  {
    version: '1.4.3',
    date: '2026-10-27',
    highlights: {
      zh: ['顶部栏显示 Git 分支与 gh 登录状态；会话列表更清爽'],
      en: ['Git branch and gh login status in the top bar; a tidier session list'],
    },
    categories: [
      {
        label: { zh: '新增', en: 'Added' },
        items: {
          zh: [
            'Git 小标签：当前分支、未提交改动数，点击查看提交署名、GitHub 账号与远程地址，gh 登录有问题时给出提醒',
            '项目展开后默认只显示 5 个会话，其余可展开',
            '隐藏工作目录在系统临时目录下的一次性会话',
          ],
          en: [
            'Git chip: current branch and uncommitted changes; click for commit identity, GitHub account and remote URL, with a hint when gh login needs attention',
            'Projects show 5 sessions by default, expandable to the rest',
            'One-off sessions whose working directory is in the system temp folder are hidden',
          ],
        },
      },
      {
        label: { zh: '调整', en: 'Changed' },
        items: {
          zh: ['工具调用预览不再截断，展开后的输出区域加高', '标题栏透明，面板背景延伸到窗口顶部'],
          en: ['Tool call previews are no longer truncated, and expanded output is taller', 'Transparent title bar with panel backgrounds reaching the top of the window'],
        },
      },
      {
        label: { zh: '修复', en: 'Fixed' },
        items: {
          zh: ['打开会话后没有滚动到末尾', '删除远程会话后仍显示在列表里'],
          en: ['Opening a session did not scroll to the end', 'Deleted remote sessions stayed in the list'],
        },
      },
    ],
  },
  {
    version: '1.4.2',
    date: '2026-10-26',
    highlights: {
      zh: ['免安装版也支持应用内更新'],
      en: ['In-app updates for the portable build'],
    },
    categories: [
      {
        label: { zh: '新增', en: 'Added' },
        items: {
          zh: [
            '免安装版下载新版本并校验签名后替换自身，自动重新打开',
            '免安装版更新后统一命名为 ClaudeDeck.exe，旧版本文件和下载残留自动清理',
            '更新后程序路径变化时，开机自启自动改用新路径',
          ],
          en: [
            'The portable build downloads, verifies and replaces itself, then relaunches',
            'After updating, the portable build is always named ClaudeDeck.exe; old files and leftovers are cleaned up',
            'Autostart follows the new path when the update changes it',
          ],
        },
      },
    ],
  },
  {
    version: '1.4.1',
    date: '2026-10-26',
    highlights: {
      zh: ['支持应用内更新'],
      en: ['In-app updates'],
    },
    categories: [
      {
        label: { zh: '新增', en: 'Added' },
        items: {
          zh: [
            '启动后自动检查新版本，顶栏出现更新按钮；安装版可直接下载并安装，装完自动重新打开',
            '免安装版发现新版本时引导到发布页手动下载',
            '设置页底栏恢复「检查更新」按钮',
            '安装更新前，如有任务正在运行会先确认，并有序结束所有会话',
          ],
          en: [
            'Checks for new versions on startup and shows an update button in the top bar; the installed build downloads, installs and relaunches in place',
            'The portable build opens the releases page to download the new version manually',
            'The "Check for Updates" button is back in the settings footer',
            'Before installing, running tasks are confirmed and all sessions are shut down cleanly',
          ],
        },
      },
    ],
  },
  {
    version: '1.4.0',
    date: '2026-10-23',
    highlights: {
      zh: ['全新主题方案与自绘标题栏；对话中显示上下文压缩提示'],
      en: ['New theme presets and custom title bar; context compaction notices in the conversation'],
    },
    categories: [
      {
        label: { zh: '新增', en: 'Added' },
        items: {
          zh: [
            '主题方案：浅色、深色各选一套，随外观自动切换',
            '自绘标题栏，与主题背景或自定义壁纸融为一体',
            '上下文压缩后，对话里显示压缩前后 token 数、保留的文件和压缩摘要',
            '文件预览可复制内容',
            '消息里的文件路径支持行号和中文路径',
          ],
          en: [
            'Theme presets: pick one light and one dark theme, switched with the appearance',
            'Custom title bar that blends with the theme background or wallpaper',
            'After context compaction, the conversation shows token counts, kept files and the summary',
            'Copy content from the file preview',
            'File paths in messages support line numbers and non-ASCII names',
          ],
        },
      },
      {
        label: { zh: '调整', en: 'Changed' },
        items: {
          zh: [
            '自定义背景上传时自动压缩，固定铺满',
            '打开设置时长会话不再卡顿',
            '远程文件树扫描更深、条目上限更高',
          ],
          en: [
            'Custom backgrounds are compressed on upload and always fill the window',
            'Opening settings no longer stalls long conversations',
            'Remote file tree scans deeper and lists more entries',
          ],
        },
      },
      {
        label: { zh: '修复', en: 'Fixed' },
        items: {
          zh: ['远程项目的文件打开、附件读取与路径恢复问题', '背景图过大时操作被打断'],
          en: ['Opening files, reading attachments and restoring paths in remote projects', 'Actions interrupted when the background image was too large'],
        },
      },
    ],
  },
  {
    version: '1.3.0',
    date: '2026-10-22',
    highlights: {
      zh: ['与终端 claude 打通：跟随 CLI 配置、会话互相续接、显示终端会话'],
      en: ['Works hand in hand with terminal claude: follow CLI config, shared sessions, terminal sessions in the list'],
    },
    categories: [
      {
        label: { zh: '新增', en: 'Added' },
        items: {
          zh: [
            '「跟随 CLI 配置」：App 启动的会话与终端行为一致，模型与思考档位可选「CLI 默认」',
            '终端续接会话时 App 自动同步，下次发送接上最新上下文',
            '运行中发送的消息直接交给 CLI，在工具调用间隙插入本轮',
            '会话列表显示终端里运行的 claude 会话（本机与远程），回复完成时标记未读',
            'App 启动的会话出现在终端 /resume 列表里',
            '用量显示距重置的剩余时间',
          ],
          en: [
            '"Follow CLI config": sessions started by the app behave like terminal claude; model and thinking level can use "CLI default"',
            'Sessions continued in the terminal sync back automatically, and the next message resumes the latest context',
            'Messages sent while running go straight to the CLI and join the current turn between tool calls',
            'Session list shows claude sessions running in terminals (local and remote) and marks them unread when they finish',
            'Sessions started by the app appear in the terminal /resume list',
            'Usage shows time remaining until reset',
          ],
        },
      },
      {
        label: { zh: '调整', en: 'Changed' },
        items: {
          zh: [
            '会话列表按最后发言时间排序，不再来回跳动',
            '选项卡重新设计，支持上一步，悬浮显示不挤占消息区',
            '美化 Markdown 表格、代码、引用、列表与脚注',
          ],
          en: [
            'Sessions are sorted by last prompt time and no longer jump around',
            'Redesigned question cards with a Back button, floating above the input bar',
            'Polished Markdown tables, code, quotes, lists and footnotes',
          ],
        },
      },
      {
        label: { zh: '修复', en: 'Fixed' },
        items: {
          zh: ['公式错位与裁切', '任务栏图标发糊'],
          en: ['Misaligned or clipped math formulas', 'Blurry taskbar icon'],
        },
      },
    ],
  },
  {
    version: '1.2.2',
    date: '2026-10-14',
    highlights: {
      zh: ['全新「探头猫」图标，应用、任务栏、托盘风格统一'],
      en: ['New "peeking cat" icon, consistent across app, taskbar and tray'],
    },
    categories: [
      {
        label: { zh: '调整', en: 'Changed' },
        items: {
          zh: [
            '应用图标、任务栏、托盘、侧栏 Logo 统一为「探头猫」',
            '图标包含 16–256px 多种尺寸，小尺寸使用简化图形，任务栏不再发糊',
          ],
          en: [
            'App icon, taskbar, tray and sidebar logo now share the "peeking cat" design',
            'Icons ship in sizes from 16 to 256 px with a simplified small version, so the taskbar icon is no longer blurry',
          ],
        },
      },
    ],
  },
  {
    version: '1.2.1',
    date: '2026-10-14',
    highlights: {
      zh: ['长会话切换更流畅；会话列表显示后台任务；退出确认与运行状态修复'],
      en: ['Smoother switching for long sessions; background task indicator; exit prompt and running state fixes'],
    },
    categories: [
      {
        label: { zh: '新增', en: 'Added' },
        items: {
          zh: ['会话列表显示 CLI 后台任务运行状态（绿色转圈）'],
          en: ['Session list shows running CLI background tasks (green spinner)'],
        },
      },
      {
        label: { zh: '调整', en: 'Changed' },
        items: {
          zh: [
            '长会话分段渲染，滚到顶部再加载更早的消息',
            '加载会话时去掉截图等大块数据，切换会话不再卡顿',
            '会话文件没变化时不再重复读取',
          ],
          en: [
            'Long sessions render in pages; earlier messages load when scrolling up',
            'Screenshots and other bulky data are dropped when loading sessions, so switching no longer stalls',
            'Unchanged session files are no longer re-read',
          ],
        },
      },
      {
        label: { zh: '修复', en: 'Fixed' },
        items: {
          zh: [
            '退出确认把已结束的会话也算作运行中',
            '加载会话途中切走后一直显示「运行中」',
            '右键菜单靠近窗口边缘时显示不全',
          ],
          en: [
            'Exit prompt counted finished sessions as running',
            'Session stuck in "running" after switching away during loading',
            'Context menu clipped near window edges',
          ],
        },
      },
    ],
  },
  {
    version: '1.2.0',
    date: '2026-10-12',
    highlights: {
      zh: ['远程项目文件树与终端恢复命令；排队消息、计划审批等多项修复；数据目录统一'],
      en: ['Remote file tree and terminal resume command; fixes for queued messages, plan approval and more; unified data directory'],
    },
    categories: [
      {
        label: { zh: '新增', en: 'Added' },
        items: {
          zh: [
            '远程项目支持只读文件树',
            '会话右键菜单新增「复制终端恢复命令」',
            '模型列表补齐 Opus 5.5、Sonnet 5.5、Opus 4.8、Opus 4.7',
            '错误页显示可复制的错误详情',
          ],
          en: [
            'Read-only file tree for remote projects',
            'Session menu: copy terminal resume command',
            'Model list adds Opus 5.5, Sonnet 5.5, Opus 4.8 and Opus 4.7',
            'Error page shows copyable error details',
          ],
        },
      },
      {
        label: { zh: '调整', en: 'Changed' },
        items: {
          zh: [
            '应用数据统一放到 %APPDATA%\\ClaudeDeck，首次启动自动迁移旧数据',
            '5 小时 / 7 天用量改读 CLI 的 rate_limit_event，不再使用 statusLine 钩子',
            '排队中的消息显示在列表底部，真正发送时才进入聊天记录',
            '会话列表、搜索、加载改在后台线程读取文件，界面不再卡顿',
          ],
          en: [
            'App data unified under %APPDATA%\\ClaudeDeck with automatic migration',
            '5-hour / 7-day usage now read from the CLI rate_limit_event instead of a statusLine hook',
            'Queued messages wait at the bottom and join the chat only when sent',
            'Session list, search and loading read files off the UI thread',
          ],
        },
      },
      {
        label: { zh: '修复', en: 'Fixed' },
        items: {
          zh: [
            '批准计划后写文件仍弹权限卡',
            '1M 上下文会话显示 100% 并误触发自动压缩',
            '远程会话无法启动（CLIXML）、附件与斜杠命令读取本机',
            '输入框附件同步导致的无限更新；事件监听泄漏',
            '已完成消息里的空思考块显示「思考中...」',
          ],
          en: [
            'Approving a plan still asked permission for file writes',
            '1M-context sessions showed 100% and auto-compacted early',
            'Remote sessions failed to start (CLIXML); attachments and slash commands read locally',
            'Infinite update loop from attachment sync; event listener leaks',
            'Empty thinking blocks showed "Thinking..." on finished messages',
          ],
        },
      },
    ],
  },
  {
    version: '1.1.0',
    date: '2026-10-06',
    highlights: {
      zh: ['自用版本 ClaudeDeck 首个发布：会话同步、远程主机、用量显示'],
      en: ['First ClaudeDeck release: session sync, remote hosts, usage display'],
    },
    categories: [
      {
        label: { zh: '新增', en: 'Added' },
        items: {
          zh: [
            '会话列表以 CLI 的 projects 目录为准，按项目分组并实时同步',
            'SSH 远程主机：侧栏切换本地/远程，远程会话可新建、改名、归档、删除',
            '用量显示：token 统计、费用估算、5 小时 / 7 天真实用量状态条',
            '直接编辑已发送的消息；未读标记与任务栏角标',
            '系统托盘、关闭时最小化、开机自启动、界面设置页',
          ],
          en: [
            'Session list follows the CLI projects directory, grouped by project with live sync',
            'SSH remote hosts with a local/remote switch; create, rename, archive and delete remote sessions',
            'Usage display: token stats, cost estimate, real 5-hour / 7-day usage bar',
            'Edit sent messages; unread markers and taskbar badge',
            'System tray, minimize on close, launch at startup, interface settings',
          ],
        },
      },
      {
        label: { zh: '调整', en: 'Changed' },
        items: {
          zh: [
            '项目改名为 ClaudeDeck，关闭应用内自动更新',
            '模型、思考强度、权限模式选项与当前 Claude Code 保持一致',
            '按模型识别上下文窗口与自动压缩阈值',
          ],
          en: [
            'Renamed to ClaudeDeck; in-app updater disabled',
            'Model, thinking and permission options match current Claude Code',
            'Context window and auto-compact threshold follow the selected model',
          ],
        },
      },
    ],
  },
  {
    version: '1.0.8',
    date: '2026-08-04',
    highlights: {
      zh: ['修复 AskUserQuestion、历史会话、上下文恢复与思考显示回归'],
      en: ['AskUserQuestion, session history, context restore, and thinking display regression fixes'],
    },
    categories: [
      {
        label: { zh: '修复', en: 'Fixed' },
        items: {
          zh: [
            'AskUserQuestion 选择结果按问题原文组装并通过控制协议真实回传，不再只显示已响应',
            '历史列表不再过滤尚无助手记录的会话，避免 v1.0.7 升级后旧对话消失',
            '重新打开会话时恢复最新上下文快照，并对重复消息记录去重，避免归零或双倍计算',
            '已完成的思考过程默认展开，直接显示小字思考内容',
            '启动诊断日志不再记录提示词、回复、思考内容或工具参数',
          ],
          en: [
            'AskUserQuestion selections are keyed by question text and delivered through the control protocol',
            'Sessions without an assistant record remain visible instead of disappearing from history',
            'Reopened sessions restore the latest context snapshot with duplicate message usage removed',
            'Completed thinking details are expanded by default',
            'Startup diagnostics no longer record prompts, replies, thinking text, or tool input',
          ],
        },
      },
    ],
  },
];

export function getChangelog(version: string): ChangelogEntry | null {
  return CHANGELOG.find((e) => e.version === version) || null;
}
