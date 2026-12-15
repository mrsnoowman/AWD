"""Auto-manage one local worker process per toko (CLIENT_ID) — Windows/dev friendly."""
from __future__ import annotations

import json
import logging
import os
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

log = logging.getLogger(__name__)

PROJECT = Path(__file__).resolve().parent.parent
WORKERS_DIR = Path(os.getenv("WORKER_ENV_DIR") or (PROJECT / "data" / "workers"))
PID_DIR = Path(os.getenv("WORKER_PID_DIR") or (PROJECT / "data" / "worker_pids"))
LOG_DIR = Path(os.getenv("WORKER_LOG_DIR") or (PROJECT / "data" / "worker_logs"))
PYTHON = Path(os.getenv("WORKER_PYTHON") or (PROJECT / ".venv" / "Scripts" / "python.exe"))
if not PYTHON.exists():
    PYTHON = Path(sys.executable)


def env_path(client_id: str) -> Path:
    return WORKERS_DIR / f"{client_id}.env"


def pid_path(client_id: str) -> Path:
    return PID_DIR / f"{client_id}.json"


def log_path(client_id: str) -> Path:
    return LOG_DIR / f"{client_id}.log"


_PERMATAPAY_KEYS = (
    "PERMATAPAY_BASE_URL",
    "PERMATAPAY_USERNAME",
    "PERMATAPAY_APIKEY",
    "PERMATAPAY_MEMBER_ID",
    "PERMATAPAY_PIN",
    "PERMATAPAY_PASSWORD",
    "PERMATAPAY_PRODUCT_MAP",
    "PERMATAPAY_POLL_TIMEOUT_SEC",
    "PERMATAPAY_POLL_INTERVAL_SEC",
)


def _base_env() -> dict[str, str]:
    out = {
        "LICENSE_SERVER_URL": os.getenv("LICENSE_SERVER_URL") or "http://127.0.0.1:8091",
        "DEVICE_NAME": os.getenv("DEVICE_NAME") or "auto-wd-worker",
        "LOG_LEVEL": os.getenv("LOG_LEVEL") or "INFO",
        "POLL_INTERVAL_SEC": os.getenv("POLL_INTERVAL_SEC") or "8",
    }
    dotenv = PROJECT / ".env"
    if dotenv.exists():
        for line in dotenv.read_text(encoding="utf-8").splitlines():
            s = line.strip()
            if not s or s.startswith("#") or "=" not in s:
                continue
            k, v = s.split("=", 1)
            k = k.strip()
            if k in out or k in _PERMATAPAY_KEYS:
                out[k] = v
    return out


def _client_pp_overlay(client_id: str) -> dict[str, str]:
    """Kredensial PermataPay milik toko. Kosong kalau toko belum menghubungkan akunnya."""
    admin_dir = str(PROJECT / "admin")
    if admin_dir not in sys.path:
        sys.path.insert(0, admin_dir)
    try:
        from db import Store
    except Exception:
        log.warning("gagal impor db untuk akun PermataPay toko", exc_info=True)
        return {}
    db_path = Path(os.getenv("LICENSE_DB_PATH") or (PROJECT / "admin" / "data" / "autowd.db"))
    try:
        creds = Store(db_path).get_pp_secrets(client_id) or {}
    except Exception:
        log.warning("gagal baca akun PermataPay toko %s", client_id, exc_info=True)
        return {}
    if not (creds.get("username") and creds.get("apikey") and creds.get("member_id")):
        return {}
    out = {
        "PERMATAPAY_USERNAME": creds["username"],
        "PERMATAPAY_APIKEY": creds["apikey"],
        "PERMATAPAY_MEMBER_ID": creds["member_id"],
    }
    if creds.get("pin"):
        out["PERMATAPAY_PIN"] = creds["pin"]
    if creds.get("password"):
        out["PERMATAPAY_PASSWORD"] = creds["password"]
    return out


