import math
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass

from triton.web_runtime import _positive_environment_integer

DEFAULT_MAX_ATTEMPTS = 5
DEFAULT_WINDOW_SECONDS = 15 * 60
DEFAULT_PRUNE_THRESHOLD = 1024


@dataclass
class _Attempts:
    count: int
    window_start: float


class LoginRateLimiter:
    def __init__(
        self,
        max_attempts: int = DEFAULT_MAX_ATTEMPTS,
        window_seconds: int = DEFAULT_WINDOW_SECONDS,
        clock: Callable[[], float] = time.monotonic,
        prune_threshold: int = DEFAULT_PRUNE_THRESHOLD,
    ) -> None:
        self.max_attempts = max_attempts
        self.window_seconds = window_seconds
        self.prune_threshold = prune_threshold
        self._clock = clock
        self._lock = threading.Lock()
        self._attempts: dict[str, _Attempts] = {}

    def _current(self, key: str, now: float) -> _Attempts | None:
        entry = self._attempts.get(key)
        if entry is not None and now - entry.window_start >= self.window_seconds:
            del self._attempts[key]
            return None
        return entry

    def _prune_expired(self, now: float) -> None:
        expired = [
            key
            for key, entry in self._attempts.items()
            if now - entry.window_start >= self.window_seconds
        ]
        for key in expired:
            del self._attempts[key]

    def retry_after(self, key: str) -> int | None:
        with self._lock:
            now = self._clock()
            entry = self._current(key, now)
            if entry is None or entry.count < self.max_attempts:
                return None
            return max(1, math.ceil(entry.window_start + self.window_seconds - now))

    def record_failure(self, key: str) -> None:
        with self._lock:
            now = self._clock()
            entry = self._current(key, now)
            if entry is None:
                if len(self._attempts) >= self.prune_threshold:
                    self._prune_expired(now)
                self._attempts[key] = _Attempts(count=1, window_start=now)
            else:
                entry.count += 1

    def reset(self, key: str) -> None:
        with self._lock:
            self._attempts.pop(key, None)


def load_login_rate_limiter() -> LoginRateLimiter:
    return LoginRateLimiter(
        max_attempts=_positive_environment_integer(
            "TRITON_WEB_LOGIN_MAX_ATTEMPTS", DEFAULT_MAX_ATTEMPTS
        ),
        window_seconds=_positive_environment_integer(
            "TRITON_WEB_LOGIN_WINDOW_SECONDS", DEFAULT_WINDOW_SECONDS
        ),
    )
