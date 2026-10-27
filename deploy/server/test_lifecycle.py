"""Non-root Linux lifecycle integration: real manager, isolated filesystem, fake OS services.

The server executable can be real (SERVER_BINARY) or a tiny fixture. No host service is touched.
"""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import tarfile
import hashlib
import unittest

HERE = Path(__file__).resolve().parent

SHIM = r'''#!/usr/bin/env python3
import os,sys,json
from pathlib import Path
name=Path(sys.argv[0]).name
root=Path(os.environ['LOREWEAVE_TEST_ROOT'])
args=sys.argv[1:]
state=root/'active'
if name=='systemctl':
    if args[0]=='is-active': sys.exit(0 if state.exists() else 3)
    if args[0] in ('stop','disable'): state.unlink() if state.exists() else None
    if args[0] in ('start','restart','enable') and any('loreweave-sync.service'==a for a in args): state.touch()
elif name=='curl':
    urls=[a for a in args if a.startswith('https://')]
    if urls:
        output=Path(args[args.index('-o')+1]); url=urls[0]
        if url.endswith('/releases/latest'): output.write_text('{"tag_name":"v1.1.0"}')
        else:
            import shutil
            shutil.copyfile(str(Path(os.environ['DOWNLOAD_DIR'])/url.rsplit('/',1)[-1]),str(output))
        sys.exit(0)
    current=(root/'opt/loreweave-sync/current').resolve().name
    if os.environ.get('FAIL_VERSION')==current: sys.exit(7)
    sys.exit(0 if state.exists() else 7)
elif name=='nginx':
    if '-T' in args: print((root/'nginx/nginx.conf').read_text())
elif name=='sleep': pass
elif name in ('chown','useradd','getent','certbot','ss','journalctl'): pass
else: raise SystemExit('unexpected shim '+name)
'''

SERVER = r'''#!/usr/bin/env python3
import sys,json,hashlib,shutil
from pathlib import Path
args=sys.argv[1:]
if args==['metadata']: print(json.dumps(dict(version='1.1.0',protocolVersion=1,minimumClientVersion='1.1.0')));sys.exit(0)
root=Path(args[1]);command=args[2]
root.mkdir(parents=True,exist_ok=True)
(root/'assets').mkdir(exist_ok=True)
if not (root/'sync.sqlite').exists(): (root/'sync.sqlite').write_bytes(b'database')
if command=='backup':
    dest=Path(args[3]);dest.mkdir();shutil.copyfile(str(root/'sync.sqlite'),str(dest/'sync.sqlite'));(dest/'assets').mkdir()
    (dest/'manifest.json').write_text(json.dumps(dict(format='loreweave-sync-backup',checksums={'sync.sqlite':hashlib.sha256((dest/'sync.sqlite').read_bytes()).hexdigest()})))
elif command=='new-epoch': (root/'epoch').write_text('changed')
elif command=='verify': pass
else: raise SystemExit('bad server command')
'''


