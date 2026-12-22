# VPS 一键部署与维护

## 前提

Linux x86_64、systemd、已有可用 Nginx、Certbot、Python 3.6+、curl、tar、openssl、sha256sum、flock。域名 A/AAAA 记录应正确解析，外部应能访问 HTTP 80 和 HTTPS 443。脚本使用 HTTP-01 webroot 签发证书，错误的 AAAA 记录也可能造成失败。

以 root 或有效 sudo 运行。CentOS Linux 8 已停止维护；预编译包可兼容该系统，但不代替系统安全维护。脚本不会替换系统软件源、迁移系统、改动 SSH/防火墙/代理配置，缺少依赖时明确报错。约 1 GB 内存的机器无需在服务器编译 Rust 或安装桌面依赖。

## 一行入口

下列入口在包含脚本的代码推送、服务端 Release **正式发布**之后可用。GitHub 的自动 Source code 压缩包不是服务端预编译包。

```bash
curl -fSL https://raw.githubusercontent.com/husterhyx/Loreweave/main/deploy/server/manage.sh -o /tmp/loreweave-manage.sh && sudo bash /tmp/loreweave-manage.sh
```

在 root 终端可去掉 `sudo`。菜单一次执行一个操作，执行后退出；再次运行 `sudo loreweave-manage` 即可重新打开。已有菜单命令也可直接调用：

```bash
sudo loreweave-manage status
sudo loreweave-manage update
sudo loreweave-manage backup
sudo loreweave-manage backups
sudo loreweave-manage restore /path/to/backup.tar.gz
sudo loreweave-manage rollback
sudo loreweave-manage rotate-token
sudo loreweave-manage configure
sudo loreweave-manage uninstall
```

安装输入域名、证书邮箱、监听端口（默认 32110），最后确认。Token 自动随机生成并在本次终端显示，请保存到密码管理器。服务器仅保存验证摘要，无法再次显示原 Token；遗失后轮换即可。

使用已有 Nginx，自定义安装可提供 `NGINX_BIN`、`NGINX_CONF`、`NGINX_INCLUDE_DIR`。include 目录必须位于 Nginx `http` 块中。站点名称冲突会停止；配置始终先执行 `nginx -t`，通过后再 reload。

## 非交互与固定版本

本机创建权限为 600 的配置 JSON，不加入仓库：

```json
{"domain":"sync.example.com","email":"admin@example.com","port":32110}
```

```bash
sudo env NON_INTERACTIVE=1 YES=1 CONFIG_FILE=/root/loreweave-private.json TOKEN_OUTPUT_FILE=/root/loreweave-token.txt VERSION=v1.1.0 bash /tmp/loreweave-manage.sh install
```

已有 Token 可通过 `TOKEN_FILE` 提供，禁止把 Token 放在命令参数中。生成 Token 的非交互运行必须指定尚不存在的 `TOKEN_OUTPUT_FILE`。普通非交互确认需要 `YES=1`；不兼容升级还需 `ALLOW_INCOMPATIBLE=1`，彻底清除还需 `PURGE_DATA=1`。

`VERSION` 默认 `latest`，先解析为一个明确的稳定版标签，二进制和 SHA256SUMS 从同一个 Release 获取；也可显式指定 `v1.1.0`。升级下载失败或版本不存在不会改变现有服务。

## 数据、备份与恢复

| 路径 | 内容 |
| --- | --- |
| `/opt/loreweave-sync` | 版本目录、current 软链接、ACME 验证目录 |
| `/etc/loreweave-sync` | 私有配置、Token 摘要、回滚信息 |
| `/var/lib/loreweave-sync` | SQLite、素材及服务进程锁 |
| `/var/backups/loreweave-sync` | 完整备份归档 |

每天服务器当地时间 03:00 备份，保留最近 14 份成功的定时备份。手动、升级前及恢复前备份不会自动清理。每日备份会短暂停止同步服务以固定数据库和素材集合，完成 SQLite Backup API 快照后恢复服务，再压缩归档；期间客户端离线编辑和重试不受影响。

恢复会验证路径、文件类型、全部校验和、SQLite 完整性及素材，生成当前备份后替换；失败恢复旧程序和数据。恢复时更换同步世代，所有客户端必须重新对账。用于故障恢复的旧数据目录会保留在数据目录旁，请确认恢复正确并下载备份后手动整理。

通过 SSH 下载异地副本（全部值为占位符，实际 SSH 端口在运行时填写）：

```bash
scp -P <SSH_PORT> <SSH_USER>@<SERVER>:/path/readable-by-your-user/backup.tar.gz ./
```

备份默认仅 root 可读。非 root SSH 账户应先在服务器上把选定归档复制到该账户可读的临时位置，下载完成后删除临时副本。服务器上的同盘备份无法抵御 VPS 磁盘丢失，需定期下载。

## 卸载与证书

`uninstall` 停止并移除专属服务、定时器和站点配置，保留配置、程序版本、数据、备份和管理命令，便于重新安装。`purge` 独立确认后清除上述数据及恢复暂存目录；专属账户和证书保留，避免影响其他引用。不会删除现有网站或其他应用证书。

证书使用专属 `loreweave-sync-cert.timer` 续期，健康状态通过 `diagnose` 查看。修改域名或端口使用 `configure`，失败回滚配置。TLS 私钥由 Certbot 管理，不进入 Loreweave 数据备份。

## 发布与验证

同一个 Release 提供 Windows 安装程序、`loreweave-sync-linux-x86_64.tar.gz` 及 `SHA256SUMS`。标签工作流编译 Linux 服务端、读取元数据并打包。检查草稿附件后正式发布，脚本才能通过 latest 找到它。服务端回归和部署测试可手动运行 GitHub Actions，或在 Linux 上执行以下命令。

```bash
cargo test --workspace --locked
bash -n deploy/server/manage.sh
shellcheck deploy/server/manage.sh
python3 deploy/server/test_support.py
SERVER_BINARY=/absolute/path/to/loreweave-sync python3 deploy/server/test_lifecycle.py
SERVER_BINARY=/absolute/path/to/loreweave-sync python3 deploy/server/test_http.py
```

生命周期测试只在 `/tmp/loreweave-test-*` 隔离目录使用模拟 systemd/Nginx 命令；不会改动真实系统服务。它验证管理逻辑，真实域名签发与现有服务 reload 仍需在实际安装时验证。
