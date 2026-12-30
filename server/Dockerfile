# The server, used by the migrate, api and worker services. Build from the repository's root.
# "toolchain" and "node-toolchain" are the stages to replace if a build machine needs its own
# certificates or mirrors.
FROM python:3.14-slim AS toolchain
FROM node:26-slim AS node-toolchain

# Formats footnotes. The same code runs in the browser.
FROM node-toolchain AS citations
WORKDIR /citations
COPY citations/package.json citations/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY citations/src src
COPY citations/styles styles
RUN chmod -R a+rX /citations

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
# Reads scanned pages. It comes with the data for English.
RUN apt-get update \
    && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-eng \
    && rm -rf /var/lib/apt/lists/*
ENV PATH=/app/.venv/bin:$PATH PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
COPY --from=build /app /app
COPY --from=citations /citations /app/citations
# Node without npm, and the one library it needs that is not here. Both images are of one Debian
# release; if they ever are not, the run below fails, and so does the build.
COPY --from=node:26-slim /usr/local/bin/node /usr/local/bin/node
COPY --from=node:26-slim /usr/lib/*/libatomic.so.1 /usr/local/lib/
WORKDIR /app
RUN ldconfig \
    && tesseract --list-langs | grep -qx eng \
    && echo '{"edition":"18","sources":[],"chapters":[]}' | node citations/src/cli.ts >/dev/null
# Compose runs it as APP_UID:APP_GID instead.
USER 10001:10001
CMD ["clcbook", "serve", "--host", "0.0.0.0", "--port", "8000"]
