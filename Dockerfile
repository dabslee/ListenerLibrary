# Build the React frontend (frontend/dist: index.html, sw.js, hashed bundles).
FROM node:22-slim AS frontend
WORKDIR /frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM python:3.13-slim
ENV PYTHONUNBUFFERED=1 HOME=/app XDG_CACHE_HOME=/app/.cache
# ffmpeg: required by both workers (pydub/mutagen duration fixes, whisper transcription)
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
# torch from the CPU index FIRST (default pip torch drags in ~5GB of CUDA libs;
# host venv runs 2.9.1+cpu), then the rest (whisper sees torch already present).
RUN pip install --no-cache-dir torch --index-url https://download.pytorch.org/whl/cpu && \
    pip install --no-cache-dir -r requirements.txt
COPY . .
# The SPA build; settings add it to STATICFILES_DIRS, so collectstatic in CMD
# copies the bundles to staticfiles/, and player/spa.py serves its index.html.
COPY --from=frontend /frontend/dist /app/frontend/dist
# gunicorn >=26 wants a writable control-socket dir at $HOME/.gunicorn
RUN mkdir -p /app/.gunicorn && chown 1000:1000 /app/.gunicorn
EXPOSE 5000
# gthread workers: audio streams are proxied unbuffered, so a stream handler
# blocks in send() whenever the browser stops reading (it buffers ahead, then
# idles for many minutes). A sync worker can't heartbeat while blocked, so the
# arbiter killed it after --timeout ("WORKER TIMEOUT"), truncating the stream
# and failing playback later with MEDIA_ERR_NETWORK. With threads the worker's
# main loop keeps heartbeating, and an idle stream holds one thread instead of
# one of only three processes.
CMD python manage.py collectstatic --noinput && \
    exec gunicorn listener_library.wsgi:application --bind 127.0.0.1:5000 \
      --workers 3 --worker-class gthread --threads 8 --timeout 300 \
      --access-logfile - --error-logfile -
