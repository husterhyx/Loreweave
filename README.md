# Loreweave

![Square89x89Logo.png](src-tauri/icons/Square71x71Logo.png)

Loreweave 是一款面向小说、游戏与剧本创作的 Windows 本地优先富文本编辑器。它以项目管理世界观、正文、补充说明与 Flag，让创作资料、关联关系与写作内容保存在同一处。项目主体代码由Codex完成。

当前开发版本为 `1.5.0`。

## 主要功能

- 项目与文档管理：设定、正文、补充说明、Flag 四类文档；支持目录、拖动排序、重命名、删除与自定义图标。
- 富文本写作：标题、加粗、斜体、删除线、下划线、文字颜色、高亮、引用、标注、遮罩文本与在线图片。
- 创作关联：设定名称自动关联、手动链接、悬浮预览、本文关联与相关提及。
- Flag 管理：在正文中插入铺垫或回收标记，查看状态、引用位置及相邻文本预览。
- 阅读与检索：编辑/预览模式、文档大纲、全文搜索、前进/后退与正文连续阅读。
- 本地可靠性：SQLite 项目数据库、图片素材去重、自动保存、自动安全备份、项目导入导出。
- AI 接入：[MCP 使用说明](docs/mcp.md)，支持复制客户端配置、按项目授权、精简或批量读取、查询版本间的变化和恢复操作。
- 个人云同步：自建服务器同步全部项目和图片，支持离线编辑、多设备同步及覆盖/删除记录恢复。
- 个性化：日间/夜间主题、字体与排版偏好、预览长度、自动翻页与减少动画。

## 界面

![1785765143139.png](docs/imgs/1785765143139.png)

![1785765255542.png](docs/imgs/1785765255542.png)

## 数据与隐私

Loreweave 默认仅在本机保存。主动启用云同步后，全部项目内容和图片会上传到你配置的个人服务器。

- 开发模式的数据位于仓库根目录的 `local-projects`。
- 安装版的项目数据位于 `%APPDATA%\Loreweave\local-projects\`，可在「应用设置 → 本地存储」查看实际项目目录。
- 每个项目使用独立 UUID 目录，其中包含 `loreweave.sqlite`、图片素材`assets/`和 `backups/` 备份。
- 云端同步支持 HTTPS 地址 + Token、离线编辑、自动/手动同步和恢复记录。支持通过本机 MCP 接入外部 AI。
- [云同步说明](docs/cloud-sync.md) · [VPS 一键部署与维护](docs/server-management.md)

## 配置个人云同步

云同步是可选功能，需要自己的服务器；不启用时可完整使用本地编辑和备份。

### 1. 部署同步服务器

准备 Linux x86_64 VPS、一个解析到它的独立子域名（例如 `sync.example.com`），以及 Nginx、Certbot、systemd 等依赖。确保域名的 A/AAAA 记录正确、80/443 端口可访问。完整前提见 [部署与维护文档](docs/server-management.md)。

在服务器终端运行：

```bash
curl -fSL https://raw.githubusercontent.com/husterhyx/Loreweave/main/deploy/server/manage.sh -o /tmp/loreweave-manage.sh
sudo bash /tmp/loreweave-manage.sh
```

选择安装，依次输入域名、证书邮箱和本机监听端口（默认 `32110`），确认后脚本配置服务和 HTTPS。安装器从 GitHub 正式 Release 下载预编译服务端及校验文件，无需在 VPS 编译 Rust。若提示域名已有 Nginx 配置，请检查已有站点或换用空闲子域名。

安装结束后保存生成的 Token；原 Token 只在生成时显示。客户端使用 `https://sync.example.com`，无需追加 `/api/v1` 或本机监听端口。此处域名均为示例，替换成自己的地址。

### 2. 在 Loreweave 中连接

1. 打开「应用设置 → 本地存储」，找到「云端同步」。
2. 填写服务器 HTTPS 地址和连接 Token，点击「测试连接」。
3. 连接成功后，打开「启用自动同步全部项目」，点击「保存配置」。仅切换开关不会保存。
4. 点击「立即同步」，确认待同步项清空且「上次成功」时间更新。
5. 在其他设备填写同一地址和 Token，重复以上步骤。已有项目会合并，同名但不同 UUID 的项目会同时保留。

Token 保存于 Windows 凭据管理器；同一地址已保存 Token 时可留空。请勿把真实地址、Token 或个人数据提交到仓库。

### 3. 同步与恢复