def write_worker_env(client_id: str, client_key: str) -> Path:
    key = (client_key or "").strip()
    if not client_id.startswith("AWD-"):
        raise ValueError(f"CLIENT_ID tidak valid: {client_id}")
    if not key.startswith("awd_"):
        raise ValueError("CLIENT_KEY tidak valid")
    WORKERS_DIR.mkdir(parents=True, exist_ok=True)
    base = _base_env()
    overlay = _client_pp_overlay(client_id)
    if overlay:
        base.update(overlay)
    else:
        # Jangan wariskan akun .env ke toko lain. Tanpa akun sendiri, worker tidak boleh TF.
        for blank in (
            "PERMATAPAY_USERNAME",
            "PERMATAPAY_APIKEY",
            "PERMATAPAY_MEMBER_ID",
            "PERMATAPAY_PIN",
            "PERMATAPAY_PASSWORD",
        ):
            base[blank] = ""
    lines = [f"{k}={v}" for k, v in base.items()]
    lines.extend([f"CLIENT_ID={client_id}", f"CLIENT_KEY={key}", ""])
    path = env_path(client_id)
    path.write_text("\n".join(lines), encoding="utf-8")
    return path


def read_worker_key(client_id: str) -> str | None:
    path = env_path(client_id)
    if not path.exists():
        return None
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.startswith("CLIENT_KEY="):
            return line.split("=", 1)[1].strip() or None
    return None


def _read_pid_meta(client_id: str) -> dict[str, Any] | None:
    path = pid_path(client_id)
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def _write_pid_meta(client_id: str, meta: dict[str, Any]) -> None:
    PID_DIR.mkdir(parents=True, exist_ok=True)
    pid_path(client_id).write_text(json.dumps(meta, indent=2), encoding="utf-8")


def _pid_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    if os.name == "nt":
        try:
            out = subprocess.run(
                ["tasklist", "/FI", f"PID eq {pid}", "/NH"],
                capture_output=True,
                text=True,
                timeout=10,
                check=False,
            )
            return str(pid) in (out.stdout or "")
        except Exception:
            return False
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def worker_status(client_id: str) -> dict[str, Any]:
    meta = _read_pid_meta(client_id) or {}
    pid = int(meta.get("pid") or 0)
    alive = _pid_alive(pid) if pid else False
    return {
        "client_id": client_id,
        "env_exists": env_path(client_id).exists(),
        "pid": pid or None,
        "active": alive,
        "state": "running" if alive else "stopped",
        "log_file": str(log_path(client_id)),
        "started_at": meta.get("started_at"),
    }


def stop_worker(client_id: str, *, remove_env: bool = False) -> dict[str, Any]:
    meta = _read_pid_meta(client_id) or {}
    pid = int(meta.get("pid") or 0)
    if pid and _pid_alive(pid):
        try:
            if os.name == "nt":
                subprocess.run(
                    ["taskkill", "/PID", str(pid), "/T", "/F"],
                    capture_output=True,
                    text=True,
                    timeout=20,
                    check=False,
                )
            else:
                os.kill(pid, 15)
                time.sleep(0.4)
                if _pid_alive(pid):
                    os.kill(pid, 9)
        except Exception as e:
            log.warning("stop worker %s pid=%s: %s", client_id, pid, e)
    try:
        pid_path(client_id).unlink(missing_ok=True)
    except OSError:
        pass
    if remove_env:
        try:
            env_path(client_id).unlink(missing_ok=True)
        except OSError as e:
            log.warning("hapus env worker %s gagal: %s", client_id, e)
    return {"ok": True, "status": worker_status(client_id)}