class Lifecycle(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix="loreweave-test-", dir="/tmp"))
        self.bin = self.root / "bin"
        self.bin.mkdir()
        for name in ["systemctl", "curl", "nginx", "chown", "useradd", "getent", "certbot", "ss", "journalctl", "sleep"]:
            p = self.bin / name
            p.write_text(SHIM)
            p.chmod(0o755)
        (self.root / "nginx/conf.d").mkdir(parents=True)
        (self.root / "nginx/nginx.conf").write_text("http {\ninclude conf.d/*.conf;\n}\n")
        (self.root / "nginx/conf.d/existing.conf").write_text("existing business unchanged\n")
        self.config = self.root / "input.json"
        self.config.write_text(json.dumps(dict(domain="sync.example.com", email="admin@example.com", port=32110)))
        self.token = self.root / "token.input"
        self.token.write_text("a" * 64)
        self.env = dict(os.environ, PATH=str(self.bin) + ":" + os.environ["PATH"], LOREWEAVE_TEST_MODE="1", LOREWEAVE_TEST_ROOT=str(self.root),
                        NON_INTERACTIVE="1", YES="1", CONFIG_FILE=str(self.config), TOKEN_FILE=str(self.token),
                        NGINX_BIN=str(self.bin / "nginx"), NGINX_CONF=str(self.root / "nginx/nginx.conf"))
        self.runner = self.root / "run.sh"
        self.runner.write_text('''#!/usr/bin/env bash
set -Eeuo pipefail
source "$MANAGER"
download_release() {
 STAGE=$(mktemp -d /tmp/loreweave-test-release.XXXXXXXX)
 mkdir "$STAGE/package"
 cp "$FIXTURE_SERVER" "$STAGE/package/loreweave-sync"
 cp "$MANAGER" "$STAGE/package/manage.sh"
 cp "$SUPPORT" "$STAGE/package/support.py"
 printf '{"version":"1.1.0","protocolVersion":1,"minimumClientVersion":"1.1.0"}' > "$STAGE/package/release.json"
 chmod +x "$STAGE/package/loreweave-sync"
 HELPER="$STAGE/package/support.py"
 RELEASE_TAG=${TEST_VERSION:-v1.1.0}
}
main "$@"
''')
        server = self.root / "server"
        binary = os.environ.get("SERVER_BINARY")
        if binary:
            shutil.copyfile(binary, str(server))
        else:
            server.write_text(SERVER)
        server.chmod(0o755)
        self.env.update(MANAGER=str(HERE / "manage.sh"), SUPPORT=str(HERE / "support.py"), FIXTURE_SERVER=str(server))

    def tearDown(self):
        shutil.rmtree(str(self.root))

    def run_manager(self, *args, **extra):
        env = dict(self.env, **extra)
        result = subprocess.run(["bash", str(self.runner)] + list(args), env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, universal_newlines=True)
        return result

    def success(self, *args, **extra):
        result = self.run_manager(*args, **extra)
        self.assertEqual(result.returncode, 0, result.stdout)
        return result

    def test_install_repeat_update_backup_restore_uninstall_and_reinstall(self):
        self.success("install")
        self.success("install")
        self.success("update", TEST_VERSION="v1.1.1")
        self.success("backup")
        backups = sorted((self.root / "var/backups/loreweave-sync").glob("manual-*.tar.gz"))
        self.assertEqual(len(backups), 1)
        self.success("restore", str(backups[0]))
        self.success("uninstall")
        self.assertTrue((self.root / "var/lib/loreweave-sync/sync.sqlite").exists())
        self.assertFalse((self.root / "nginx/conf.d/loreweave-sync.conf").exists())
        self.success("install", TEST_VERSION="v1.1.2")
        self.assertEqual((self.root / "nginx/conf.d/existing.conf").read_text(), "existing business unchanged\n")
        self.success("purge", PURGE_DATA="1")
        self.assertFalse((self.root / "var/lib/loreweave-sync").exists())

    def test_failed_update_restores_program_and_data(self):
        self.success("install")
        self.success("backup")
        result = self.run_manager("update", TEST_VERSION="v1.1.1", FAIL_VERSION="v1.1.1")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual((self.root / "opt/loreweave-sync/current").resolve().name, "v1.1.0", result.stdout)
        self.assertTrue((self.root / "active").exists(), result.stdout)
        self.assertTrue((self.root / "var/lib/loreweave-sync/sync.sqlite").exists())

    def test_reconfigure_and_token_rotation_preserve_other_sites(self):
        self.success("install")
        self.config.write_text(json.dumps(dict(domain="new.example.com", email="admin@example.com", port=32110)))
        self.success("configure")
        self.assertIn("new.example.com", (self.root / "nginx/conf.d/loreweave-sync.conf").read_text())
        old = (self.root / "etc/loreweave-sync/token.sha256").read_text()
        self.success("rotate-token", TOKEN_FILE="", TOKEN_OUTPUT_FILE=str(self.root / "new-token"))
        self.assertNotEqual(old, (self.root / "etc/loreweave-sync/token.sha256").read_text())
        self.assertEqual((self.root / "nginx/conf.d/existing.conf").read_text(), "existing business unchanged\n")

    def test_real_download_path_validates_release_and_checksum(self):
        downloads = self.root / "downloads"
        downloads.mkdir()
        archive = downloads / "loreweave-sync-linux-x86_64.tar.gz"
        metadata = self.root / "release.json"
        metadata.write_text('{"version":"1.1.0","protocolVersion":1,"minimumClientVersion":"1.1.0"}')
        with tarfile.open(str(archive), "w:gz") as target:
            for source, name in [(Path(self.env["FIXTURE_SERVER"]), "loreweave-sync"), (HERE / "manage.sh", "manage.sh"), (HERE / "support.py", "support.py"), (metadata, "release.json")]:
                target.add(str(source), arcname=name)
        checksums = downloads / "SHA256SUMS"
        checksums.write_text(hashlib.sha256(archive.read_bytes()).hexdigest() + "  " + archive.name + "\n")
        self.runner.write_text('#!/usr/bin/env bash\nset -Eeuo pipefail\nsource "$MANAGER"\nmain "$@"\n')
        self.success("install", DOWNLOAD_DIR=str(downloads))
        checksums.write_text("0" * 64 + "  " + archive.name + "\n")
        failure = self.run_manager("update", DOWNLOAD_DIR=str(downloads))
        self.assertNotEqual(failure.returncode, 0)
        self.assertIn("校验失败", failure.stdout)
        self.assertTrue((self.root / "active").exists())


if __name__ == "__main__":
    unittest.main()
