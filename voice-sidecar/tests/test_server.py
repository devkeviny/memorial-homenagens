import json
import os
import threading
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

import pytest

CHAVE_TESTE = "k" * 32
os.environ.setdefault("MEMORIAL_VOICE_API_KEY", CHAVE_TESTE)

import server as sidecar  # noqa: E402  (o módulo lê o ambiente ao importar)


@pytest.fixture()
def cliente(monkeypatch):
    """Sobe o sidecar com uma síntese FALSA (não carrega o modelo)."""
    monkeypatch.setattr(sidecar, "sintetizar", lambda texto, voz=None: b"RIFF" + b"\x00" * 40)
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), sidecar.Handler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{httpd.server_address[1]}", httpd
    httpd.shutdown()
    httpd.server_close()


def _post(url, payload, chave=CHAVE_TESTE):
    req = urllib.request.Request(
        f"{url}/synthesize",
        data=json.dumps(payload).encode("utf-8"),
        headers={"content-type": "application/json", **({"x-internal-key": chave} if chave else {})},
        method="POST",
    )
    return urllib.request.urlopen(req, timeout=10)


def test_health_responde_sem_chave_e_diz_o_modelo(cliente):
    url, _ = cliente
    with urllib.request.urlopen(f"{url}/health", timeout=5) as resp:
        body = json.loads(resp.read())
    assert resp.status == 200
    assert body["status"] == "ok"
    assert body["modelo"] == sidecar.MODELO
    assert body["voz"] == sidecar.VOZ_PADRAO
    assert body["modelo_carregado"] is False  # nada carregado antes da 1ª síntese


def test_synthesize_devolve_wav_com_a_chave_interna(cliente):
    url, _ = cliente
    with _post(url, {"text": "Meus sentimentos pela sua perda.", "voice": "Davi"}) as resp:
        assert resp.status == 200
        assert resp.headers["content-type"] == "audio/wav"
        data = resp.read()
    assert data[:4] == b"RIFF"


def test_sem_chave_interna_e_401(cliente):
    url, _ = cliente
    with pytest.raises(urllib.error.HTTPError) as erro:
        _post(url, {"text": "oi"}, chave="")
    assert erro.value.code == 401


def test_chave_errada_e_401(cliente):
    url, _ = cliente
    with pytest.raises(urllib.error.HTTPError) as erro:
        _post(url, {"text": "oi"}, chave="outra-coisa")
    assert erro.value.code == 401


def test_texto_vazio_e_400(cliente):
    url, _ = cliente
    with pytest.raises(urllib.error.HTTPError) as erro:
        _post(url, {"text": "   "})
    assert erro.value.code == 400


def test_m2_voz_fora_da_lista_e_400(cliente):
    """M2 do parecer do PR #11: `voice` é lista fechada — nada de nome livre."""
    url, _ = cliente
    for proibida in ("../../etc/passwd", "/etc/passwd", "OutraVoz", "Davi; rm -rf /"):
        with pytest.raises(urllib.error.HTTPError) as erro:
            _post(url, {"text": "oi", "voice": proibida})
        assert erro.value.code == 400, proibida
        body = json.loads(erro.value.read())
        assert body["error"] == "invalid_voice"
        assert body["allowed"] == list(sidecar.VOZES_PERMITIDAS)


def test_m2_voz_permitida_em_qualquer_caixa_e_default_sem_voz(cliente, monkeypatch):
    url, _ = cliente
    vistas: list[str | None] = []

    def captura(texto, voz=None):
        vistas.append(voz)
        return b"RIFF" + b"\x00" * 40

    monkeypatch.setattr(sidecar, "sintetizar", captura)
    with _post(url, {"text": "oi", "voice": "Davi"}) as resp:
        assert resp.status == 200
    with _post(url, {"text": "oi", "voice": "davi"}) as resp:
        assert resp.status == 200
    with _post(url, {"text": "oi"}) as resp:
        assert resp.status == 200
    assert vistas == ["Davi", "Davi", None], "voz normalizada para a canônica; ausente usa a padrão"


def test_3_chave_interna_curta_nao_sobe(monkeypatch):
    """3 do parecer do PR #11: chave interna com menos de 32 caracteres é recusada."""
    assert sidecar.CHAVE_MIN == 32
    monkeypatch.setattr(sidecar, "CHAVE", "curta")
    with pytest.raises(SystemExit) as erro:
        sidecar.main()
    assert "32" in str(erro.value)


def test_3_sem_chave_nao_sobe(monkeypatch):
    monkeypatch.setattr(sidecar, "CHAVE", "")
    with pytest.raises(SystemExit):
        sidecar.main()


