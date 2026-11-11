FROM python:3.12-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends libsndfile1 ffmpeg && rm -rf /var/lib/apt/lists/*
COPY pyproject.toml .
COPY runtime-constraints.txt ./runtime-constraints.txt
COPY alembic.ini ./alembic.ini
COPY migrations ./migrations
COPY app ./app
RUN pip install --no-cache-dir --constraint runtime-constraints.txt ".[audio]"
EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
