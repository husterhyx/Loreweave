# Loreweave 正式发布清单

适用于每次 Windows 正式发布。

## 首次启用更新签名

1. 安装锁定的依赖后，在可信的 Windows 环境运行 `npm run tauri -- signer generate -w "$HOME/.tauri/loreweave.key"`。为私钥设置密码，分别安全备份私钥和密码。已有正式密钥时沿用原密钥。勿把私钥、密码或终端输出放入仓库或发布附件。
2. 在 GitHub 仓库的 Settings → Secrets and variables → Actions 中按下表配置。限制可创建正式标签和修改发布工作流的人员。

| 类型 | 名称 | 值 |
| --- | --- | --- |
| Variable | `LOREWEAVE_UPDATER_PUBLIC_KEY` | `loreweave.key.pub` 的完整内容，编译进客户端 |
| Secret | `TAURI_SIGNING_PRIVATE_KEY` | 加密的 `loreweave.key` 文件内容 |
| Secret | `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | 生成密钥时设置的密码 |

3. 从第一个正式安装版起保持公钥稳定。更换公钥或丢失私钥后，已安装的客户端无法直接验证新密钥签发的包。应用内签名和 Windows Authenticode 分开管理。参见 [Tauri 更新签名](https://v2.tauri.app/plugin/updater/#signing-updates)。

## 何时运行检查

普通分支推送和 Pull Request 不触发 Actions。

| 入口 | 执行内容 |
| --- | --- |
| 本地 `npm run test:all` | 版本检查、前端测试与构建、桌面端 Rust 测试、帮助导出回读、同步服务 Rust 测试。不会运行安装程序。 |
| Actions → Validate and package Loreweave → Run workflow | 在所选分支运行完整测试、Linux 部署脚本和 HTTP 验证、双端打包、Windows 原地升级、帮助导出回读和临时密钥验签。只上传构建产物。 |
| 推送 `v主版本.次版本.修订号` 标签 | 核对版本、发布说明和公钥，构建 Linux 服务端和 Windows 安装包，验证原地升级与帮助备份，签名并验签，生成更新清单和 Release 草稿。跳过完整回归。 |

仅标签推送的签名步骤读取正式私钥。缺少发布配置、内置公钥不匹配或验签失败都会阻止生成 Release 草稿。手动验证使用一次性密钥，临时签名及密钥用完即清理。

## 发布前

- [ ] 统一 `package.json`、`package-lock.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock` 与 `src-tauri/tauri.conf.json` 的版本号。
- [ ] 更新 README、开发路线图和本次 Release Notes。
- [ ] 检查 `git status`，确认不包含 `local-projects/`、`.env`、IDEA 本地数据源或构建产物。
- [ ] 统一版本号后运行 `node scripts/update-bundled-help.mjs`，确认帮助项目名称与当前版本一致。开发版启动时不自动导入帮助。
- [ ] 小版本按改动范围运行相关测试。需要完整回归时运行 `npm run test:all`，或在 Actions 手动运行全量验证。涉及 Linux 部署脚本和安装器时建议使用后者。
- [ ] 测试正式版首次导入、升级导入、旧帮助保留和重复启动。设置 `LOREWEAVE_HELP_OUTPUT_DIR` 为已有输出目录，再运行 `npm run test:help`，可单独导出经实际回读的帮助备份。未指定目录时只在临时目录内验证。
- [ ] 根据改动验证创建和删除项目、写入文档、自动与手动链接、Flag、图片、搜索、备份和导入导出。

## 打包与安装验证

- [ ] 更新 Tauri CLI 时，将 `src-tauri/windows/installer.nsi` 与新版上游模板对照，复核辅助宏、插件参数、资源清单和注册表读写。保持当前用户安装范围、产品名称、主程序名称与应用标识稳定。
- [ ] 确认 Windows 工作流中的 `scripts/test-windows-installer.ps1` 通过。脚本仅在空白的 GitHub 托管环境运行，校验旧版安装包的 SHA-256 后执行升级。更换测试基线时同步更新版本、下载地址与固定摘要。
- [ ] 执行 `npm run tauri build -- --bundles nsis`。
- [ ] 确认生成 `src-tauri/target/release/bundle/nsis/Loreweave_<版本>_x64-setup.exe`。
- [ ] 用 PowerShell 7 运行 `pwsh -File scripts/package-update.ps1`，确认真实安装包验签通过，更改版本或文件内容均被拒绝。
- [ ] 用测试账户安装上一个正式版，保留含图片的作品、修改过的帮助和自定义设置。先导出备份，退出后双击新安装包，在原目录升级。确认无需手动卸载，且没有出现删除应用数据的选项。
- [ ] 升级完成后核对版本、原有快捷方式、系统卸载项与自定义设置。回读 `%APPDATA%\Loreweave\local-projects` 下的正文和图片，验证新版帮助只导入一次。
- [ ] 分别验证首次安装、自选目录升级、升级中途取消和同版本重装。检查程序仍在运行时能否安全退出，确保未保存的草稿不会因强制关进程而丢失。
- [ ] 验证应用图标、窗口启动无命令行窗口、日间/夜间主题和设置窗口。

## GitHub Release

- [ ] 提交并推送版本变更。
- [ ] 创建正式标签，例如 `v1.1.0`，目标为已验证的 `main` 提交。
- [ ] 等待标签工作流生成 GitHub Release 草稿。
- [ ] 核对草稿中的 NSIS 安装程序、同名 `.exe.sig`、`latest.json`、Linux 服务端、帮助备份和 `SHA256SUMS`。校验文件须覆盖前五项。核对清单中 `windows-x86_64` 的固定版本下载地址和签名，避免单独替换安装包。
- [ ] 确认发布说明包含新功能、已知限制、升级注意事项和当前版本的下载链接。
- [ ] 发布为正式版，确认 GitHub 最新正式版接口指向本次标签。
- [ ] 在旧版本中手动执行“检查更新”，确认版本、更新说明和下载页正常。
- [ ] 确认 [稳定版更新清单](https://github.com/husterhyx/Loreweave/releases/latest/download/latest.json) 指向正式标签。2.0.0 到 2.0.1 需手动安装。后续在隔离的 Windows x64 账户中，从已嵌入公钥的上一正式版演练后台下载、继续写作、取消、重试、冲突拦截和「退出并升级」，确认程序重启、作品保留且版本正确。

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
