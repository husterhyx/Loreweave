# Loreweave

![Square89x89Logo.png](src-tauri/icons/Square71x71Logo.png)

Loreweave 是一款面向小说、游戏与剧本创作的 Windows 本地优先富文本编辑器。它以项目管理世界观、正文、补充说明与 Flag，让创作资料、关联关系与写作内容保存在同一处。项目主体代码由Codex完成。

当前版本：`1.1.0`

## 主要功能

- 项目与文档管理：设定、正文、补充说明、Flag 四类文档；支持目录、拖动排序、重命名、删除与自定义图标。
- 富文本写作：标题、加粗、斜体、删除线、下划线、文字颜色、高亮、引用、标注、遮罩文本与在线图片。
- 创作关联：设定名称自动关联、手动链接、悬浮预览、本文关联与相关提及。
- Flag 管理：在正文中插入铺垫或回收标记，查看状态、引用位置及相邻文本预览。
- 阅读与检索：编辑/预览模式、文档大纲、全文搜索、前进/后退与正文连续阅读。
- 本地可靠性：SQLite 项目数据库、图片素材去重、自动保存、自动安全备份、项目导入导出。
- 个性化：日间/夜间主题、字体与排版偏好、预览长度、自动翻页与减少动画。

## 界面

![1785765143139.png](docs/imgs/1785765143139.png)

![1785765255542.png](docs/imgs/1785765255542.png)

## 数据与隐私

Loreweave 默认仅在本机保存。主动启用云同步后，全部项目内容和图片会上传到你配置的个人服务器。

- 开发模式的数据位于仓库根目录的 `local-projects`。
- 安装版的数据位于 `%APPDATA%\Loreweave\`。
- 每个项目使用独立 UUID 目录，其中包含 `loreweave.sqlite`、图片素材`assets/`和 `backups/` 备份。
- 云端同步支持 HTTPS 地址 + Token、离线编辑、自动/手动同步和恢复记录。AI 功能仍未启用。
- [云同步说明](docs/cloud-sync.md) · [VPS 一键部署与维护](docs/server-management.md)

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
```

## 开发检查

```bash
npm test
npm run build
cd src-tauri && cargo test
```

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
