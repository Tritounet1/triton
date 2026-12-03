from datetime import UTC, datetime

from fastapi import APIRouter
from fastapi.responses import Response

from triton.backup import build_backup_zip

router = APIRouter()


@router.get("/backup/export", tags=["Backup"])
def export_backup() -> Response:
    """Everything the harness manages under ROOT_DIR (sessions, projects,
    memory, snapshots, MCP server configs, settings...) as a single zip -
    see triton/backup.py. Includes API keys as-is (settings.json,
    mcp_servers.json, .env) - the desktop app warns about this before the
    download starts (BackupSettings.tsx), this endpoint itself doesn't
    redact anything."""
    data = build_backup_zip()
    filename = f"triton-backup-{datetime.now(UTC).strftime('%Y%m%d_%H%M%S')}.zip"
    return Response(
        content=data,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )
