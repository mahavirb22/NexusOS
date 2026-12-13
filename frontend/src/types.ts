export type Metrics = {
  timestamp: string;
  cpu: number;
  memory: number;
  disk: number;
  processes: ProcessInfo[];
  abnormal: boolean;
  mode: "SIMULATION" | "LIVE";
  latest_incident: Incident | null;
};

export type ProcessInfo = {
  pid: number;
  name: string;
  cpu: number;
  memory: number;
};

export type Incident = {
  id: number;
  process_name: string;
  pid: number;
  status: string;
  severity: string;
  root_cause: string;
  action: string;
  metrics: { cpu: number; memory: number; disk: number };
  created_at: string;
};

export type Reading = {
  time: string;
  cpu: number;
  memory: number;
  disk: number;
};
