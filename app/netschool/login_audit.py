"""Журнал попыток входа в «Сетевой город»."""

import logging
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from enum import Enum

from ..domain.models import ApiMode
from .errors import NetSchoolError, Reason, classify

logger = logging.getLogger("netschoolbot.netschool.login")


class LoginMethod(str, Enum):
    PASSWORD = "password"
    ESIA = "esia"
    QR = "qr"
    APP_CODE = "app_code"


class LoginResult(str, Enum):
    SUCCESS = "success"
    CANCELLED = "cancelled"
    TIMEOUT = "timeout"


@dataclass(frozen=True, slots=True)
class LoginAudit:
    user_id: int
    automatic: bool
    method: LoginMethod
    api: ApiMode
    result: LoginResult | Reason

    def format(self) -> str:
        source = "automatic" if self.automatic else "manual"
        return (
            f"sgo_login user_id={self.user_id:d} source={source} method={self.method.value} "
            f"api={self.api.value} result={self.result.value}"
        )


@contextmanager
def audit_login(user_id: int, method: LoginMethod, api: ApiMode, *, automatic: bool = False) -> Iterator[None]:
    """Одна запись на вызов входа, включая ошибку, таймаут и отмену."""
    result: LoginResult | Reason = LoginResult.CANCELLED
    try:
        yield
    except TimeoutError:
        result = LoginResult.TIMEOUT
        raise
    except Exception as exc:
        result = exc.reason if isinstance(exc, NetSchoolError) else classify(exc)
        raise
    else:
        result = LoginResult.SUCCESS
    finally:
        logger.info("Вход в СГО", extra={"sgo_login": LoginAudit(user_id, automatic, method, api, result)})
