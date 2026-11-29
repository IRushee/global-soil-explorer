"""Vercel Serverless ASGI entrypoint for the Global Soil Explorer FastAPI backend."""

import os
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

os.environ.setdefault("HWSD_ALLOW_REMOTE_DATA", "1")
os.environ.setdefault("ALLOWED_ORIGINS", "*")

from backend.api.app import app  # noqa: E402, F401
