from pathlib import Path

from app.agent import train_agent

if __name__ == "__main__":
    train_agent(Path(__file__).parent / "app" / "agent_weights.pth")
    print("Saved DQN weights to app/agent_weights.pth")