def test_r1_header_nao_ascii_da_401_e_o_sidecar_continua_de_pe(cliente):
    """R1 do parecer do PR #11: `compare_digest` com str só aceita ASCII e
    lançava TypeError fora do try — a thread morria e o cliente ficava sem
    resposta. Agora qualquer header inválido dá 401 e o serviço segue."""
    url, _ = cliente
    for chave in ("chave-com-acento-ç", "café" * 12, "\x00\x01"):
        with pytest.raises(urllib.error.HTTPError) as erro:
            _post(url, {"text": "oi"}, chave=chave)
        assert erro.value.code == 401, chave
    # e o sidecar continua respondendo: a thread não caiu
    with urllib.request.urlopen(f"{url}/health", timeout=5) as resp:
        assert resp.status == 200
    with _post(url, {"text": "oi"}) as resp:
        assert resp.status == 200, "com a chave certa continua sintetizando"

    # header com UTF-8 cru (o urllib não manda, um socket manda): 401 também
    host, porta = url.replace("http://", "").split(":")
    corpo = json.dumps({"text": "oi"}).encode()
    pedido = (b"POST /synthesize HTTP/1.1\r\nHost: 127.0.0.1\r\n"
              b"x-internal-key: \xe6\xbc\xa2\xe5\xad\x97\r\n"
              b"content-type: application/json\r\n"
              b"content-length: " + str(len(corpo)).encode() + b"\r\n\r\n" + corpo)
    import socket

    with socket.create_connection((host, int(porta)), timeout=5) as fio:
        fio.sendall(pedido)
        resposta = fio.recv(4096)
    assert b"401" in resposta.split(b"\r\n", 1)[0], resposta[:80]
    with urllib.request.urlopen(f"{url}/health", timeout=5) as resp:
        assert resp.status == 200, "o sidecar segue de pé depois do header esquisito"


def test_3_comparacao_da_chave_e_em_tempo_constante_por_bytes(cliente):
    """3 do parecer: a comparação é hmac.compare_digest sobre bytes — e a
    diferença de comprimento não levanta exceção (vira 401)."""
    url, _ = cliente
    with pytest.raises(urllib.error.HTTPError) as erro:
        _post(url, {"text": "oi"}, chave="k" * 33)
    assert erro.value.code == 401
    with pytest.raises(urllib.error.HTTPError) as erro:
        _post(url, {"text": "oi"}, chave="k" * 31)
    assert erro.value.code == 401
    import inspect

    assert "hmac.compare_digest" in inspect.getsource(sidecar.Handler._autorizado)


def test_corpo_grande_demais_e_400(cliente):
    url, _ = cliente
    with pytest.raises(urllib.error.HTTPError) as erro:
        _post(url, {"text": "a" * 250_000})  # acima do teto de 200 KB do corpo
    assert erro.value.code == 400


def test_falha_da_sintese_e_500_honesto(cliente, monkeypatch):
    url, _ = cliente

    def explode(texto, voz=None):
        raise RuntimeError("modelo fora")

    monkeypatch.setattr(sidecar, "sintetizar", explode)
    with pytest.raises(urllib.error.HTTPError) as erro:
        _post(url, {"text": "oi"})
    assert erro.value.code == 500
    body = json.loads(erro.value.read())
    assert body["error"] == "synthesis_failed"
    assert "RuntimeError" in body["detail"]


def test_rota_desconhecida_e_404(cliente):
    url, _ = cliente
    with pytest.raises(urllib.error.HTTPError) as erro:
        urllib.request.urlopen(f"{url}/v1/audio/speech", timeout=5)
    assert erro.value.code == 404


def test_texto_recebido_e_o_unico_que_vai_para_a_sintese(cliente, monkeypatch):
    """O sidecar não reescreve o texto: manda o que recebeu (o memorial-api já
    mandou limpo, sem markdown)."""
    url, _ = cliente
    recebidos: list[tuple[str, str | None]] = []

    def captura(texto, voz=None):
        recebidos.append((texto, voz))
        return b"RIFF" + b"\x00" * 40

    monkeypatch.setattr(sidecar, "sintetizar", captura)
    with _post(url, {"text": "Meus sentimentos. Qual é o nome completo?", "voice": "Davi"}) as resp:
        assert resp.status == 200
    assert recebidos == [("Meus sentimentos. Qual é o nome completo?", "Davi")]


def test_corte_de_tamanho_acontece_antes_de_chamar_o_motor(monkeypatch):
    """MAX_CHARS corta o texto antes de chegar ao modelo (defesa em profundidade)."""
    visto: list[str] = []

    class TTSFalso:
        sample_rate = 24000

        def synth(self, texto, voice=None):
            visto.append(texto)
            import numpy as np

            return np.zeros(240, dtype="float32")

    monkeypatch.setattr(sidecar, "MAX_CHARS", 10)
    monkeypatch.setattr(sidecar, "carregar_tts", lambda: TTSFalso())
    wav = sidecar.sintetizar("a" * 50)
    assert wav[:4] == b"RIFF"
    assert visto == ["a" * 10]
