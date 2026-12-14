"""Проверка установленных пакетов перед выкладкой."""

import base64
import hashlib

from app.tools.deps import broken_packages


def _dist(root, content):
    dist_info = root / "demo-1.0.dist-info"
    package = root / "demo"
    dist_info.mkdir()
    package.mkdir()
    module = package / "__init__.py"
    module.write_bytes(content)
    digest = base64.urlsafe_b64encode(hashlib.sha256(content).digest()).rstrip(b"=").decode()
    (dist_info / "METADATA").write_text(
        "Metadata-Version: 2.1\nName: demo\nVersion: 1.0\n", encoding="utf-8"
    )
    (dist_info / "RECORD").write_text(
        f"demo/__init__.py,sha256={digest},{len(content)}\n"
        "demo-1.0.dist-info/RECORD,,\n",
        encoding="utf-8",
    )
    return module


def test_missing_and_changed_files_are_detected(tmp_path):
    module = _dist(tmp_path, b"x = 1\n")

    assert broken_packages([str(tmp_path)]) == []

    module.write_bytes(b"x = 2\n")
    assert broken_packages([str(tmp_path)]) == ["demo: demo/__init__.py"]

    module.unlink()
    assert broken_packages([str(tmp_path)]) == ["demo: demo/__init__.py (нет файла)"]
