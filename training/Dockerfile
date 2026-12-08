FROM python:3.11-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir torch==2.7.1 torchvision==0.22.1 --index-url https://download.pytorch.org/whl/cpu \
    && pip install --no-cache-dir -r requirements.txt
ENV TORCH_HOME=/opt/torch OMP_NUM_THREADS=4 MKL_NUM_THREADS=4 PYTHONUNBUFFERED=1 FEASIBILITY_FOLD_WORKERS=2
RUN python -c "from torchvision.models import ResNet152_Weights, ResNet18_Weights; ResNet18_Weights.IMAGENET1K_V1.get_state_dict(progress=False, check_hash=True); ResNet152_Weights.IMAGENET1K_V2.get_state_dict(progress=False, check_hash=True)"
COPY engine.py runner.py server.py cli.py fetcher.py fetch_runner.py public_zip.py preflight.py archive_sample.py feature_screen.py time_budget.py ./
RUN useradd --create-home trainer && chmod -R a+rX /opt/torch /app
USER trainer
EXPOSE 8080
CMD ["python", "server.py"]
