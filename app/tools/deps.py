"""Проверка целостности установленных пакетов для выкладки.

`Distribution.files` в Python 3.13 молча пропускает файлы, которых уже нет
на диске, поэтому сверяемся с RECORD напрямую: иначе удалённый модуль
(например, myschoolpy после установки старого netschoolpy) выглядел бы
исправным.
"""

from __future__ import annotations

import base64
import csv
import hashlib
import importlib.metadata
import pathlib
import sys
from typing import Iterable


def _file_hash(path: pathlib.Path, algorithm: str) -> str:
    digest = hashlib.new(algorithm)
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return base64.urlsafe_b64encode(digest.digest()).rstrip(b"=").decode()


def broken_packages(search_path: Iterable[str] | None = None) -> list[str]:
    """Пакеты, файлы которых отсутствуют или не совпадают со своим RECORD."""
    broken: list[str] = []
    dists = (
        importlib.metadata.distributions()
        if search_path is None
        else importlib.metadata.distributions(path=list(search_path))
    )
    for dist in dists:
        record = dist.read_text("RECORD")
        if not record:
            continue
        name = dist.metadata.get("Name") or "?"
        for row in csv.reader(record.splitlines()):
            if len(row) < 2 or not row[1]:
                continue
            try:
                algorithm, expected = row[1].split("=", 1)
                path = pathlib.Path(dist.locate_file(row[0]))
                if not path.is_file():
                    broken.append(f"{name}: {row[0]} (нет файла)")
                    break
                actual = _file_hash(path, algorithm)
            except (OSError, ValueError):
                continue
            if actual != expected:
                broken.append(f"{name}: {row[0]}")
                break
    return broken


def main() -> int:
    broken = broken_packages()
    if not broken:
        return 0
    print("Содержимое установленных пакетов не совпадает с их RECORD:")
    print("\n".join(broken))
    return 1


if __name__ == "__main__":
    sys.exit(main())
