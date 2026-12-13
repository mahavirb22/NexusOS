from pathlib import Path

import numpy as np
import torch
from torch import nn

ACTION_NAMES = ("ignore", "warn", "hibernate", "kill")
STATE_SIZE = 3


class QNetwork(nn.Module):
    def __init__(self) -> None:
        super().__init__()
        self.layers = nn.Sequential(nn.Linear(STATE_SIZE, 32), nn.ReLU(), nn.Linear(32, 32), nn.ReLU(), nn.Linear(32, len(ACTION_NAMES)))

    def forward(self, state: torch.Tensor) -> torch.Tensor:
        return self.layers(state)


class HealingAgent:
    def __init__(self, weights_path: Path) -> None:
        self.network = QNetwork()
        self.trained = False
        if weights_path.exists():
            state = torch.load(weights_path, map_location="cpu", weights_only=True)
            self.network.load_state_dict(state)
            self.trained = True
        self.network.eval()

    def choose(self, cpu: float, memory: float, disk: float) -> str:
        state = torch.tensor([[cpu / 100, memory / 100, disk / 100]], dtype=torch.float32)
        with torch.no_grad():
            index = int(self.network(state).argmax(dim=1).item())
        if not self.trained:
            peak = max(cpu, memory, disk)
            index = 3 if peak >= 98 else 2 if peak >= 92 else 1
        return ACTION_NAMES[index]


def train_agent(output_path: Path, episodes: int = 750) -> None:
    torch.manual_seed(17)
    np.random.seed(17)
    online = QNetwork()
    target = QNetwork()
    target.load_state_dict(online.state_dict())
    optimizer = torch.optim.Adam(online.parameters(), lr=0.001)
    gamma = 0.92
    for episode in range(episodes):
        for _ in range(48):
            regime = np.random.choice(3, p=[0.42, 0.34, 0.24])
            state_values = np.random.uniform(0.08, 0.72, STATE_SIZE).astype(np.float32)
            if regime:
                affected = np.random.choice(STATE_SIZE, size=1 if regime == 1 else np.random.choice((1, 2)))
                low, high = (0.75, 0.9) if regime == 1 else (0.9, 1.0)
                state_values[affected] = np.random.uniform(low, high, len(affected))
            pressure = float(state_values.max())
            action = int(np.random.randint(len(ACTION_NAMES))) if np.random.random() < max(0.06, 0.8 - episode / episodes) else int(online(torch.from_numpy(state_values)).argmax().item())
            next_state_values = state_values.copy()
            peak_index = int(state_values.argmax())
            if action == 1:
                next_state_values[peak_index] = max(0.05, state_values[peak_index] - 0.04)
            elif action == 2:
                next_state_values[peak_index] = max(0.05, state_values[peak_index] - 0.45)
            elif action == 3:
                next_state_values[peak_index] = 0.2
            if pressure < 0.75:
                reward = (2.0, -2.0, -6.0, -12.0)[action]
            elif pressure < 0.9:
                reward = (-5.0, 3.0, -4.0, -10.0)[action]
            elif pressure < 0.985:
                reward = (-8.0, -4.0, 5.0, -3.0)[action]
            else:
                reward = (-12.0, -8.0, -4.0, 12.0)[action]
            state = torch.from_numpy(state_values)
            next_state = torch.from_numpy(next_state_values)
            prediction = online(state)[action]
            with torch.no_grad():
                next_action = online(next_state).argmax().view(1)
                target_value = torch.tensor(reward) + gamma * target(next_state).gather(0, next_action).squeeze(0)
            loss = nn.functional.smooth_l1_loss(prediction, target_value)
            optimizer.zero_grad()
            loss.backward()
            optimizer.step()
        if episode % 12 == 0:
            target.load_state_dict(online.state_dict())
    output_path.parent.mkdir(parents=True, exist_ok=True)
    torch.save(online.state_dict(), output_path)
