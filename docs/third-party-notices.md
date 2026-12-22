# 第三方组件说明

Loreweave 使用开源软件组件构建。各组件的版权、许可条件与公告以其各自仓库和发行包中的许可证文件为准。

主要直接依赖包括：

- [Tauri](https://tauri.app/)：桌面应用框架
- [Tauri Updater](https://v2.tauri.app/plugin/updater/) 用于读取更新清单、验证带版本的签名和启动安装程序。
- [Windows 安装模板](../src-tauri/windows/installer.nsi) 基于 [Tauri CLI 2.11.4 的 NSIS 模板](https://github.com/tauri-apps/tauri/blob/tauri-cli-v2.11.4/crates/tauri-bundler/src/bundle/windows/nsis/installer.nsi) 修改，保留[原作者版权和 MIT 许可](../src-tauri/windows/TAURI-LICENSE-MIT.txt)。
- [React](https://react.dev/)：用户界面框架
- [TipTap](https://tiptap.dev/)：富文本编辑器框架
- [Vite](https://vite.dev/)：前端构建工具
- [Lucide](https://lucide.dev/)：图标库
- [rusqlite](https://github.com/rusqlite/rusqlite)：SQLite Rust 绑定
- [Axum / Tokio](https://github.com/tokio-rs/axum)：同步 HTTP 服务与异步运行时
- [keyring](https://github.com/open-source-cooperative/keyring-rs)：Windows 凭据存储
- [RustCrypto](https://github.com/RustCrypto/hashes)：素材和 Token 摘要
- [image](https://github.com/image-rs/image) 用于校验 PNG、JPEG、GIF 和 WebP 图片。
- [Heifer](https://github.com/HarpeLm/Heifer) 用于校验 AVIF 图片。

完整依赖版本由 `package-lock.json`、根目录 `Cargo.lock` 和 `src-tauri/Cargo.lock` 锁定。发布二进制版本前，应在相应依赖的许可证变更时更新本说明。
