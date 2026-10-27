"""Exercise the actual Linux binary over loopback HTTP; no production credentials/services."""
import hashlib
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import tempfile
import time
import unittest
from urllib.request import Request, urlopen
from urllib.error import HTTPError
import uuid


class LiveServer(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="loreweave-http-")
        self.root = Path(self.temp.name)
        self.binary = os.environ["SERVER_BINARY"]
        self.token = uuid.uuid4().hex + uuid.uuid4().hex
        self.token_file = self.root / "token.sha256"
        self.token_file.write_text(hashlib.sha256(self.token.encode()).hexdigest())
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            self.port = sock.getsockname()[1]
        self.process = None
        self.start()

    def start(self):
        self.process = subprocess.Popen([self.binary, "--data-dir", str(self.root / "data"), "serve", "--listen", "127.0.0.1:" + str(self.port), "--token-hash-file", str(self.token_file)], stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        for _ in range(100):
            try:
                self.handshake = self.request("GET", "/api/v1/handshake")
                return
            except OSError:
                if self.process.poll() is not None:
                    raise RuntimeError(self.process.stderr.read().decode())
                time.sleep(.05)
        raise RuntimeError("Server startup timeout")

    def stop(self):
        if self.process is not None:
            self.process.send_signal(signal.SIGINT)
            try:
                self.process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
            self.process.stderr.close()
            self.process = None

    def tearDown(self):
        self.stop()
        self.temp.cleanup()

    def request(self, method, path, payload=None, raw=None, token=None, version="1.1.1"):
        body = raw if raw is not None else json.dumps(payload).encode() if payload is not None else None
        req = Request("http://127.0.0.1:{}{}".format(self.port, path), data=body, method=method,
                      headers={"Authorization": "Bearer " + (token or self.token), "X-Loreweave-Version": version,
                               "Content-Type": "application/octet-stream" if raw else "application/json"})
        with urlopen(req, timeout=5) as response:
            data = response.read()
            if "application/json" in response.headers.get("Content-Type", ""):
                return json.loads(data)
            return data

    def entity(self, identifier, content, device, stamp, kind="document"):
        return dict(operationId=uuid.uuid4().hex, projectId="project", id=identifier, kind=kind,
                    version=dict(modifiedMs=stamp, counter=0, deviceId=device), deleted=False,
                    payload=dict(name="Project") if kind == "project" else dict(title=identifier, kind="body", content=content, sortOrder=0), assets=[])

    def push(self, entity, epoch=None):
        return self.request("POST", "/api/v1/push", dict(epoch=epoch or self.handshake["epoch"], entities=[entity]))

    def test_two_clients_assets_conflicts_restart_and_restore_epoch(self):
        now = int(time.time() * 1000) - 1000
        self.push(self.entity("project", "", "a", now, "project"))
        first = self.entity("chapter", "device A", "a", now + 1)
        second = self.entity("chapter", "device B", "b", now + 2)
        self.push(second)
        self.assertEqual(self.push(first)[0]["payload"]["content"], "device B")
        self.assertEqual(self.push(first)[0]["operationId"], second["operationId"])
        self.push(self.entity("other", "independent edit", "a", now + 3))
        image = b"fixture-image"
        digest = hashlib.sha256(image).hexdigest()
        self.request("PUT", "/api/v1/assets/" + digest, raw=image)
        self.assertEqual(self.request("GET", "/api/v1/assets/" + digest), image)
        asset_doc = self.entity("illustration", "image", "a", now + 4)
        asset_doc["assets"] = [dict(id="image-id", hash=digest, extension="png")]
        self.push(asset_doc)
        history = self.request("GET", "/api/v1/history")
        self.assertTrue(any(h["entity"]["payload"]["content"] == "device A" for h in history))
        self.request("POST", "/api/v1/history/{}/restore".format(first["operationId"]), dict(epoch=self.handshake["epoch"]))
        epoch = self.handshake["epoch"]
        self.stop()
        subprocess.check_call([self.binary, "--data-dir", str(self.root / "data"), "backup", str(self.root / "backup")])
        subprocess.check_call([self.binary, "--data-dir", str(self.root / "backup"), "verify"])
        manifest = json.loads((self.root / "backup/manifest.json").read_text())
        for name, checksum in manifest["checksums"].items():
            self.assertEqual(hashlib.sha256((self.root / "backup" / name).read_bytes()).hexdigest(), checksum)
        subprocess.check_call([self.binary, "--data-dir", str(self.root / "data"), "new-epoch"])
        self.start()
        self.assertNotEqual(self.handshake["epoch"], epoch)
        with self.assertRaises(HTTPError) as failure:
            self.push(first, epoch=epoch)
        self.assertEqual(failure.exception.code, 409)
        page = self.request("GET", "/api/v1/pull?cursor=0&epoch=" + self.handshake["epoch"])
        self.assertTrue(any(e["payload"].get("content") == "device A" for e in page["entities"]))
        with self.assertRaises(HTTPError) as failure:
            self.request("GET", "/api/v1/handshake", version="1.0.0")
        self.assertEqual(failure.exception.code, 426)
        with self.assertRaises(HTTPError) as failure:
            self.request("GET", "/api/v1/handshake", token="invalid")
        self.assertEqual(failure.exception.code, 401)


if __name__ == "__main__":
    unittest.main()
