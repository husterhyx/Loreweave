# Loreweave

**在 Windows 上写长篇故事，随时查清人物在这一刻经历过什么、知道什么。**

[下载 Windows x64 安装包](https://github.com/husterhyx/Loreweave/releases/download/v1.10.1/Loreweave_1.10.1_x64-setup.exe) · [1.10.1 更新说明](https://github.com/husterhyx/Loreweave/releases/tag/v1.10.1) · [写作指南](docs/writing-guide.md) · [连接 AI](docs/mcp.md) · [反馈问题](https://github.com/husterhyx/Loreweave/issues)

Loreweave 是一款本地优先的富文本编辑器，适合小说、游戏剧本和动画剧本创作。正文、设定、补充说明和伏笔放在同一项目里。无需账号、服务器或 AI 即可写作、检索和备份。

**写作界面**　左侧整理章节、设定和伏笔，中间写正文，右侧查看大纲和本文关联的资料。

![Loreweave 三栏写作界面，正文中的关联词带有下划线，右侧列出对应文档和引用次数。](docs/imgs/1785765255542.png)

## 安装与升级

1. 下载 [Loreweave_1.10.1_x64-setup.exe](https://github.com/husterhyx/Loreweave/releases/download/v1.10.1/Loreweave_1.10.1_x64-setup.exe)。升级前建议在「应用设置 → 本地存储 → 导出当前项目」备份重要作品，然后退出程序并运行安装包。
2. 初次使用可打开「帮助 1.10.1｜开始你的第一篇故事」，或在示例短篇中试用设定关联和 Flag。更新后可从项目列表找到新版帮助。
3. 以后可在「应用设置 → 关于与更新」检查版本。安装版启用自动检查后，每 24 小时最多检查一次 GitHub 正式版，发现更高版本才提示。

**项目首页**　可以直接打开本地作品、创建新项目，或从备份恢复作品。

![Loreweave 项目首页，创建项目和导入备份按钮下方列出了帮助项目与示例短篇。](docs/imgs/1785765143139.png)

**升级会改动我写过的帮助项目吗？** 从 1.10.1 起，新版首次启动时会把有变化的内置帮助作为独立项目导入。原项目和笔记保留。已经导入的同一版帮助，即使改名或删除，也不会在每次启动时重新出现。

需要找回帮助时，下载 [帮助项目备份](https://github.com/husterhyx/Loreweave/releases/download/v1.10.1/Loreweave-help-1.10.1.loreweave)，在「应用设置 → 本地存储 → 导入项目备份」中选择它。手动导入每次都会新建项目，已有新版帮助时无需重复导入。

## 写第一段有时间变化的故事

> 出海第九天，阿禾发现航海日志被人改过。她开始怀疑师父沈砚，却还不知道他一直在暗中保护她。下一章写到两人初遇时，怎样查到她当时信任谁？

在正文给回忆片段标上时间，悬停在「阿禾」上就能看到她当时的公开状态和此前经历。打开关系中心，还可以对比事件发生前后，查看谁拿到了铜哨、谁只获得了线索。

![关系中心示例。出海第九天，阿禾对沈砚从信任变为怀疑，右栏列出关系、随身物品和知情变化。](docs/imgs/relations-1.10.1.png)

| 想做的事 | 在 Loreweave 中操作 |
| --- | --- |
| 建人物卡 | 在「设定」里新建人物阿禾和沈砚，填写简介。可加封面、别名和自定义属性。专属别名可开启自动关联。 |
| 写出两人的初始关系 | 打开「关系中心 → 初始资料」，添加阿禾对沈砚的「信任」。师徒称谓可另建一条，两个方向分别填「师父」和「徒弟」。 |
| 让关系随事件改变 | 选中「信任」，点「记录一次变化」，关联「航海日志被人改过」事件。选择发生后生效，把关系改为「怀疑」。 |
| 插入回忆 | 选中正文片段点「时」，指定较早的故事时间。若只想提到事件而不改变时间，点「事」。 |
| 核对人物经历 | 悬停关联词可见最近三条及总数。按住 **Alt** 单击，按时间线查看全部有依据的此前经历，可切换正序和倒序。 |

在「初始状态」下，右侧列出符合筛选条件的初始关系。点卡片或连线查看详情，点画布空白处取消选择。用时点左侧的两个箭头连续切换事件，或用「对比」只看变化。

## 继续创作

- **[管理设定与别名](docs/writing-guide.md#设定类型与别名)**　按目录或类型查看资料。选中「父亲」这类共用称谓，点「设」指定此处指代的人物。
- **[安排时间线与剧情线](docs/writing-guide.md#时间线剧情线与事件库)**　没有日期的灵感先放进「待安排」。同一事件可以跨时间线独立排期，也能在多条剧情线的泳道里同时出现。
- **[处理插叙和跨章时间](docs/writing-guide.md#正文时间锚点)**　不同时间线独立推进。下一章默认承接上文，番外可独立计时。
- **[追踪关系与秘密](docs/writing-guide.md#动态关系与设定变化)**　区分「获得线索」和「正式知情」。角色参加事件不会自动知道秘密，冲突的同时变化会提示核对。
- **[记录伏笔、记忆与审阅意见](docs/writing-guide.md#审阅中心与本地检查)**　Flag 跟踪铺垫和回收。「记」保存项目记忆，「评」添加批注。本地检查会提示失效引用、Flag 缺漏和需要复核的记忆，不调用模型。

## 通过 MCP 接入 AI

1. 在「应用设置 → AI 功能」开启本机 MCP 服务，只为要使用的项目授权。初次尝试可选「只读」。希望 AI 提交待确认建议时可选「读写建议」。
2. 复制 Codex TOML 或 MCP JSON 配置，粘贴到支持的客户端并重新连接。保持 Loreweave 运行。**配置包含真实 Token，请勿公开粘贴或截图。**
3. 先试一次只读查询。例如让 AI「只读取第二章和关联的设定，列出阿禾在本章结尾已经知道的线索，附上依据」。

1.10.1 提供 42 个工具。可以按段批量读取、设置返回预算、用增量查询追踪改动。写入会校验版本，遇到冲突优先保留手动草稿。需要模型判断时，由作者在外部客户端发起请求。外部客户端能读取哪些资料取决于项目授权，模型服务如何处理这些内容取决于客户端和服务商。

[连接与权限](docs/mcp.md#连接步骤) · [按需读取与增量查询](docs/mcp.md#按需读取与增量查询) · [审阅](docs/mcp.md#批注与按需审阅) · [冲突与恢复](docs/mcp.md#冲突与恢复)

## 数据与备份

安装版项目默认位于 `%APPDATA%\Loreweave\local-projects\`。每个项目有独立的 SQLite 数据库、图片素材目录和本地备份目录。在「应用设置 → 本地存储」可查看实际路径、设置自动备份或导出 `.loreweave` 完整项目备份。

| 场景 | 建议 |
| --- | --- |
| 日常写作 | 使用自动保存和本地安全备份。定期把重要项目导出到另一块磁盘。 |
| 换机或保留全部创作资料 | 导出当前项目，在新设备导入并核对。项目类型、创作说明、记忆、审阅、设定扩展资料、时间线和动态关系依赖完整项目备份。 |
| 多台电脑编辑正文 | 可选用自建云同步。它会同步全部项目的文档、目录和图片，包括示例和帮助。云同步暂不覆盖上面列出的扩展资料。 |

## 配置个人云同步

有自己的 Linux x86_64 服务器时，可按[部署与维护指南](docs/server-management.md)安装。然后在「应用设置 → 本地存储 → 云端同步」填写 HTTPS 地址和 Token，测试连接，开启自动同步，点击「保存配置」和「立即同步」。

服务器管理员能够读取同步内容。关闭同步不会删除服务器数据。使用前请阅读[同步范围、冲突与恢复规则](docs/cloud-sync.md)。[发布页](https://github.com/husterhyx/Loreweave/releases/latest)同时提供服务端包和 `SHA256SUMS`。

## 本地开发

桌面端使用 Tauri 2、Rust 和 SQLite，前端使用 React、TypeScript、Vite 和 TipTap。Windows 开发环境需要 Node.js 22.13+、Rust、MSVC C++ 构建工具及 WebView2。

```powershell
npm ci
npm run tauri dev
```

开发模式下的项目位于仓库根目录的 `local-projects/`。在仓库根目录运行以下检查和打包命令。

```powershell
npm test
npm run build
cargo test --manifest-path src-tauri/Cargo.toml --locked
cargo test --workspace --locked
npm run tauri build -- --bundles nsis -- --locked
```

内置帮助模板位于 `src-tauri/resources/help-project/`。修改指南后运行 `node scripts/update-bundled-help.mjs`，并核对[发布清单](docs/release-checklist.md)。

[架构说明](docs/architecture.md) · [开发路线图](docs/development-roadmap.md) · [第三方组件](docs/third-party-notices.md) · [MIT 许可](LICENSE)

项目主体代码由 Codex 完成。欢迎在 [GitHub Issues](https://github.com/husterhyx/Loreweave/issues) 提交建议或附上问题的复现步骤。请隐去 Token、服务器地址和未公开的作品内容。
