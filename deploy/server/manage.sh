#!/usr/bin/env bash
# Loreweave personal sync manager. No deployment addresses or credentials belong here.
set -Eeuo pipefail
umask 077
REPOSITORY=${REPOSITORY:-husterhyx/Loreweave}
VERSION=${VERSION:-latest}
NON_INTERACTIVE=${NON_INTERACTIVE:-0}
ALLOW_INCOMPATIBLE=${ALLOW_INCOMPATIBLE:-0}
PREFIX=""
if [[ ${LOREWEAVE_TEST_MODE:-0} == 1 ]]; then
  [[ ${LOREWEAVE_TEST_ROOT:-} == /tmp/loreweave-test-* ]] || { echo 'Invalid test root' >&2; exit 1; }
  PREFIX=$LOREWEAVE_TEST_ROOT
fi
APP="$PREFIX/opt/loreweave-sync"
CONF="$PREFIX/etc/loreweave-sync"
DATA="$PREFIX/var/lib/loreweave-sync"
BACKUPS="$PREFIX/var/backups/loreweave-sync"
UNITS="$PREFIX/etc/systemd/system"
BIN="$PREFIX/usr/local/bin/loreweave-manage"
SERVICE=loreweave-sync.service
STAGE=""
ROLLBACK_PROGRAM=""
ROLLBACK_ARCHIVE=""
RESUME=0
SITE_BACKUP=""
SITE=""
NEW_INSTALL=0
CONFIG_BACKUP=""
HELPER="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/support.py"
[[ -f "$HELPER" ]] || HELPER="$APP/current/support.py"
log() { printf '%s\n' "$*"; }
fail() { log "错误：$*" >&2; exit 1; }
need() { command -v "$1" >/dev/null || fail "缺少 $1，请先安装后重试（不会修改系统软件源）"; }
confirm() {
  if [[ $NON_INTERACTIVE == 1 ]]; then [[ ${YES:-0} == 1 ]] || fail '非交互操作需显式设置 YES=1'; return; fi
  local answer
  read -r -p "$1 [输入 yes 确认]：" answer
  [[ $answer == yes ]] || fail '已取消'
}
root_check() { [[ $EUID == 0 || ${LOREWEAVE_TEST_MODE:-0} == 1 ]] || fail '请在 root 终端运行，或使用 sudo bash manage.sh'; }
require_installed() { [[ -x "$APP/current/loreweave-sync" && -f "$CONF/config.json" ]] || fail '尚未安装'; }
get() { python3 "$HELPER" get "$CONF/config.json" "$1"; }
nginx_test() { "$(get nginx_bin)" -t -c "$(get nginx_conf)"; }
nginx_reload() { systemctl reload nginx; }
switch_program() {
  local target=$1
  [[ $target == "$APP/releases/"* && -x "$target/loreweave-sync" ]] || fail '无效的程序版本目录'
  ln -sfn "$target" "$APP/current.next"
  mv -Tf "$APP/current.next" "$APP/current"
}
health() {
  local port
  port=$(get port)
  for _ in {1..20}; do
    if curl -fsS --max-time 2 "http://127.0.0.1:$port/health" >/dev/null; then return 0; fi
    sleep 1
  done
  return 1
}
cleanup() {
  local rc=$?
  trap - EXIT
  if (( rc != 0 )); then
    log '操作未完成，正在恢复服务状态。' >&2
    if [[ -n $ROLLBACK_PROGRAM ]]; then
      systemctl stop "$SERVICE" || true
      if [[ -n $ROLLBACK_ARCHIVE && -f $ROLLBACK_ARCHIVE ]]; then
        local recovery
        recovery="$DATA.rollback-$(date +%s)"
        if python3 "$HELPER" extract-backup "$ROLLBACK_ARCHIVE" "$recovery"; then
          if mv "$DATA" "$DATA.failed-$(date +%s)"; then
            mv "$recovery" "$DATA" || true
          fi
          chown -R loreweave-sync:loreweave-sync "$DATA" || true
        fi
      fi
      switch_program "$ROLLBACK_PROGRAM" || true
      systemctl start "$SERVICE" || true
    elif [[ $NEW_INSTALL == 1 ]]; then
      systemctl disable --now "$SERVICE" loreweave-sync-backup.timer || true
    elif [[ $RESUME == 1 ]]; then
      systemctl start "$SERVICE" || true
    fi
    if [[ -n $SITE_BACKUP && -n $SITE ]]; then
      if [[ $SITE_BACKUP == absent ]]; then rm -f -- "$SITE"; else cp -- "$SITE_BACKUP" "$SITE"; fi
      if nginx_test; then nginx_reload || true; fi
    fi
    if [[ -n $CONFIG_BACKUP && -f $CONFIG_BACKUP ]]; then
      cp "$CONFIG_BACKUP" "$CONF/config.json"
      write_units || true
      systemctl restart "$SERVICE" || true
    fi
  fi
  [[ -z $STAGE ]] || rm -rf -- "$STAGE"
  exit "$rc"
}
trap cleanup EXIT