def start_worker(client_id: str, client_key: str | None = None) -> dict[str, Any]:
    key = (client_key or "").strip() or read_worker_key(client_id)
    if not key:
        return {
            "ok": False,
            "error": "WORKER_KEY_MISSING",
            "message": "CLIENT_KEY tidak ada — buat ulang / rotate key toko.",
        }
    try:
        write_worker_env(client_id, key)
    except ValueError as e:
        return {"ok": False, "error": "WORKER_ENV_INVALID", "message": str(e)}

    # already running?
    st = worker_status(client_id)
    if st.get("active"):
        return {"ok": True, "message": f"Worker {client_id} sudah jalan", "status": st}

    LOG_DIR.mkdir(parents=True, exist_ok=True)
    logf = log_path(client_id)
    env = os.environ.copy()
    # load worker env into process environment
    for line in env_path(client_id).read_text(encoding="utf-8").splitlines():
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        env[k] = v
    env["PYTHONPATH"] = str(PROJECT)

    try:
        with open(logf, "a", encoding="utf-8") as fh:
            fh.write(f"\n--- start {time.strftime('%Y-%m-%d %H:%M:%S')} ---\n")
            fh.flush()
            creationflags = 0
            if os.name == "nt":
                # sembunyikan console window worker
                creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
            proc = subprocess.Popen(
                [str(PYTHON), str(PROJECT / "main.py")],
                cwd=str(PROJECT),
                env=env,
                stdout=fh,
                stderr=subprocess.STDOUT,
                creationflags=creationflags,
            )
    except Exception as e:
        log.exception("start worker %s failed", client_id)
        return {"ok": False, "error": "WORKER_SPAWN_FAILED", "message": str(e)}

    _write_pid_meta(
        client_id,
        {"pid": proc.pid, "started_at": time.strftime("%Y-%m-%dT%H:%M:%S"), "log": str(logf)},
    )
    time.sleep(0.6)
    st = worker_status(client_id)
    if not st.get("active"):
        # process may have exited immediately — surface last log lines
        tail = ""
        try:
            tail = logf.read_text(encoding="utf-8", errors="replace")[-800:]
        except Exception:
            pass
        return {
            "ok": False,
            "error": "WORKER_EXITED",
            "message": "Worker langsung berhenti — cek log",
            "log_tail": tail,
            "status": st,
        }
    return {"ok": True, "message": f"Worker {client_id} dijalankan", "status": st}


def restart_worker(client_id: str, client_key: str | None = None) -> dict[str, Any]:
    stop_worker(client_id, remove_env=False)
    return start_worker(client_id, client_key)


def _reconcile_skip_vendors() -> set[str]:
    """Vendor yang worker-nya jalan di host lain (bukan di server portal).

    Default: ug — 88cell hanya di host UG, jangan di-start reconcile jamurawd.
    Override: RECONCILE_SKIP_VENDORS=ug,other
    """
    raw = os.getenv("RECONCILE_SKIP_VENDORS", "ug")
    return {part.strip().lower() for part in raw.split(",") if part.strip()}


def reconcile(store: Any) -> dict[str, Any]:
    clients = store.list_clients()
    skip_vendors = _reconcile_skip_vendors()
    wanted: set[str] = set()
    skipped_remote: list[str] = []
    for c in clients:
        if not c.get("active"):
            continue
        cid = str(c.get("id") or "")
        if not cid:
            continue
        vendor = str(c.get("panel_vendor") or "").strip().lower()
        if vendor in skip_vendors:
            skipped_remote.append(cid)
            continue
        wanted.add(cid)

    started: list[str] = []
    stopped: list[str] = []
    missing_key: list[str] = []
    errors: list[dict[str, str]] = []

    for cid in sorted(wanted):
        res = start_worker(cid)
        if res.get("ok"):
            started.append(cid)
        elif res.get("error") == "WORKER_KEY_MISSING":
            missing_key.append(cid)
        else:
            errors.append(
                {
                    "client_id": cid,
                    "error": str(res.get("error") or "ERR"),
                    "message": str(res.get("message") or ""),
                }
            )

    # stop inactive / unknown / remote-only (mis. UG yang sempat nyala di portal)
    if PID_DIR.exists():
        for p in PID_DIR.glob("AWD-*.json"):
            cid = p.stem
            if cid not in wanted:
                stop_worker(cid, remove_env=False)
                stopped.append(cid)

    summary = {
        "ok": not errors,
        "started": started,
        "stopped": stopped,
        "skipped_remote": skipped_remote,
        "missing_key": missing_key,
        "errors": errors,
    }
    log.info("worker reconcile: %s", summary)
    return summary
