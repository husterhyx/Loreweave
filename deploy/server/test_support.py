import importlib.util
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("support", str(Path(__file__).with_name("support.py")))
support = importlib.util.module_from_spec(spec)
spec.loader.exec_module(support)


class ArchiveTests(unittest.TestCase):
    def test_rejects_traversal_and_links_before_extraction(self):
        for name, link in [("../escape", False), ("assets/link", True)]:
            with tempfile.TemporaryDirectory() as root:
                archive = Path(root) / "bad.tar.gz"
                with tarfile.open(str(archive), "w:gz") as t:
                    m = tarfile.TarInfo(name)
                    if link:
                        m.type = tarfile.SYMTYPE
                        m.linkname = "/etc/passwd"
                    t.addfile(m)
                with self.assertRaises(ValueError):
                    support.extract(str(archive), str(Path(root) / "out"), backup=True)
                self.assertFalse((Path(root) / "out").exists())

    def test_verifies_every_backup_file(self):
        with tempfile.TemporaryDirectory() as root:
            archive = Path(root) / "backup.tar.gz"
            data = b"snapshot"
            for digest in [support.hashlib.sha256(data).hexdigest(), "0" * 64]:
                manifest = json.dumps(dict(format="loreweave-sync-backup", checksums={"sync.sqlite": digest})).encode()
                with tarfile.open(str(archive), "w:gz") as t:
                    for name, content in [("sync.sqlite", data), ("manifest.json", manifest)]:
                        m = tarfile.TarInfo(name)
                        m.size = len(content)
                        t.addfile(m, io.BytesIO(content))
                dest = Path(root) / digest[:8]
                if digest == "0" * 64:
                    with self.assertRaises(ValueError):
                        support.extract(str(archive), str(dest), backup=True)
                else:
                    support.extract(str(archive), str(dest), backup=True)
                    self.assertEqual((dest / "sync.sqlite").read_bytes(), data)

    def test_configuration_is_data_not_shell_code(self):
        with tempfile.TemporaryDirectory() as root:
            p = Path(root) / "config.json"
            p.write_text(json.dumps(dict(domain="sync.example.com; touch /tmp/owned", email="admin@example.com", port=32110)))
            with self.assertRaises(ValueError):
                support.config(str(p))


if __name__ == "__main__":
    unittest.main()
