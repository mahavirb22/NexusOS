# NexusOS

NexusOS is a local-first system-resource guardian prototype. A FastAPI monitor samples CPU, memory, disk and top processes every two seconds; an Isolation Forest flags unusual readings; a Double DQN selects a response; and incidents and action outcomes are stored in SQLite. The React dashboard receives live updates over WebSocket.

## Requirements

- Python 3.10 or newer (Python 3.13 is supported by current dependency ranges)
- Node.js 20 or newer

## Run the backend (Windows PowerShell)

```powershell
cd D:\DEV\ibm_resource\backend
Copy-Item .env.example .env
# Edit .env and set a strong ADMIN_PASSWORD and JWT_SECRET before exposing the service.
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
python train_agent.py
uvicorn app.main:app --reload
```

The API listens at `http://localhost:8000`; its health check is `http://localhost:8000/api/health`.
The first startup creates the SQLite database and seeds the single admin account from
`ADMIN_USERNAME` and `ADMIN_PASSWORD`. The default `.env.example` password is a placeholder;
change it before signing in. The shipped agent weights are trained offline by
`python train_agent.py` against a simulated resource environment. If the weights file is
absent, the app uses a conservative deterministic selection policy until it is generated.

## Run the frontend (a second PowerShell window)

```powershell
cd D:\DEV\ibm_resource\frontend
npm install
npm run dev
```

Open `http://localhost:5173` and sign in with the admin credentials from `backend\.env`.
The frontend defaults to the local API. To use another backend, set `VITE_API_URL` before
starting Vite, for example `$env:VITE_API_URL = "http://localhost:8000"`.

## Safety and demo

- SIMULATION is the default. It records actions and does not change host processes.
- LIVE requires an explicit confirmation in Settings. PID 0/1, the guardian, its parent,
  common operating-system processes, and configured protected names are blocked in code,
  independently of the model.
- Dashboard simulation controls queue three synthetic CPU, memory, or disk readings. They
  exercise detection, incident creation, action logging and WebSocket updates without acting
  on host processes.
- The monitor uses synthetic baseline samples as a startup fallback, then incorporates its
  first ten non-anomalous host readings. Incidents require three consecutive abnormal
  readings and are deduplicated by process while open.
- Resend alerts are sent only when both `RESEND_API_KEY` and `ALERT_EMAIL` are configured
  and email alerts are enabled in Settings. Set `RESEND_FROM_EMAIL` to a sender verified
  with Resend for delivery from your own domain.

The prototype is intended for local evaluation. Do not expose the API or enable LIVE mode
on a machine without reviewing the process-action safeguards and credentials.
