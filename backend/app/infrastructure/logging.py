from __future__ import annotations

import contextvars
import json
import queue
import re
import socket
import threading
from datetime import datetime, timezone

import logging

SECRET_PATTERNS = [
    re.compile(r"(Bearer\s+)[A-Za-z0-9\-._~+/]+=*", re.IGNORECASE),
    re.compile(r"(hns_)[A-Za-z0-9_]+"),
    re.compile(r"(cloud@)[A-Za-z0-9_]+"),
]

_TRACE_ID_VAR: contextvars.ContextVar[str] = contextvars.ContextVar("tickpatch_trace_id", default="")


def get_trace_id() -> str:
    return _TRACE_ID_VAR.get()


def set_trace_id(trace_id: str) -> contextvars.Token[str]:
    return _TRACE_ID_VAR.set(trace_id or "")


def reset_trace_id(token: contextvars.Token[str]) -> None:
    _TRACE_ID_VAR.reset(token)


def redact_secrets(text: str) -> str:
    res = text
    for pat in SECRET_PATTERNS:
        res = pat.sub(r"\1***REDACTED***", res)
    return res


class JsonRedactingFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload = {
            "ts": datetime.now(timezone.utc).isoformat(),
            "level": record.levelname,
            "logger": record.name,
            "msg": redact_secrets(record.getMessage()),
        }
        trace_id = getattr(record, "request_id", None) or get_trace_id()
        if trace_id:
            payload["request_id"] = trace_id
        for key in ("actor", "channel", "client_name", "issue_key", "duration_ms"):
            if hasattr(record, key):
                payload[key] = getattr(record, key)
        if record.exc_info:
            payload["exc"] = redact_secrets(self.formatException(record.exc_info))
        return json.dumps(payload, ensure_ascii=False)


class PlumelogKafkaHandler(logging.Handler):
    """异步非阻塞 Plumelog Kafka 日志处理器（兼容 Plumelog RunLogMessage JSON 协议）。"""

    def __init__(
        self,
        *,
        bootstrap_servers: str,
        app_name: str,
        env: str,
        topic: str = "plume_log_list",
        max_queue: int = 5000,
    ) -> None:
        super().__init__(level=logging.INFO)
        self.bootstrap_servers = [s.strip() for s in bootstrap_servers.split(",") if s.strip()]
        self.app_name = app_name.strip() or "iot-tickpatch"
        self.env = env.strip() or "dev"
        self.topic = topic.strip() or "plume_log_list"
        self.server_name = socket.gethostname()
        self._seq = 0
        self._seq_lock = threading.Lock()
        self._queue: queue.Queue[bytes] = queue.Queue(maxsize=max_queue)
        self._producer = None
        self._closed = False

        self._worker_thread = threading.Thread(target=self._worker_loop, name="plumelog-kafka", daemon=True)
        self._worker_thread.start()

    def _ensure_producer(self):
        if self._producer is not None:
            return self._producer
        from kafka import KafkaProducer  # type: ignore

        self._producer = KafkaProducer(
            bootstrap_servers=self.bootstrap_servers,
            acks=0,
            linger_ms=200,
            batch_size=32768,
            request_timeout_ms=5000,
            max_block_ms=2000,
        )
        return self._producer

    def _worker_loop(self) -> None:
        while not self._closed:
            try:
                payload = self._queue.get(timeout=1.0)
            except queue.Empty:
                continue
            try:
                producer = self._ensure_producer()
                producer.send(self.topic, value=payload)
            except Exception:
                # Kafka 短暂不可达时静默丢弃，避免阻塞或拖垮业务主进程
                self._producer = None

    def emit(self, record: logging.LogRecord) -> None:
        # 避免 kafka 客户端内部日志递归触发
        if record.name.startswith("kafka"):
            return
        try:
            with self._seq_lock:
                self._seq += 1
                seq = self._seq
            msg = redact_secrets(record.getMessage())
            if record.exc_info:
                exc_text = redact_secrets(self.formatException(record.exc_info))
                msg = f"{msg}\n{exc_text}" if msg else exc_text
            now_ms = int(record.created * 1000)
            dt_str = datetime.fromtimestamp(record.created).strftime("%Y-%m-%d %H:%M:%S.%f")[:-3]
            trace_id = getattr(record, "request_id", None) or get_trace_id() or ""
            doc = {
                "appName": self.app_name,
                "env": self.env,
                "serverName": self.server_name,
                "dtTime": now_ms,
                "dateTime": dt_str,
                "traceId": trace_id,
                "className": record.name,
                "method": f"{record.funcName}:{record.lineno}",
                "logLevel": record.levelname,
                "content": msg,
                "seq": seq,
            }
            self._queue.put_nowait(json.dumps(doc, ensure_ascii=False).encode("utf-8"))
        except queue.Full:
            pass
        except Exception:
            pass

    def close(self) -> None:
        self._closed = True
        if self._producer is not None:
            try:
                self._producer.flush(timeout=2)
                self._producer.close(timeout=2)
            except Exception:
                pass
            self._producer = None
        super().close()


def configure_logging() -> None:
    from app.config import settings

    stream_handler = logging.StreamHandler()
    stream_handler.setFormatter(JsonRedactingFormatter())

    plumelog_handler: PlumelogKafkaHandler | None = None
    kafka_host = (settings.plumelog_kafka_host or "").strip()
    if kafka_host:
        try:
            import kafka  # noqa: F401

            plumelog_handler = PlumelogKafkaHandler(
                bootstrap_servers=kafka_host,
                app_name=settings.plumelog_app_name or "iot-tickpatch",
                env=settings.plumelog_env or settings.app_env or "dev",
                topic=settings.plumelog_kafka_topic or "plume_log_list",
            )
        except ImportError:
            logging.getLogger("tickpatch").warning(
                "PLUMELOG_KAFKA_HOST is set (%s) but kafka-python-ng is not installed; skipping Plumelog handler",
                kafka_host,
            )

    for logger_name in ("tickpatch", "app"):
        lg = logging.getLogger(logger_name)
        lg.handlers.clear()
        lg.addHandler(stream_handler)
        if plumelog_handler is not None:
            lg.addHandler(plumelog_handler)
        lg.setLevel(logging.INFO)
        lg.propagate = False

    if plumelog_handler is not None:
        for uv_name in ("uvicorn.error", "uvicorn.access"):
            uv_lg = logging.getLogger(uv_name)
            if not any(isinstance(h, PlumelogKafkaHandler) for h in uv_lg.handlers):
                uv_lg.addHandler(plumelog_handler)
