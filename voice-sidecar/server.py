"""Sidecar `memorial-voice` — a voz do agente (25/dez/2026).

O que é: o text-to-speech DA CONVERSA do agente `memorial-atendimento`.
Fala com `ptts` (runtime Rust do Phonon, binding Python), modelo
`hf://gradium/phonon-40m-pt`, `lang="pt"`, voz "Davi". NÃO gera a vinheta — a
vinheta continua no fluxo de sempre (Fish/OmniVoice, `audio-service`).

Como é usado: o `memorial-api` (Node) chama `POST /synthesize` na rede interna
com a chave interna (`x-internal-key`) e recebe WAV 24 kHz mono. O texto já vem
LIMPO do memorial-api (sem markdown/emoji); aqui não se reescreve nada.

Modelo: fica em volume (`memorial-voice-models`), lido com `HF_HUB_OFFLINE=1`
em produção — o `HF_TOKEN` só é usado no download one-off (`download_model.py`),
nunca na imagem nem no repositório.

Config (ambiente):
  MEMORIAL_VOICE_API_KEY    chave interna (obrigatória; sem ela o serviço não sobe)
  MEMORIAL_VOICE_MODEL      repo do modelo      (default hf://gradium/phonon-40m-pt)
  MEMORIAL_VOICE_VOICE      voz do catálogo     (default Davi)
  MEMORIAL_VOICE_PORT       porta               (default 8077)
  MEMORIAL_VOICE_CONCURRENCY  sínteses ao mesmo tempo (default 2)
  MEMORIAL_VOICE_THREADS    threads por síntese (default 2, para 4 núcleos)
  HF_HOME                   cache do modelo     (default /models)
"""
from __future__ import annotations

import hmac
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MODELO = os.environ.get("MEMORIAL_VOICE_MODEL", "hf://gradium/phonon-40m-pt")
VOZ_PADRAO = os.environ.get("MEMORIAL_VOICE_VOICE", "Davi")
PORTA = int(os.environ.get("MEMORIAL_VOICE_PORT", "8077"))
CONCORRENCIA = int(os.environ.get("MEMORIAL_VOICE_CONCURRENCY", "2"))
THREADS = int(os.environ.get("MEMORIAL_VOICE_THREADS", "2"))
MAX_CHARS = int(os.environ.get("MEMORIAL_VOICE_MAX_CHARS", "1200"))
CHAVE = os.environ.get("MEMORIAL_VOICE_API_KEY", "").strip()
CHAVE_MIN = 32

# M2 do parecer do PR #11: o campo `voice` é uma LISTA FECHADA. O ptts procura o
# nome no catálogo (não abre arquivo — `../../etc/passwd` dá LookupError, medido),
# mas a defesa em profundidade é não deixar o nome chegar ao motor: só entram as
# vozes homologadas aqui. `MEMORIAL_VOICE_VOICES` pode acrescentar outras
# (separadas por vírgula); a padrão é a Davi.
VOZES_PERMITIDAS = tuple(
    v.strip() for v in os.environ.get("MEMORIAL_VOICE_VOICES", "Davi").split(",") if v.strip()
) or ("Davi",)
_VOZES_POR_MINUSCULA = {v.lower(): v for v in VOZES_PERMITIDAS}

_lock = threading.Lock()
_tts = None
# Item 3 (25/dez/2026): o modelo é carregado NA SUBIDA, antes de o servidor
# aceitar trabalho. `/health` responde 503 enquanto o modelo não está em memória,
# para o container só ficar `healthy` depois do carregamento — a primeira fala
# deixa de pagar 6–13 s de load.
_pronto = threading.Event()
_erro_carga: str | None = None
_semaforo = threading.BoundedSemaphore(max(1, CONCORRENCIA))
_metricas = {"sinteses": 0, "falhas": 0, "segundos_sintese": 0.0, "segundos_audio": 0.0}


def carregar_tts():
    """Carrega o modelo uma vez (lazy). Import tardio: /health responde antes."""
    global _tts
    with _lock:
        if _tts is None:
            import ptts  # type: ignore

            ptts.set_num_threads(THREADS)
            _tts = ptts.TTS(MODELO, lang="pt")
        return _tts


def sintetizar(texto: str, voz: str | None = None) -> bytes:
    """Devolve WAV 24 kHz mono. Levanta exceção — quem chama responde 5xx."""
    import io
    import wave

    texto = (texto or "").strip()[:MAX_CHARS]
    if not texto:
        raise ValueError("texto vazio")
    tts = carregar_tts()
    with _semaforo:
        t0 = time.perf_counter()
        pcm = tts.synth(texto, voice=voz or VOZ_PADRAO)  # float32 mono, tts.sample_rate
        dt = time.perf_counter() - t0
    import numpy as np  # vem com o ptts

    amostras = np.clip(pcm, -1.0, 1.0)
    inteiros = (amostras * 32767.0).astype("<i2")
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(int(tts.sample_rate))
        wav.writeframes(inteiros.tobytes())
    with _lock:
        _metricas["sinteses"] += 1
        _metricas["segundos_sintese"] += dt
        _metricas["segundos_audio"] += len(inteiros) / float(tts.sample_rate)
    return buffer.getvalue()