download_release() {
  local tag asset expected
  [[ $REPOSITORY =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || fail '无效 GitHub 仓库'
  [[ $(uname -m) == x86_64 ]] || fail '当前发布包仅支持 Linux x86_64'
  STAGE=$(mktemp -d "${TMPDIR:-/tmp}/loreweave-release.XXXXXXXX")
  if [[ $VERSION == latest ]]; then
    curl --proto '=https' -fsSL --retry 3 "https://api.github.com/repos/$REPOSITORY/releases/latest" -o "$STAGE/release-api.json"
    tag=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["tag_name"])' "$STAGE/release-api.json")
  else tag=$VERSION; fi
  [[ $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail '版本格式必须为 v1.1.0（稳定版）'
  asset=loreweave-sync-linux-x86_64.tar.gz
  curl --proto '=https' -fsSL --retry 3 "https://github.com/$REPOSITORY/releases/download/$tag/$asset" -o "$STAGE/$asset"
  curl --proto '=https' -fsSL --retry 3 "https://github.com/$REPOSITORY/releases/download/$tag/SHA256SUMS" -o "$STAGE/SHA256SUMS"
  expected=$(awk -v name="$asset" '$2==name || $2=="*"name {print $1}' "$STAGE/SHA256SUMS")
  [[ $expected =~ ^[0-9a-f]{64}$ ]] || fail '发布校验清单无效'
  [[ $(sha256sum "$STAGE/$asset" | cut -d ' ' -f1) == "$expected" ]] || fail '发布包校验失败'
  # Bootstrap extraction is independent of repository checkout and validates the archive before executing helpers.
  python3 - "$STAGE/$asset" "$STAGE/package" <<'PY'
import os,sys,tarfile
os.mkdir(sys.argv[2],0o700)
allowed={'loreweave-sync','manage.sh','support.py','release.json'}
with tarfile.open(sys.argv[1],'r:gz') as t:
    entries=t.getmembers()
    if {m.name for m in entries} != allowed or len(entries)!=4 or any(not m.isfile() for m in entries) or sum(m.size for m in entries)>256*1024*1024:
        raise SystemExit('发布包文件列表或大小无效')
    for m in entries:
        with t.extractfile(m) as src, open(os.path.join(sys.argv[2],m.name),'xb') as dst:
            import shutil
            shutil.copyfileobj(src,dst)
PY
  HELPER="$STAGE/package/support.py"
  chmod 755 "$STAGE/package/loreweave-sync" "$STAGE/package/manage.sh"
  "$STAGE/package/loreweave-sync" metadata > "$STAGE/binary-metadata.json"
  [[ $(python3 "$HELPER" get "$STAGE/binary-metadata.json" version) == "${tag#v}" ]] || fail '二进制版本不匹配'
  log "目标服务端：$tag；最低客户端：$(python3 "$HELPER" get "$STAGE/binary-metadata.json" minimumClientVersion)"
  if ! python3 "$HELPER" metadata "$STAGE/binary-metadata.json"; then
    [[ $ALLOW_INCOMPATIBLE == 1 ]] || fail '目标版本需要更新客户端；确认后设置 ALLOW_INCOMPATIBLE=1 重试'
    confirm '目标版本可能中断旧客户端同步，仍然继续？'
  fi
  RELEASE_TAG=$tag
}
install_program() {
  local target="$APP/releases/$RELEASE_TAG"
  mkdir -p "$APP/releases"
  if [[ -e $target ]]; then
    cmp "$STAGE/package/loreweave-sync" "$target/loreweave-sync" >/dev/null || fail '同版本已有不同二进制，拒绝覆盖'
  else
    mkdir -p "$target"
    cp "$STAGE/package/"* "$target/"
    chmod 755 "$APP" "$APP/releases" "$target" "$target/loreweave-sync" "$target/manage.sh"
  fi
  switch_program "$target"
  mkdir -p "$(dirname "$BIN")"
  ln -sfn "$APP/current/manage.sh" "$BIN"
  HELPER="$APP/current/support.py"
}
setup_config() {
  local domain email port nginx_bin nginx_conf nginx_include input=${CONFIG_FILE:-}
  if [[ -n $input ]]; then
    python3 "$HELPER" config "$input" >/dev/null
    domain=$(python3 "$HELPER" get "$input" domain)
    email=$(python3 "$HELPER" get "$input" email)
    port=$(python3 "$HELPER" get "$input" port)
  else
    [[ $NON_INTERACTIVE != 1 ]] || fail '非交互安装需要 CONFIG_FILE'
    read -r -p '已解析至本机的同步域名：' domain
    read -r -p '证书通知邮箱：' email
    read -r -p '本机监听端口 [32110]：' port
    port=${port:-32110}
  fi
  nginx_bin=${NGINX_BIN:-$(command -v nginx || true)}
  [[ -n $nginx_bin ]] || { [[ ! -x /etc/nginx/sbin/nginx ]] || nginx_bin=/etc/nginx/sbin/nginx; }
  [[ -x $nginx_bin ]] || fail '未找到现有 Nginx，请用 NGINX_BIN 指定'
  nginx_conf=${NGINX_CONF:-}
  if [[ -z $nginx_conf ]]; then
    nginx_conf=$("$nginx_bin" -V 2>&1 | sed -n 's/.*--conf-path=\([^ ]*\).*/\1/p')
    [[ -n $nginx_conf ]] || nginx_conf=/etc/nginx/conf/nginx.conf
  fi
  nginx_include=${NGINX_INCLUDE_DIR:-}
  if [[ -z $nginx_include ]]; then
    nginx_include=$(python3 - "$nginx_conf" <<'PY'
from pathlib import Path
import re,sys
p=Path(sys.argv[1]); text=p.read_text()
paths=re.findall(r'^\s*include\s+([^;]*conf\.d/\*\.conf)\s*;',text,re.M)
if len(paths)!=1: raise SystemExit('请用 NGINX_INCLUDE_DIR 指定 http 块内的 conf.d 目录')
v=Path(paths[0]).parent
print(v if v.is_absolute() else p.parent/v)
PY
)
  fi
  mkdir -p "$CONF"
  python3 "$HELPER" write-config "$CONF/config.next.json" "$domain" "$email" "$port" "$nginx_bin" "$nginx_conf" "$nginx_include"
  if ss -lntH | awk '{print $4}' | grep -Eq ":${port}$"; then
    [[ ${RECONFIGURING:-0} == 1 && $port == "$(get port)" ]] || fail '本机监听端口已被占用'
  fi
  # Reject duplicate server_name across the complete effective config, not just the chosen include.
  "$nginx_bin" -T -c "$nginx_conf" > "$STAGE/nginx-existing.txt" 2>&1
  if grep -E '^[[:space:]]*server_name[[:space:]]' "$STAGE/nginx-existing.txt" | tr ';' ' ' | grep -Fqw -- "$domain"; then fail '该域名已有 Nginx 配置，请使用独立子域名'; fi
  mv "$CONF/config.next.json" "$CONF/config.json"
}
rotate_token() {
  local token
  if [[ -z ${TOKEN_FILE:-} && $NON_INTERACTIVE == 1 && -z ${TOKEN_OUTPUT_FILE:-} ]]; then fail '非交互生成 Token 需要 TOKEN_OUTPUT_FILE'; fi
  if [[ -n ${TOKEN_OUTPUT_FILE:-} && -e $TOKEN_OUTPUT_FILE ]]; then fail 'Token 输出文件已存在'; fi
  if [[ -n ${TOKEN_FILE:-} ]]; then token=$(cat -- "$TOKEN_FILE"); else token=$(openssl rand -hex 32); fi
  [[ $token =~ ^[A-Za-z0-9_-]{32,256}$ ]] || fail 'Token 必须为 32–256 个字母、数字、下划线或连字符'
  if [[ -z ${TOKEN_FILE:-} ]]; then
    if [[ -n ${TOKEN_OUTPUT_FILE:-} ]]; then
      [[ ! -e $TOKEN_OUTPUT_FILE ]] || fail 'Token 输出文件已存在'
      printf '%s\n' "$token" > "$TOKEN_OUTPUT_FILE"
      chmod 600 "$TOKEN_OUTPUT_FILE"
      log '新 Token 已写入指定受限文件。'
    elif [[ $NON_INTERACTIVE == 1 ]]; then fail '非交互生成 Token 需要 TOKEN_OUTPUT_FILE';
    else printf '请保存此 Token（服务器仅保存摘要）：\n%s\n' "$token"; fi
  fi
  printf '%s' "$token" | sha256sum | cut -d ' ' -f1 > "$CONF/token.sha256.new"
  chown root:loreweave-sync "$CONF/token.sha256.new"
  chmod 640 "$CONF/token.sha256.new"
  mv "$CONF/token.sha256.new" "$CONF/token.sha256"
  unset token
}
write_units() {
  mkdir -p "$UNITS"
  cat > "$UNITS/$SERVICE" <<EOF
[Unit]
Description=Loreweave personal sync
After=network.target
[Service]
User=loreweave-sync
Group=loreweave-sync
ExecStart=$APP/current/loreweave-sync --data-dir $DATA serve --listen 127.0.0.1:$(get port) --token-hash-file $CONF/token.sha256
Restart=on-failure
RestartSec=5
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$DATA
[Install]
WantedBy=multi-user.target
EOF
  cat > "$UNITS/loreweave-sync-backup.service" <<EOF
[Unit]
Description=Loreweave daily backup
[Service]
Type=oneshot
ExecStart=$BIN backup daily
EOF
  cat > "$UNITS/loreweave-sync-backup.timer" <<'EOF'
[Unit]
Description=Loreweave daily backup timer
[Timer]
OnCalendar=*-*-* 03:00:00
Persistent=true
[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload
}
setup_https() {
  local domain include webroot
  domain=$(get domain); include=$(get nginx_include); webroot="$APP/acme"
  mkdir -p "$include" "$webroot/.well-known/acme-challenge"
  chmod 755 "$webroot" "$webroot/.well-known" "$webroot/.well-known/acme-challenge"
  SITE="$include/loreweave-sync.conf"
  if [[ -e $SITE ]]; then fail '专属 Nginx 配置已存在，拒绝覆盖'; fi
  [[ -n $SITE_BACKUP ]] || SITE_BACKUP=absent
  cat > "$SITE" <<EOF
# Managed by Loreweave sync. Do not store credentials here.
server {
    listen 80;
    server_name $domain;
    location /.well-known/acme-challenge/ { root $webroot; }
    location / { return 404; }
}
EOF
  nginx_test
  nginx_reload
  certbot certonly --webroot -w "$webroot" -d "$domain" --cert-name "loreweave-$domain" --email "$(get email)" --agree-tos --non-interactive
  cat > "$SITE" <<EOF
# Managed by Loreweave sync. Do not store credentials here.
server {
    listen 80;
    server_name $domain;
    location /.well-known/acme-challenge/ { root $webroot; }
    location / { return 301 https://\$host\$request_uri; }
}
server {
    listen 443 ssl;
    server_name $domain;
    ssl_certificate /etc/letsencrypt/live/loreweave-$domain/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/loreweave-$domain/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    client_max_body_size 24m;
    access_log off;
    location / {
        proxy_pass http://127.0.0.1:$(get port);
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_read_timeout 60s;
    }
}
EOF
  nginx_test
  nginx_reload
  # Dedicated renewal timer: never rewrites other certificate renewal jobs.
  cat > "$UNITS/loreweave-sync-cert.service" <<EOF
[Service]
Type=oneshot
ExecStart=$(command -v certbot) renew --cert-name loreweave-$domain --quiet --deploy-hook "$(get nginx_bin) -t -c $(get nginx_conf) && systemctl reload nginx"
EOF
  cat > "$UNITS/loreweave-sync-cert.timer" <<'EOF'
[Timer]
OnCalendar=*-*-* 05,17:00:00
RandomizedDelaySec=3600
Persistent=true
[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload
  systemctl enable --now loreweave-sync-cert.timer
}
install_server() {
  if [[ -f "$CONF/config.json" && -x "$APP/current/loreweave-sync" ]]; then
    log '发现已有安装和保留的数据；复用配置与 Token。'
    # Reinstall can also upgrade a previously uninstalled service.
    [[ -f "$UNITS/$SERVICE" ]] || write_units
    upgrade_server
    write_units
    if [[ ! -f "$(get nginx_include)/loreweave-sync.conf" ]]; then setup_https; fi
    systemctl enable --now "$SERVICE" loreweave-sync-backup.timer
    SITE_BACKUP=""
    return
  fi
  for c in ss openssl certbot useradd getent; do need "$c"; done
  download_release
  setup_config
  confirm '安装 Loreweave 服务、独立 HTTPS 站点及每日备份任务？'
  getent passwd loreweave-sync >/dev/null || useradd --system --home-dir "$DATA" --shell /sbin/nologin loreweave-sync
  mkdir -p "$DATA" "$BACKUPS"
  chmod 750 "$CONF"
  chown root:loreweave-sync "$CONF"
  chown -R loreweave-sync:loreweave-sync "$DATA"
  install_program
  rotate_token
  NEW_INSTALL=1
  write_units
  systemctl enable --now "$SERVICE"
  health || fail '服务启动检查失败'
  setup_https
  systemctl enable --now loreweave-sync-backup.timer
  NEW_INSTALL=0; SITE_BACKUP=""
  log '安装完成。运行 sudo loreweave-manage 打开维护菜单。'
}
backup_server() {
  require_installed
  local kind=${1:-manual} stage stamp
  [[ $kind == daily || $kind == manual || $kind == upgrade || $kind == restore ]] || fail '备份类型无效'
  mkdir -p "$BACKUPS"
  stamp=$(date +%Y%m%d-%H%M%S)-$RANDOM
  stage="$BACKUPS/.snapshot-$stamp"
  RESUME=0
  if systemctl is-active --quiet "$SERVICE"; then RESUME=1; systemctl stop "$SERVICE"; fi
  "$APP/current/loreweave-sync" --data-dir "$DATA" backup "$stage"
  if [[ $RESUME == 1 ]]; then systemctl start "$SERVICE"; health || fail '备份后服务未正常恢复'; fi
  RESUME=0
  LAST_BACKUP="$BACKUPS/$kind-$stamp.tar.gz"
  tar -czf "$LAST_BACKUP.tmp" -C "$stage" sync.sqlite assets manifest.json
  mv "$LAST_BACKUP.tmp" "$LAST_BACKUP"
  rm -rf -- "$stage"
  python3 "$HELPER" prune "$BACKUPS" 14
  log "备份完成：$LAST_BACKUP"
}
upgrade_server() {
  require_installed
  download_release
  local previous
  previous=$(readlink -f "$APP/current")
  if [[ $previous == "$APP/releases/$RELEASE_TAG" ]]; then log '已是目标版本。'; return; fi
  confirm '备份数据并更新服务端？'
  backup_server upgrade
  ROLLBACK_PROGRAM=$previous; ROLLBACK_ARCHIVE=$LAST_BACKUP
  systemctl stop "$SERVICE"
  install_program
  "$APP/current/loreweave-sync" --data-dir "$DATA" verify
  chown -R loreweave-sync:loreweave-sync "$DATA"
  systemctl start "$SERVICE"
  health || fail '更新后健康检查失败'
  printf '%s\n' "$previous" > "$CONF/previous-program"
  printf '%s\n' "$LAST_BACKUP" > "$CONF/previous-backup"
  ROLLBACK_PROGRAM=""; ROLLBACK_ARCHIVE=""
  log '更新完成。'
}
restore_archive() {
  local archive=$1 replacement="$DATA.restore-$RANDOM" old
  [[ -f $archive ]] || fail '备份文件不存在'
  python3 "$HELPER" extract-backup "$archive" "$replacement"
  "$APP/current/loreweave-sync" --data-dir "$replacement" verify
  "$APP/current/loreweave-sync" --data-dir "$replacement" new-epoch
  old="$DATA.before-restore-$(date +%s)-$RANDOM"
  mv "$DATA" "$old"
  mv "$replacement" "$DATA"
  chown -R loreweave-sync:loreweave-sync "$DATA"
}
restore_server() {
  require_installed
  local archive=${1:-}
  if [[ -z $archive ]]; then [[ $NON_INTERACTIVE != 1 ]] || fail '需要备份路径'; read -r -p '要恢复的备份绝对路径：' archive; fi
  confirm '备份当前状态后，以指定备份替换服务器数据？客户端将需要重新对账。'
  backup_server restore
  ROLLBACK_PROGRAM=$(readlink -f "$APP/current"); ROLLBACK_ARCHIVE=$LAST_BACKUP
  systemctl stop "$SERVICE"
  restore_archive "$archive"
  systemctl start "$SERVICE"
  health || fail '恢复后健康检查失败'
  ROLLBACK_PROGRAM=""; ROLLBACK_ARCHIVE=""
  log '恢复完成；客户端下次连接时将要求重新对账。'
}
rollback_server() {
  require_installed
  [[ -f "$CONF/previous-program" && -f "$CONF/previous-backup" ]] || fail '没有可回滚版本'
  confirm '回滚到上次程序及其升级前数据？当前状态会先备份。'
  local previous archive
  previous=$(cat "$CONF/previous-program"); archive=$(cat "$CONF/previous-backup")
  backup_server restore
  ROLLBACK_PROGRAM=$(readlink -f "$APP/current"); ROLLBACK_ARCHIVE=$LAST_BACKUP
  systemctl stop "$SERVICE"
  switch_program "$previous"
  restore_archive "$archive"
  systemctl start "$SERVICE"
  health || fail '回滚后健康检查失败'
  ROLLBACK_PROGRAM=""; ROLLBACK_ARCHIVE=""
}
configure_server() {
  require_installed
  confirm '更新同步域名、邮箱或端口？客户端需要同步修改地址。'
  STAGE=$(mktemp -d "${TMPDIR:-/tmp}/loreweave-config.XXXXXXXX")
  CONFIG_BACKUP="$STAGE/config.json"
  cp "$CONF/config.json" "$CONFIG_BACKUP"
  SITE="$(get nginx_include)/loreweave-sync.conf"
  if [[ -f $SITE ]]; then
    grep -q '^# Managed by Loreweave sync' "$SITE" || fail '站点文件不属于 Loreweave'
    SITE_BACKUP="$STAGE/site.conf"
    cp "$SITE" "$SITE_BACKUP"
    rm "$SITE"
  fi
  RECONFIGURING=1
  setup_config
  [[ $(get nginx_include) == "$(python3 "$HELPER" get "$CONFIG_BACKUP" nginx_include)" ]] || fail '重新配置不支持迁移 Nginx include 目录'
  write_units
  systemctl restart "$SERVICE"
  health || fail '新配置未通过健康检查'
  setup_https
  SITE_BACKUP=""; CONFIG_BACKUP=""
  log '配置已更新。'
}
uninstall_server() {
  require_installed
  confirm '移除 Loreweave 服务和专属站点配置，保留程序版本、配置、数据和备份？'
  SITE="$(get nginx_include)/loreweave-sync.conf"
  if [[ -e $SITE ]]; then
    grep -q '^# Managed by Loreweave sync' "$SITE" || fail '站点文件不属于 Loreweave，拒绝删除'
    SITE_BACKUP="$CONF/nginx-before-uninstall.conf"
    cp "$SITE" "$SITE_BACKUP"
    rm -- "$SITE"
    nginx_test
    nginx_reload
  fi
  systemctl disable --now "$SERVICE" loreweave-sync-backup.timer loreweave-sync-cert.timer || true
  rm -f -- "$UNITS/$SERVICE" "$UNITS/loreweave-sync-backup.service" "$UNITS/loreweave-sync-backup.timer" "$UNITS/loreweave-sync-cert.service" "$UNITS/loreweave-sync-cert.timer"
  systemctl daemon-reload
  SITE_BACKUP=""
  log '卸载完成，数据与备份保留；管理命令仍可用于重新安装或彻底清除。'
}
purge_server() {
  log "将永久清除：$APP、$CONF、$DATA、$BACKUPS 及 Loreweave 的恢复暂存目录。"
  confirm '永久清除上述数据？请先把备份下载到其他机器。'
  if [[ $NON_INTERACTIVE != 1 ]]; then read -r -p '再次输入 DELETE LOREWEAVE：' answer; [[ $answer == 'DELETE LOREWEAVE' ]] || fail '已取消';
  else [[ ${PURGE_DATA:-0} == 1 ]] || fail '需要 PURGE_DATA=1'; fi
  uninstall_server
  rm -f -- "$BIN"
  # Fixed roots only, never derive removal targets from a supplied domain/config value.
  rm -rf -- "$APP" "$CONF" "$DATA" "$BACKUPS" "$DATA".before-restore-* "$DATA".failed-* "$DATA".restore-* "$DATA".rollback-*
  log '已清除 Loreweave 数据。专属系统账户和证书保留，避免影响系统中其他引用。'
}
diagnose() {
  require_installed
  "$APP/current/loreweave-sync" metadata
  systemctl status "$SERVICE" --no-pager || true
  systemctl list-timers loreweave-sync-backup.timer loreweave-sync-cert.timer --no-pager
  nginx_test
  df -h "$DATA" "$BACKUPS"
  health && log '本机健康检查通过'
}
menu() {
  log 'Loreweave 云同步管理'
  log '1 安装/重新安装  2 更新  3 回滚  4 状态  5 日志'
  log '6 启动  7 停止  8 重启  9 备份  10 备份列表'
  log '11 恢复  12 轮换 Token  13 诊断  14 修改配置  15 卸载  16 彻底清除  0 退出'
  read -r -p '请选择：' choice
  case $choice in
    1) dispatch install;; 2) dispatch update;; 3) dispatch rollback;; 4) dispatch status;; 5) dispatch logs;;
    6) dispatch start;; 7) dispatch stop;; 8) dispatch restart;; 9) dispatch backup;; 10) dispatch backups;;
    11) dispatch restore;; 12) dispatch rotate-token;; 13) dispatch diagnose;; 14) dispatch configure;; 15) dispatch uninstall;; 16) dispatch purge;; 0) return;; *) fail '无效选项';;
  esac
}
dispatch() {
  local command=${1:-menu}; shift || true
  case $command in
    install) install_server;; update) upgrade_server;; rollback) rollback_server;;
    start|stop|restart) require_installed; systemctl "$command" "$SERVICE";;
    status) require_installed; systemctl status "$SERVICE" --no-pager;;
    logs) require_installed; journalctl -u "$SERVICE" -n 100 --no-pager;;
    backup) backup_server "${1:-manual}";; backups) find "$BACKUPS" -maxdepth 1 -name '*.tar.gz' -type f -printf '%f\n' | sort;;
    restore) restore_server "${1:-}";; rotate-token) require_installed; confirm '轮换 Token 后，所有客户端需要更新 Token，继续？'; rotate_token; systemctl restart "$SERVICE";;
    config) require_installed; python3 "$HELPER" config "$CONF/config.json";; configure) configure_server;;
    diagnose) diagnose;; uninstall) uninstall_server;; purge) purge_server;; menu) menu;;
    *) fail '未知命令';;
  esac
}
main() {
  if [[ ${1:-} == --help ]]; then log '用法：manage.sh [install|update|rollback|start|stop|restart|status|logs|diagnose|config|configure|rotate-token|backup|backups|restore|uninstall|purge]'; return; fi
  root_check
  for c in python3 curl tar sha256sum systemctl flock; do need "$c"; done
  mkdir -p "$PREFIX/run/lock"
  exec 9> "$PREFIX/run/lock/loreweave-manage.lock"
  flock -n 9 || fail '已有维护任务正在运行'
  dispatch "$@"
}
if [[ ${BASH_SOURCE[0]} == "$0" ]]; then main "$@"; fi
