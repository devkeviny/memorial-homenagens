FROM python:3.12-slim

# Sidecar `memorial-voice`: a voz do agente (Phonon 40m-pt, voz Davi).
# ARM64: o wheel do ptts é manylinux2014_aarch64 (medido em Neoverse-N1).
# O modelo NÃO está na imagem: ele vive no volume `memorial-voice-models`
# (baixado uma vez com HF_TOKEN por download_model.py). Em produção o sidecar
# lê o volume com HF_HUB_OFFLINE=1 — sem token, sem rede para o Hugging Face.

WORKDIR /app
# Dívida do parecer do PR #11 quitada: instalação com HASH (--require-hashes).
# Os hashes são das wheels linux/aarch64 cp312 (a VPS é ARM Neoverse) — uma
# build x86_64 precisa regerar o requirements.txt no alvo.
COPY requirements.txt ./
RUN pip install --no-cache-dir --require-hashes -r requirements.txt
# `tests/` fica fora da imagem pelo .dockerignore (mesma dívida).
COPY server.py download_model.py ./

ENV HF_HOME=/models \
    HF_HUB_OFFLINE=1 \
    MEMORIAL_VOICE_PORT=8077 \
    MEMORIAL_VOICE_CONCURRENCY=2 \
    MEMORIAL_VOICE_THREADS=2 \
    MEMORIAL_VOICE_MODEL=hf://gradium/phonon-40m-pt \
    MEMORIAL_VOICE_VOICE=Davi

# A chave interna entra por segredo do ambiente (MEMORIAL_VOICE_API_KEY).
# Memória: pico medido 528 MB (4 núcleos, sem GPU).
EXPOSE 8077
CMD ["python", "-u", "server.py"]
