import os
import subprocess
import sys

from app.core.config import settings


def main() -> None:
    subprocess.run(["alembic", "upgrade", "head"], check=True)

    cmd = [
        sys.executable,
        "-m",
        "uvicorn",
        "app.main:app",
        "--host",
        "0.0.0.0",
        "--port",
        "8000",
    ]
    if settings.app_env == "development":
        cmd.append("--reload")

    os.execv(sys.executable, cmd)


if __name__ == "__main__":
    main()
