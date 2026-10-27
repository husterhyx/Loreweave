#!/usr/bin/env python3
"""Standard-library deployment helpers; never sources user configuration as code."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tarfile


def extract(archive, destination, backup=False):
    dest = Path(destination)
    if dest.exists():
        raise ValueError("解压目标已存在")
    dest.mkdir(parents=True, mode=0o700)
    try:
        with tarfile.open(archive, "r:gz") as source:
            members = source.getmembers()
            total = 0
            names = set()
            for m in members:
                name = m.name.removeprefix("./") if hasattr(m.name, "removeprefix") else m.name[2:] if m.name.startswith("./") else m.name
                p = Path(name)
                if p.is_absolute() or ".." in p.parts or m.issym() or m.islnk() or not (m.isfile() or m.isdir()):
                    raise ValueError("归档包含不安全路径或文件类型")
                if name in names:
                    raise ValueError("归档存在重复路径")
                names.add(name)
                if not backup and name not in (".", "loreweave-sync", "manage.sh", "support.py", "release.json"):
                    raise ValueError("发布包包含未知文件")
                if backup and name not in (".", "assets", "sync.sqlite", "manifest.json") and not re.fullmatch(r"assets/[0-9a-f]{64}", name):
                    raise ValueError("备份包含未知文件")
                total += m.size
                if total > 20 * 1024**3:
                    raise ValueError("解压总大小超过 20 GB")
            if shutil.disk_usage(dest).free < total + 64 * 1024**2:
                raise ValueError("磁盘空间不足")
            for m in members:
                # Validated paths, no links or device nodes. Do not preserve archive ownership.
                p = dest / m.name
                if m.isdir():
                    p.mkdir(parents=True, exist_ok=True, mode=0o700)
                else:
                    p.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
                    with source.extractfile(m) as inp, open(p, "xb") as out:
                        shutil.copyfileobj(inp, out)
                    p.chmod(0o600)
        if backup:
            manifest = json.loads((dest / "manifest.json").read_text())
            if manifest.get("format") != "loreweave-sync-backup":
                raise ValueError("备份格式不受支持")
            listed = manifest["checksums"]
            actual = {str(p.relative_to(dest)) for p in dest.rglob("*") if p.is_file() and p.name != "manifest.json"}
            if actual != set(listed) or "sync.sqlite" not in listed:
                raise ValueError("备份文件清单不匹配")
            for name, digest in listed.items():
                if file_hash(dest / name) != digest:
                    raise ValueError("备份校验失败")
        else:
            for name in ("loreweave-sync", "manage.sh", "support.py", "release.json"):
                if not (dest / name).is_file():
                    raise ValueError("发布包不完整")
    except Exception:
        shutil.rmtree(dest)
        raise


def file_hash(path):
    h = hashlib.sha256()
    with open(path, "rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def config(path):
    result = json.loads(Path(path).read_text())
    domain = result.get("domain", "")
    if not re.fullmatch(r"(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?", domain) or "." not in domain or ".." in domain:
        raise ValueError("域名无效")
    if not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", result.get("email", "")):
        raise ValueError("证书邮箱无效")
    port = int(result.get("port", 32110))
    if not 1024 <= port <= 65535:
        raise ValueError("端口须介于 1024 和 65535")
    result["port"] = port
    for key in ("nginx_bin", "nginx_conf", "nginx_include"):
        if key in result and not re.fullmatch(r"/[A-Za-z0-9_./-]+", result[key]):
            raise ValueError("Nginx 路径无效")
    return result


def main():
    command, *args = sys.argv[1:]
    if command == "extract":
        extract(*args)
    elif command == "extract-backup":
        extract(*args, backup=True)
    elif command == "config":
        print(json.dumps(config(args[0]), ensure_ascii=False))
    elif command == "get":
        print(json.loads(Path(args[0]).read_text())[args[1]])
    elif command == "write-config":
        path, domain, email, port, binary, conf, include = args
        data = dict(domain=domain, email=email, port=int(port), nginx_bin=binary, nginx_conf=conf, nginx_include=include)
        Path(path).write_text(json.dumps(data, indent=2))
        config(path)
        os.chmod(path, 0o600)
    elif command == "prune":
        root, keep = args
        files = sorted(Path(root).glob("daily-*.tar.gz"), reverse=True)
        for p in files[int(keep):]:
            if p.is_file() and not p.is_symlink():
                p.unlink()
    elif command == "metadata":
        data = json.loads(Path(args[0]).read_text())
        if data.get("protocolVersion") != 1 or data.get("minimumClientVersion") != "1.1.0":
            sys.exit(2)
    else:
        raise ValueError("未知维护操作")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, tarfile.TarError) as e:
        print(str(e), file=sys.stderr)
        sys.exit(1)
