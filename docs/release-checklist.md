# Loreweave 正式发布清单

适用于每次 Windows 正式发布。

## 发布前

- [ ] 统一 `package.json`、`package-lock.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock` 与 `src-tauri/tauri.conf.json` 的版本号。
- [ ] 更新 README、开发路线图和本次 Release Notes。
- [ ] 检查 `git status`，确认不包含 `local-projects/`、`.env`、IDEA 本地数据源或构建产物。
- [ ] 执行 `npm run build`。
- [ ] 执行 `npm test` 和 `cd src-tauri && cargo test`。
- [ ] 在 `src-tauri/` 执行 `cargo check`。
- [ ] 完成核心回归：创建/删除项目，写入文档，自动与手动链接，Flag，图片，搜索，备份和导入导出。

## 打包与安装验证

- [ ] 执行 `npm run tauri build -- --bundles nsis`。
- [ ] 确认生成 `src-tauri/target/release/bundle/nsis/Loreweave_<版本>_x64-setup.exe`。
- [ ] 在已安装旧版本的环境中覆盖安装，确认不会丢失 `%APPDATA%\Loreweave\local-projects` 数据。
- [ ] 验证应用图标、窗口启动无命令行窗口、日间/夜间主题和设置窗口。

## GitHub Release

- [ ] 提交并推送版本变更。
- [ ] 创建正式标签，例如 `v1.1.0`，目标为已验证的 `main` 提交。
- [ ] 创建非草稿、非预发布的 GitHub Release。
- [ ] 上传对应的 NSIS 安装程序，写明变更、已知限制与升级注意事项。
- [ ] 在旧版本中手动执行“检查更新”，确认版本、更新说明和下载页正常。

## 发布后

- [ ] 记录发布标签、安装包 SHA-256 与发布时间。
- [ ] 备份本地测试项目并确认导入恢复成功。
- [ ] 观察用户反馈与崩溃/错误日志，必要时发布修复版本。

## 1.1.0 云同步发布

- [ ] `cargo test --workspace --locked` 和桌面 Rust/前端测试通过。
- [ ] 部署脚本通过 Bash、ShellCheck、Python 3.6 和隔离生命周期测试。
- [ ] Linux musl 二进制在目标系统验证，Windows 安装包构建通过。
- [ ] 发布内容不含私人地址、Token、SSH 配置、数据库和日志。
- [ ] Release 同时包含 Windows 安装包、Linux 服务端包、SHA256SUMS。
- [ ] 双设备编辑、图片、删除恢复、版本不兼容和备份恢复重新对账已检查。
- [ ] 正式发布后再验证一行安装入口和实际域名证书。
