"""Регионы СГО, доступные в списках приложения и на странице статуса."""

from urllib.parse import urlparse


EXCLUDED_HOSTS = frozenset({"sgo.yanao.ru", "sgo.edu-74.ru", "sgo.rso23.ru"})


def supported_regions() -> dict[str, str]:
    from netschoolpy import REGIONS

    return {name: url for name, url in REGIONS.items() if urlparse(url).hostname not in EXCLUDED_HOSTS}