class Handler(BaseHTTPRequestHandler):
    server_version = "memorial-voice/1"

    def _json(self, code: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("content-type", "application/json; charset=utf-8")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt: str, *args) -> None:  # log curto, sem corpo
        print(f"[memorial-voice] {self.address_string()} {fmt % args}", flush=True)

    def _autorizado(self) -> bool:
        # 3 do parecer: comparação em tempo constante (hmac.compare_digest).
        # R1 do parecer do PR #11: `compare_digest` com str só aceita ASCII e
        # lança TypeError com acento — o que derrubava a thread e fechava a
        # conexão sem resposta. Compara-se por BYTES: qualquer header inválido
        # vira simplesmente 401.
        if not CHAVE:
            return False
        try:
            recebida = self.headers.get("x-internal-key", "").strip().encode("utf-8", "replace")
            return hmac.compare_digest(recebida, CHAVE.encode("utf-8"))
        except Exception:  # noqa: BLE001 — header esquisito nunca derruba o sidecar
            return False

    def do_GET(self) -> None:  # noqa: N802
        if self.path != "/health":
            return self._json(404, {"error": "not_found"})
        pronto = _pronto.is_set() and _tts is not None
        corpo = {
            "status": "ok" if pronto else "loading",
            "modelo": MODELO,
            "voz": VOZ_PADRAO,
            "vozes_permitidas": list(VOZES_PERMITIDAS),
            "modelo_carregado": pronto,
            "concorrencia": CONCORRENCIA,
            "threads": THREADS,
            "offline": os.environ.get("HF_HUB_OFFLINE", "") == "1",
            **({"erro_carga": _erro_carga} if _erro_carga else {}),
            "metricas": _metricas,
        }
        # 503 até o modelo estar em memória (healthcheck do compose depende disso)
        return self._json(200 if pronto else 503, corpo)

    def do_POST(self) -> None:  # noqa: N802
        if self.path != "/synthesize":
            return self._json(404, {"error": "not_found"})
        if not self._autorizado():
            return self._json(401, {"error": "unauthorized"})
        if not _pronto.is_set():
            return self._json(503, {"error": "model_loading"})
        try:
            tamanho = int(self.headers.get("content-length", "0"))
            if tamanho <= 0 or tamanho > 200_000:
                return self._json(400, {"error": "bad_size"})
            corpo = json.loads(self.rfile.read(tamanho).decode("utf-8"))
            texto = corpo.get("text")
            if not isinstance(texto, str) or not texto.strip():
                return self._json(400, {"error": "missing_text"})
            # M2: voice só pode ser uma das vozes permitidas (default = a padrão)
            pedida = corpo.get("voice")
            if pedida is None or (isinstance(pedida, str) and not pedida.strip()):
                voz = None
            elif isinstance(pedida, str):
                voz = _VOZES_POR_MINUSCULA.get(pedida.strip().lower())
                if voz is None:
                    return self._json(400, {"error": "invalid_voice", "allowed": list(VOZES_PERMITIDAS)})
            else:
                return self._json(400, {"error": "invalid_voice", "allowed": list(VOZES_PERMITIDAS)})
            wav = sintetizar(texto, voz)
        except ValueError as error:
            return self._json(400, {"error": "bad_request", "detail": str(error)})
        except Exception as error:  # noqa: BLE001 — 5xx honesto, o visitante fica sem voz
            with _lock:
                _metricas["falhas"] += 1
            return self._json(500, {"error": "synthesis_failed", "detail": type(error).__name__})
        self.send_response(200)
        self.send_header("content-type", "audio/wav")
        self.send_header("content-length", str(len(wav)))
        self.end_headers()
        self.wfile.write(wav)


def main() -> None:
    global _erro_carga
    if not CHAVE:
        raise SystemExit("MEMORIAL_VOICE_API_KEY é obrigatória (chave interna; só rede interna)")
    if len(CHAVE) < CHAVE_MIN:
        raise SystemExit(f"MEMORIAL_VOICE_API_KEY precisa de pelo menos {CHAVE_MIN} caracteres")
    servidor = ThreadingHTTPServer(("0.0.0.0", PORTA), Handler)
    print(f"[memorial-voice] ouvindo em :{PORTA} | modelo={MODELO} | voz={VOZ_PADRAO} | "
          f"concorrencia={CONCORRENCIA} | offline={os.environ.get('HF_HUB_OFFLINE') == '1'}", flush=True)
    # Responde /health (503) em thread enquanto o modelo carrega: o healthcheck
    # só passa quando o modelo está em memória.
    threading.Thread(target=servidor.serve_forever, daemon=True).start()
    t0 = time.perf_counter()
    try:
        carregar_tts()
    except Exception as error:  # noqa: BLE001 — falha na subida com mensagem clara
        _erro_carga = f"{type(error).__name__}: {error}"
        print(f"[memorial-voice] FALHOU carregar o modelo {MODELO}: {_erro_carga}", flush=True)
        print("[memorial-voice] confira o volume memorial-voice-models e rode "
              "`python download_model.py --check`", flush=True)
        servidor.shutdown()
        raise SystemExit(1) from error
    _pronto.set()
    print(f"[memorial-voice] modelo carregado em {time.perf_counter() - t0:.2f} s — pronto", flush=True)
    try:
        while True:
            time.sleep(3600)
    except KeyboardInterrupt:
        servidor.shutdown()


if __name__ == "__main__":
    main()