- 启用后同步全部项目（包括示例、帮助项目）和图片；主题、字体及阅读位置各设备独立。
- 应用运行时，本地保存后约 3 秒触发同步，并每 30 秒检查变化；离线仍可编辑，联网后重试。
- 同一文档采用较新修改优先，覆盖和删除记录保留 30 天，可在「恢复记录」查看并恢复。建议同时启用本地安全备份。
- 关闭自动同步后点击「保存配置」生效，不会删除云端数据。服务器管理员能够读取正文，当前不是端到端加密。
- Token 遗失时在服务器执行 `sudo loreweave-manage rotate-token`，再更新各设备配置。维护可使用 `status`、`diagnose`、`backup` 和 `update` 子命令。

连接失败时核对 HTTPS 地址、DNS、证书及 Token；恢复服务器备份后，按应用提示选择「重新合并本地」或「以云端重建本地」。详细规则见 [云同步说明](docs/cloud-sync.md)。

## 通过 MCP 接入 AI

在「应用设置 → AI 功能」启用本机 MCP，为指定项目授予只读、读写建议或完整读写权限，直接复制 Codex TOML 或其他客户端的 JSON 配置。保持 Loreweave 运行，并在 AI 客户端加载配置后连接。JSON 配置适用于支持 Streamable HTTP 和自定义请求头的客户端。

1.5.0 新增[审阅中心](docs/mcp.md#批注与按需审阅)。选中文字点「评」添加批注，回复、对照整篇建议、逐条接受或撤销。本地保存后轻量检查引用、Flag 与记忆来源。需要 AI 判断时，主动复制审阅请求给外部客户端。读写建议权限可提交意见与待确认记忆，不能直接改稿。审阅数据随完整备份保存，暂不参与云同步。

1.4.0 支持选择项目类型、自定义创作说明和管理项目记忆。选中文字后点「记」，或从侧栏「项目记忆」开始。外部 AI 可以[按任务获取资料和提交候选](docs/mcp.md#项目记忆与写作上下文)。类型、说明、记忆及摘要随本地项目备份保存，暂不参与云同步。

1.3.0 增加了按需读取。让 AI 用精简目录找文档，按段批量读取正文和 Flag，或只检查上次记录之后改动的内容。建立变化基线和比较版本都在本机完成。详见 [读取与增量查询](docs/mcp.md#按需读取与增量查询)。

写操作会校验版本并记录恢复快照；遇到自动保存时最多等待 4 秒，保存完成后继续。持续编辑或保存冲突时仍会保护本地草稿。连接配置含 Token，请妥善保管。完整工具和恢复说明见 [MCP 使用说明](docs/mcp.md)。

## 技术栈

- 桌面端：Tauri 2 + Rust
- 前端：React + TypeScript + Vite
- 编辑器：TipTap
- 数据库：SQLite（rusqlite）

## 目录说明

```text
src/                 React 界面、编辑器扩展与 Tauri 调用
src-tauri/           Rust 后端、SQLite 迁移、权限与应用打包配置
docs/                架构与开发规划文档
tests/               Vitest 前端单元测试；Rust 后端测试位于 src-tauri/src/
scripts/             内置帮助模板维护脚本（Node.js 22.13+）
```

## 开发检查

```bash
npm test
npm run build
cd src-tauri && cargo test
```

仓库根目录运行 `cargo test --workspace --locked` 可检查同步服务端和协议；运行 `npm run tauri build -- --bundles nsis -- --locked` 构建 Windows 安装包。

内置帮助位于 `src-tauri/resources/help-project`。运行 `node scripts/update-bundled-help.mjs` 可更新其中的设置、云同步、MCP 和常见问题内容。帮助模板只在首次初始化时导入，升级不会覆盖用户已经编辑过的帮助项目。

## 更新检查

“应用设置 → 关于与更新”会检查 GitHub 上的最新正式 Release。

## 开源许可

Loreweave 采用 [MIT License](LICENSE) 发布。

## 反馈

- 发现问题、提出功能建议或提交改进前，请先在 [GitHub Issues](https://github.com/husterhyx/Loreweave/issues) 中说明使用场景与复现步骤。
- 本项目的第三方组件及其许可证信息见 [第三方组件说明](docs/third-party-notices.md)。

## 后续方向

- 时间线功能的引入
- 引入英文语言
- 持续完善多设备同步与恢复体验
- AI 故事逻辑、设定一致性与文字问题检查
