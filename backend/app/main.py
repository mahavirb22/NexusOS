import asyncio
import io
import logging
import os
from contextlib import asynccontextmanager
import jwt
from dotenv import load_dotenv
from fastapi import Depends, FastAPI, Header, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from reportlab.lib.pagesizes import letter
from reportlab.pdfgen import canvas
from sqlalchemy import select
from sqlalchemy.orm import Session

from .database import Base, SessionLocal, engine
from .models import ActionLog, AdminUser, AppSettings, Incident
from .monitor import monitor
from .security import create_token, decode_token, hash_password, verify_password

load_dotenv()
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


async def require_user(authorization: str | None = Header(default=None), db: Session = Depends(get_db)) -> str:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Sign in to continue")
    try:
        username = decode_token(authorization[7:])
    except (jwt.PyJWTError, ValueError):
        raise HTTPException(status_code=401, detail="Invalid or expired session")
    if not db.scalar(select(AdminUser).where(AdminUser.username == username)):
        raise HTTPException(status_code=401, detail="Admin account not found")
    return username


@asynccontextmanager
async def lifespan(_: FastAPI):
    Base.metadata.create_all(bind=engine)
    with SessionLocal() as db:
        username = os.getenv("ADMIN_USERNAME", "admin")
        password = os.getenv("ADMIN_PASSWORD", "change-me-before-running")
        if not db.scalar(select(AdminUser)):
            db.add(AdminUser(username=username, password_hash=hash_password(password)))
        if not db.get(AppSettings, 1):
            db.add(AppSettings(id=1, mode="SIMULATION", protected_processes="", email_alerts=False))
        db.commit()
    async def runner() -> None:
        while True:
            try:
                await monitor.broadcast(await monitor.tick())
            except Exception:
                logging.getLogger("nexusos").exception("Monitoring cycle failed")
            await asyncio.sleep(2)
    task = asyncio.create_task(runner())
    yield
    task.cancel()
    try:
        await task
    except asyncio.CancelledError:
        pass


app = FastAPI(title="NexusOS API", version="0.1.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class LoginRequest(BaseModel):
    username: str
    password: str


class SpikeRequest(BaseModel):
    kind: str = Field(pattern="^(cpu|memory|disk)$")


class SettingsRequest(BaseModel):
    mode: str = Field(pattern="^(SIMULATION|LIVE)$")
    confirmed: bool = False
    protected_processes: list[str] = Field(default_factory=list)
    email_alerts: bool = False


@app.get("/api/health")
def health():
    return {"status": "ok", "agent_trained": monitor.agent.trained}


@app.post("/api/login")
def login(body: LoginRequest, db: Session = Depends(get_db)):
    user = db.scalar(select(AdminUser).where(AdminUser.username == body.username))
    if not user or not verify_password(body.password, user.password_hash):
        raise HTTPException(status_code=401, detail="Username or password is incorrect")
    return {"token": create_token(user.username), "username": user.username}


@app.get("/api/metrics")
async def metrics():
    if monitor.latest:
        return monitor.latest
    return await monitor.tick()


@app.get("/api/history")
def history():
    return list(monitor.history)


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket, token: str | None = Query(default=None)):
    if token:
        try:
            decode_token(token)
        except (jwt.PyJWTError, ValueError):
            await websocket.close(code=1008)
            return
    await websocket.accept()
    monitor.connections.add(websocket)
    try:
        if monitor.latest:
            await websocket.send_json(monitor.latest)
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        monitor.connections.discard(websocket)


@app.post("/api/simulate")
def simulate(body: SpikeRequest, _: str = Depends(require_user)):
    monitor.queue_spike(body.kind)
    return {"queued": body.kind, "readings": 3, "message": "Three synthetic readings queued; no host process will be touched."}


@app.get("/api/incidents")
def incidents(_: str = Depends(require_user), db: Session = Depends(get_db)):
    records = db.scalars(select(Incident).order_by(Incident.created_at.desc())).all()
    return [monitor._serialize_incident(record) for record in records]


