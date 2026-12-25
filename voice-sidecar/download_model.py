#!/usr/bin/env python3
"""Download one-off do modelo do Phonon para o volume `memorial-voice-models`.

Roda UMA VEZ, com o `HF_TOKEN` no ambiente (o Kevinny aceitou os termos em
huggingface.co/gradium/phonon-40m-pt). O token NÃO fica na imagem, NÃO fica no
repositório e NÃO é necessário em produção — o sidecar lê o cache do volume com
`HF_HUB_OFFLINE=1`.

Uso:
  HF_TOKEN=... HF_HOME=/models python download_model.py
  # confere depois, sem rede e sem token (o --check força o modo offline):
  HF_HOME=/models python download_model.py --check
"""
from __future__ import annotations

import os
import sys

MODELO = os.environ.get("MEMORIAL_VOICE_MODEL", "hf://gradium/phonon-40m-pt")
VOZ = os.environ.get("MEMORIAL_VOICE_VOICE", "Davi")


def main() -> int:
    check = "--check" in sys.argv[1:]
    if check:
        # 4 do parecer do PR #11: `--check` valida o volume em modo offline,
        # sem token e sem rede (o que a produção faz).
        os.environ["HF_HUB_OFFLINE"] = "1"
    offline = os.environ.get("HF_HUB_OFFLINE", "") == "1"
    if not offline and not os.environ.get("HF_TOKEN"):
        print("HF_TOKEN ausente: o modelo é gated. Rode com HF_TOKEN=... (só neste passo).", file=sys.stderr)
        return 2
    import ptts  # type: ignore

    os.environ.setdefault("HF_HOME", "/models")
    print(f"carregando {MODELO} (offline={offline}) ...", flush=True)
    tts = ptts.TTS(MODELO, lang="pt")
    print(f"modelo ok | sr={tts.sample_rate} | languages={list(getattr(tts, 'languages', []) or [])}")
    # a voz baixa no primeiro uso; uma síntese curta garante o arquivo no volume
    dur = tts.save(os.path.join(os.path.dirname(os.path.abspath(__file__)), "_check.wav"), "Um instante.", voice=VOZ)
    print(f"voz {VOZ} ok | audio de checagem: {float(dur):.2f} s")
    if check:
        print("--check: volume ok em modo offline, sem token")
    print("cache em:", os.path.abspath(os.environ.get("HF_HOME", "/models")))
    return 0


if __name__ == "__main__":
    sys.exit(main())
