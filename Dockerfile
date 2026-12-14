# LatexEditor — multi-stage image
# WARNING: TeX Live scheme-full is several GB. First build/pull can take a long time
# and needs ample disk space (plan ~6–8 GB+ for the image alone).

# --- Frontend build ---
FROM node:22-bookworm-slim AS frontend-build
WORKDIR /frontend
COPY frontend/package.json frontend/package-lock.json* ./
RUN npm install
COPY frontend/ ./
RUN npm run build

# --- TeX Live scheme-full (official image) ---
FROM texlive/texlive:latest AS texlive

# --- Runtime: Python 3.12 + TeX Live + API + static UI ---
# Python base (not the TeX image's system Python) so pip wheels install cleanly.
FROM python:3.12-slim-bookworm

USER root
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    perl \
    fontconfig \
    libfontconfig1 \
    && rm -rf /var/lib/apt/lists/*

# Copy full TeX Live tree from official image
COPY --from=texlive /usr/local/texlive /usr/local/texlive

# Put the active TeX bin dir on PATH (year folder varies)
RUN TEXBIN="$(find /usr/local/texlive -type d -path '*/bin/*-linux' | head -n 1)" \
    && echo "Found TeX bin: $TEXBIN" \
    && ln -s "$TEXBIN" /opt/texbin \
    && /opt/texbin/latexmk -v \
    && /opt/texbin/pdflatex -version | head -n 1
ENV PATH="/opt/texbin:${PATH}"

WORKDIR /app

COPY backend/requirements.txt ./backend/requirements.txt
RUN pip install --no-cache-dir -r backend/requirements.txt

COPY backend/ ./backend/
COPY prompts/ ./prompts/
COPY --from=frontend-build /frontend/dist ./frontend/dist

ENV PROJECTS_ROOT=/data/projects
ENV PROMPTS_ROOT=/app/prompts
ENV STATIC_ROOT=/app/frontend/dist
ENV HOST=0.0.0.0
ENV PORT=8000
ENV PYTHONUNBUFFERED=1

RUN mkdir -p /data/projects
VOLUME ["/data/projects"]

EXPOSE 8000

WORKDIR /app/backend
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
