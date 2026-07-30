# 初始架构

## 应用分层

- 前端：React + TypeScript，负责项目导航、富文本编辑、预览和交互状态。
- 编辑器：TipTap，保存结构化 JSON 文档。
- 后端：Tauri + Rust，负责 SQLite、文件资源和桌面系统能力。
- 数据库：每个创作项目使用独立 SQLite 数据库保存文档、引用、Flag 与设置。

## 前端目录

- `src/app/`：应用入口、路由和全局状态。
- `src/components/`：可复用界面组件。
- `src/features/`：按业务能力组织的项目、文档、反链与 Flag 模块。
- `src/lib/`：Tauri 调用、工具函数和通用服务。
- `src/styles/`：全局样式与设计令牌。
- `src/types/`：前端共享类型。

## Rust 目录

- `src-tauri/src/`：Tauri 命令、数据库访问与领域逻辑。
- `src-tauri/migrations/`：SQLite schema 迁移。
- `src-tauri/capabilities/`：Tauri 权限配置。