@app.get("/api/incidents/{incident_id}")
def incident_detail(incident_id: int, _: str = Depends(require_user), db: Session = Depends(get_db)):
    incident = db.get(Incident, incident_id)
    if not incident:
        raise HTTPException(status_code=404, detail="Incident not found")
    actions = db.scalars(select(ActionLog).where(ActionLog.incident_id == incident_id).order_by(ActionLog.created_at)).all()
    return {
        **monitor._serialize_incident(incident),
        "actions": [
            {"action": item.action, "mode": item.mode, "outcome": item.outcome, "detail": item.detail, "created_at": item.created_at.isoformat()}
            for item in actions
        ],
    }


@app.post("/api/incidents/{incident_id}/resolve")
def resolve_incident(incident_id: int, _: str = Depends(require_user), db: Session = Depends(get_db)):
    incident = db.get(Incident, incident_id)
    if not incident:
        raise HTTPException(status_code=404, detail="Incident not found")
    incident.status = "resolved"
    db.commit()
    return monitor._serialize_incident(incident)


@app.get("/api/incidents/{incident_id}/report")
def incident_report(incident_id: int, _: str = Depends(require_user), db: Session = Depends(get_db)):
    incident = db.get(Incident, incident_id)
    if not incident:
        raise HTTPException(status_code=404, detail="Incident not found")
    logs = db.scalars(select(ActionLog).where(ActionLog.incident_id == incident_id)).all()
    output = io.BytesIO()
    pdf = canvas.Canvas(output, pagesize=letter)
    pdf.setTitle(f"NexusOS incident {incident_id}")
    pdf.setFont("Helvetica-Bold", 18)
    pdf.drawString(60, 740, f"NexusOS incident #{incident.id}")
    pdf.setFont("Helvetica", 11)
    lines = [
        f"Process: {incident.process_name} (PID {incident.pid})",
        f"Created: {incident.created_at.isoformat()}",
        f"Status: {incident.status} | Severity: {incident.severity}",
        f"Action selected: {incident.action}",
        f"CPU: {incident.cpu:.1f}% | Memory: {incident.memory:.1f}% | Disk: {incident.disk:.1f}%",
        "",
        "Root cause",
        incident.root_cause,
        "",
        "Action history",
    ]
    for item in logs:
        lines.extend([f"{item.created_at.isoformat()} — {item.mode} / {item.outcome}", item.detail])
    y = 700
    for line in lines:
        if y < 60:
            pdf.showPage()
            pdf.setFont("Helvetica", 11)
            y = 740
        pdf.drawString(60, y, line[:110])
        y -= 18 if len(line) < 110 else 30
    pdf.save()
    output.seek(0)
    return StreamingResponse(
        output,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="nexusos-incident-{incident_id}.pdf"'},
    )


@app.get("/api/settings")
def get_settings(_: str = Depends(require_user), db: Session = Depends(get_db)):
    settings = db.get(AppSettings, 1)
    return {
        "mode": settings.mode,
        "protected_processes": [name for name in settings.protected_processes.split(",") if name],
        "email_alerts": settings.email_alerts,
        "email_configured": bool(os.getenv("RESEND_API_KEY") and os.getenv("ALERT_EMAIL")),
    }


@app.put("/api/settings")
def update_settings(body: SettingsRequest, _: str = Depends(require_user), db: Session = Depends(get_db)):
    if body.mode == "LIVE" and not body.confirmed:
        raise HTTPException(status_code=400, detail="Confirm live process actions before enabling LIVE mode")
    settings = db.get(AppSettings, 1)
    settings.mode = body.mode
    settings.protected_processes = ",".join(sorted({name.strip() for name in body.protected_processes if name.strip()}))
    settings.email_alerts = body.email_alerts
    db.commit()
    return {
        "mode": settings.mode,
        "protected_processes": [name for name in settings.protected_processes.split(",") if name],
        "email_alerts": settings.email_alerts,
        "email_configured": bool(os.getenv("RESEND_API_KEY") and os.getenv("ALERT_EMAIL")),
    }
