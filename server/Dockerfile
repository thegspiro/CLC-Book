# The server, used by the migrate, api and worker services. Build from the repository's root.
# "toolchain" is the stage to replace if a build machine needs its own certificates or mirrors.
FROM python:3.14-slim AS toolchain

FROM toolchain AS build
RUN pip install --no-cache-dir uv==0.11.32
WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never
COPY server/pyproject.toml server/uv.lock ./
RUN uv sync --locked --no-install-project
COPY server/alembic.ini ./
COPY server/clcbook clcbook
COPY server/migrations migrations
COPY typeset/book typeset/book
COPY typeset/fonts typeset/fonts
# The root filesystem is read-only when this runs, so bytecode is made now.
RUN uv sync --locked \
    && .venv/bin/python -m compileall -q clcbook migrations \
    && chmod -R a+rX /app

FROM python:3.14-slim
ENV PATH=/app/.venv/bin:$PATH PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
COPY --from=build /app /app
WORKDIR /app
# Compose runs it as APP_UID:APP_GID instead.
USER 10001:10001
CMD ["clcbook", "serve", "--host", "0.0.0.0", "--port", "8000"]
