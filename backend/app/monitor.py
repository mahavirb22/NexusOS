import asyncio
import json
import logging
import os
import threading
import urllib.request
from collections import deque
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
import psutil
from sklearn.ensemble import IsolationForest
from sqlalchemy import select

from .agent import HealingAgent
from .database import SessionLocal
from .models import ActionLog, AppSettings, Incident

logger = logging.getLogger("nexusos.monitor")

PROTECTED_NAMES = {
    "system", "system idle process", "registry", "smss.exe", "csrss.exe",
    "wininit.exe", "services.exe", "lsass.exe", "svchost.exe", "winlogon.exe",
    "explorer.exe", "systemd", "init", "launchd", "kernel_task",
}


class Monitor:
    def __init__(self) -> None:
        self.lock = asyncio.Lock()
        self.connections: set[Any] = set()
        self.spike_queue: deque[dict[str, Any]] = deque()
        self.history: deque[dict[str, Any]] = deque(maxlen=900)
        self.latest: dict[str, Any] | None = None
        self.abnormal_streak = 0
        self.streak_process = ""
        self.baseline: list[list[float]] = []
        self.startup_samples: list[list[float]] = []
        self.detector = self._new_detector()
        self.agent = HealingAgent(Path(__file__).with_name("agent_weights.pth"))
        self._fit_synthetic_baseline()

    @staticmethod
    def _new_detector() -> IsolationForest:
        return IsolationForest(n_estimators=120, contamination=0.035, random_state=17)

    def _fit_synthetic_baseline(self) -> None:
        rng = np.random.default_rng(17)
        self.baseline = np.clip(rng.normal([35, 45, 50], [15, 13, 12], (160, 3)), 1, 82).tolist()
        self.detector.fit(np.asarray(self.baseline))

    def queue_spike(self, kind: str) -> None:
        for _ in range(3):
            values = {
                "cpu": {"cpu": 98.0, "memory": 54.0, "disk": 43.0},
                "memory": {"cpu": 42.0, "memory": 98.0, "disk": 43.0},
                "disk": {"cpu": 42.0, "memory": 54.0, "disk": 99.0},
            }[kind]
            self.spike_queue.append({
                **values,
                "process": f"simulated-{kind}-load",
                "pid": -1,
                "processes": [{"pid": -1, "name": f"simulated-{kind}-load", "cpu": 97.0, "memory": 28.0}],
            })

    def _read_system(self) -> tuple[dict[str, float], list[dict[str, Any]]]:
        cpu = psutil.cpu_percent(interval=None)
        memory = psutil.virtual_memory().percent
        disk = psutil.disk_usage(os.path.abspath(os.sep)).percent
        processes: list[dict[str, Any]] = []
        for proc in psutil.process_iter(["pid", "name", "memory_percent"]):
            try:
                processes.append({
                    "pid": proc.info["pid"],
                    "name": proc.info.get("name") or "unknown",
                    "cpu": round(proc.cpu_percent(interval=None), 1),
                    "memory": round(proc.info.get("memory_percent") or 0, 1),
                })
            except (psutil.NoSuchProcess, psutil.AccessDenied, psutil.ZombieProcess):
                continue
        processes.sort(key=lambda proc: max(proc["cpu"], proc["memory"]), reverse=True)
        return {"cpu": round(cpu, 1), "memory": round(memory, 1), "disk": round(disk, 1)}, processes[:8]

    def _reading(self) -> tuple[dict[str, float], list[dict[str, Any]], str, int]:
        if self.spike_queue:
            spike = self.spike_queue.popleft()
            return (
                {key: spike[key] for key in ("cpu", "memory", "disk")},
                spike["processes"],
                spike["process"],
                spike["pid"],
            )
        metrics, processes = self._read_system()
        primary = processes[0] if processes else {"name": "system", "pid": 0}
        return metrics, processes, primary["name"], primary["pid"]

    @staticmethod
    def _is_abnormal(metrics: dict[str, float], detector: IsolationForest) -> bool:
        features = np.asarray([[metrics["cpu"], metrics["memory"], metrics["disk"]]])
        return bool(
            detector.predict(features)[0] == -1
            or metrics["cpu"] >= 88
            or metrics["memory"] >= 92
            or metrics["disk"] >= 97
        )

    @staticmethod
    def _root_cause(metrics: dict[str, float]) -> str:
        highest = max(metrics, key=metrics.get)
        value = metrics[highest]
        if highest == "cpu":
            return f"Processor load reached {value:.0f}%, which can indicate a sustained compute-heavy process."
        if highest == "memory":
            return f"Memory use reached {value:.0f}%, consistent with a memory-heavy or growing process."
        return f"Disk use reached {value:.0f}%, leaving limited storage headroom."

    @staticmethod
    def _protected(process_name: str, pid: int, extra: set[str]) -> str | None:
        if pid <= 1:
            return "PID 0 and PID 1 are protected."
        if pid in {os.getpid(), os.getppid()}:
            return "The guardian and its parent process are protected."
        name = process_name.casefold()
        protected = {item.casefold() for item in PROTECTED_NAMES} | extra
        if name in protected:
            return f"{process_name} is an operating-system or protected process."
        return None

    def _execute(
        self,
        action: str,
        process_name: str,
        pid: int,
        mode: str,
        protected_names: set[str],
    ) -> tuple[str, str]:
        if mode == "SIMULATION":
            return "simulated", f"Simulation mode: {action} was recorded; no process was changed."
        if action in {"ignore", "warn"}:
            return "recorded", f"{action.title()} action recorded; no process was changed."
        reason = self._protected(process_name, pid, protected_names)
        if reason:
            return "blocked", reason
        try:
            process = psutil.Process(pid)
            if process.name().casefold() != process_name.casefold():
                return "blocked", "Process identity changed before action; no action was taken."
            executable = process.exe().replace("\\", "/").casefold()
            system_roots = (
                "/system/", "/usr/bin/", "/usr/sbin/", "/bin/", "/sbin/",
                "/lib/", "/usr/lib/",
            )
            windows_root = os.getenv("SystemRoot", "C:\\Windows").replace("\\", "/").casefold()
            windows_executable = executable.startswith(windows_root + "/")
            if windows_executable or executable.startswith(system_roots):
                return "blocked", "Operating-system executable is protected."
            if action == "hibernate":
                process.suspend()
            elif action == "kill":
                process.terminate()
            else:
                return "recorded", "No process action was required."
            return "executed", f"{action.title()} action sent to {process_name} (PID {pid})."
        except (psutil.NoSuchProcess, psutil.AccessDenied, psutil.ZombieProcess) as error:
            logger.warning("Could not execute %s on PID %s: %s", action, pid, error)
            return "failed", f"Action could not be completed: {error}"

    @staticmethod
    def _send_email(incident: Incident) -> None:
        api_key = os.getenv("RESEND_API_KEY")
        recipient = os.getenv("ALERT_EMAIL")
        if not api_key or not recipient:
            return
        payload = json.dumps({
            "from": f"NexusOS <{os.getenv('RESEND_FROM_EMAIL', 'onboarding@resend.dev')}>",
            "to": [recipient],
            "subject": f"NexusOS incident #{incident.id}: {incident.process_name}",
            "text": f"{incident.root_cause}\nAction: {incident.action}\nMode: see dashboard.",
        }).encode()
        request = urllib.request.Request(
            "https://api.resend.com/emails",
            data=payload,
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=8) as response:
                if response.status >= 300:
                    logger.error("Resend returned HTTP %s", response.status)
        except Exception:
            logger.exception("Could not send incident email through Resend")

    async def tick(self) -> dict[str, Any]:
        async with self.lock:
            metrics, processes, process_name, pid = self._reading()
            abnormal = self._is_abnormal(metrics, self.detector)
            if len(self.startup_samples) < 10 and not abnormal:
                self.startup_samples.append([metrics["cpu"], metrics["memory"], metrics["disk"]])
                if len(self.startup_samples) == 10:
                    self.detector.fit(np.asarray(self.baseline + self.startup_samples))
            if abnormal and process_name == self.streak_process:
                self.abnormal_streak += 1
            elif abnormal:
                self.streak_process = process_name
                self.abnormal_streak = 1
            else:
                self.abnormal_streak = 0
                self.streak_process = ""

            db = SessionLocal()
            try:
                settings = db.get(AppSettings, 1)
                mode = settings.mode if settings else "SIMULATION"
                protected_names = set()
                if settings and settings.protected_processes.strip():
                    protected_names = {name.strip().casefold() for name in settings.protected_processes.split(",") if name.strip()}
                incident_id: int | None = None
                latest_incident: Incident | None = db.scalar(select(Incident).order_by(Incident.id.desc()))
                if abnormal and self.abnormal_streak >= 3:
                    open_incident = db.scalar(
                        select(Incident).where(
                            Incident.status == "open",
                            Incident.process_name == process_name,
                        )
                    )
                    if not open_incident:
                        action = self.agent.choose(metrics["cpu"], metrics["memory"], metrics["disk"])
                        action_mode = "SIMULATION" if pid < 0 else mode
                        outcome, detail = self._execute(action, process_name, pid, action_mode, protected_names)
                        incident = Incident(
                            process_name=process_name,
                            pid=pid,
                            severity="critical" if max(metrics.values()) >= 97 else "warning",
                            root_cause=self._root_cause(metrics),
                            action=action,
                            cpu=metrics["cpu"],
                            memory=metrics["memory"],
                            disk=metrics["disk"],
                        )
                        db.add(incident)
                        db.flush()
                        db.add(ActionLog(
                            incident_id=incident.id,
                            process_name=process_name,
                            action=action,
                            mode=action_mode,
                            outcome=outcome,
                            detail=detail,
                        ))
                        db.commit()
                        db.refresh(incident)
                        incident_id = incident.id
                        latest_incident = incident
                        if settings and settings.email_alerts and os.getenv("RESEND_API_KEY") and os.getenv("ALERT_EMAIL"):
                            await asyncio.to_thread(self._send_email, incident)
                        logger.info("Incident %s: %s on %s (%s)", incident.id, action, process_name, outcome)
                    else:
                        latest_incident = open_incident
                data = {
                    "timestamp": datetime.now(timezone.utc).isoformat(),
                    **metrics,
                    "processes": processes,
                    "abnormal": abnormal,
                    "mode": mode,
                    "latest_incident": self._serialize_incident(latest_incident) if latest_incident else None,
                    "new_incident_id": incident_id,
                }
                self.latest = data
                self.history.append({key: data[key] for key in ("timestamp", "cpu", "memory", "disk")})
                return data
            finally:
                db.close()

    @staticmethod
    def _serialize_incident(incident: Incident | None) -> dict[str, Any] | None:
        if not incident:
            return None
        return {
            "id": incident.id,
            "process_name": incident.process_name,
            "pid": incident.pid,
            "status": incident.status,
            "severity": incident.severity,
            "root_cause": incident.root_cause,
            "action": incident.action,
            "metrics": {"cpu": incident.cpu, "memory": incident.memory, "disk": incident.disk},
            "created_at": incident.created_at.isoformat(),
        }

    async def broadcast(self, data: dict[str, Any]) -> None:
        stale = []
        for websocket in list(self.connections):
            try:
                await websocket.send_json(data)
            except Exception:
                logger.exception("WebSocket delivery failed")
                stale.append(websocket)
        for websocket in stale:
            self.connections.discard(websocket)


monitor = Monitor()
