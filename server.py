import argparse
import sys

from triton.api import state
from triton.api.app import create_app

app = create_app()


if __name__ == "__main__":
    import uvicorn

    parser = argparse.ArgumentParser(description="Run Triton's HTTP API")
    parser.add_argument(
        "--local-api-token-stdin",
        action="store_true",
        help="read the one-time local API token from stdin (used by the Tauri sidecar)",
    )
    args = parser.parse_args()
    if args.local_api_token_stdin:
        token = sys.stdin.readline().strip()
        if not token:
            parser.error("--local-api-token-stdin requires a non-empty token on stdin")
        state.LOCAL_API_TOKEN = token

    uvicorn.run(app, host="127.0.0.1", port=8000)
