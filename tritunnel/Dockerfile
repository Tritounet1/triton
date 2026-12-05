FROM ghcr.io/tritounet1/tritunnel:latest AS upstream

FROM python:3.13-alpine

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    TRITUNNEL_DATA_DIR=/data

COPY --from=upstream /usr/local/bin/tritunnel /opt/tritunnel/bundled/tritunnel
COPY supervisor.py /opt/tritunnel/supervisor.py

RUN mkdir -p /data && chown 65532:65532 /data

USER 65532:65532

EXPOSE 7070 7071

ENTRYPOINT ["python", "/opt/tritunnel/supervisor.py"]
