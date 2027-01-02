#!/usr/bin/env python3
"""Ferramentas fechadas do agente memorial (Fase 4) — servidor MCP stdio.

Conjunto FIXO de operações, sem shell nem FFmpeg livre: cada ferramenta
chama o memorial-api interno (rede da VPS) com a chave escopada
MEMORIAL_TOOLS_KEY. A trava de confirmação vive no memorial-api: gerar
exige o recibo emitido no clique do visitante; sem recibo válido da
sessão, a ferramenta recusa mesmo que o visitante tente convencer o agente.

Somente stdlib. Protocolo MCP: initialize, tools/list, tools/call, ping.
"""
import json
import os
import sys
import urllib.error
import urllib.request

API_URL = os.environ.get("MEMORIAL_API_URL", "http://memorial-api:3000").rstrip("/")
TOOLS_KEY = os.environ.get("MEMORIAL_TOOLS_KEY", "")

TOOLS = [
    {
        "name": "buscar_musica",
        "description": "Busca candidatos de música no YouTube para o visitante escolher. Devolve título, canal, duração e link de cada candidato. Não baixa nada.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "session_id": {"type": "string", "description": "ID da sessão do memorial (do contexto do sistema)"},
                "termo": {"type": "string", "description": "Nome da música/artista ou link do YouTube colado pelo visitante"},
            },
            "required": ["session_id", "termo"],
        },
    },
    {
        "name": "listar_catalogo",
        "description": "Lista as músicas padrão do catálogo do memorial (id, título, duração, refrão).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "session_id": {"type": "string", "description": "ID da sessão do memorial"},
            },
            "required": ["session_id"],
        },
    },
    {
        "name": "listar_vozes",
        "description": "Lista as vozes PT-BR disponíveis (padrão Fish/OmniVoice e catálogo homologado).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "session_id": {"type": "string", "description": "ID da sessão do memorial"},
            },
            "required": ["session_id"],
        },
    },
    {
        "name": "confirmar_musica",
        "description": "Grava a música que o VISITANTE confirmou (candidato do YouTube aprovado por ele, ou item do catálogo). Só chame depois que o visitante disser que é essa música. A música entra no card e no hash de confirmação.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "session_id": {"type": "string", "description": "ID da sessão do memorial"},
                "catalog_id": {"type": "string", "description": "ID da música do catálogo (alternativa ao youtube_url)"},
                "youtube_url": {"type": "string", "description": "URL do candidato do YouTube confirmado pelo visitante"},
            },
            "required": ["session_id"],
        },
    },
    {
        "name": "gerar_vinheta",
        "description": "Gera a vinheta a partir dos dados confirmados. Exige o recibo de confirmação emitido quando o visitante clicou em confirmar o card. Sem recibo válido, recusa.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "session_id": {"type": "string", "description": "ID da sessão do memorial"},
                "recibo_id": {"type": "string", "description": "Recibo de confirmação (vem no contexto do sistema após o clique do visitante)"},
            },
            "required": ["session_id", "recibo_id"],
        },
    },
    {
        "name": "ajustar_vinheta",
        "description": "Ajusta a mixagem de uma vinheta pronta a pedido do visitante (ex.: música mais baixa = bed_pct menor; intro mais curta = intro_s menor). Gera um novo render com o mesmo conteúdo confirmado.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "session_id": {"type": "string", "description": "ID da sessão do memorial"},
                "job_id": {"type": "string", "description": "ID do job da vinheta concluída"},
                "overrides": {
                    "type": "object",
                    "description": "Ajustes numéricos: bed_pct (5-50), intro_s (3-10), outro_s (5-20), fade_out_s (0.5-6), duck_ramp_s (0.2-3), chorus_start_s/outro_start_s (0-900)",
                    "additionalProperties": {"type": "number"},
                },
            },
            "required": ["session_id", "job_id", "overrides"],
        },
    },
    {
        "name": "status_vinheta",
        "description": "Consulta o status de uma vinheta (gerando, pronta, falhou) e suas métricas quando pronta.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "session_id": {"type": "string", "description": "ID da sessão do memorial"},
                "job_id": {"type": "string", "description": "ID do job da vinheta"},
            },
            "required": ["session_id", "job_id"],
        },
    },
    {
        "name": "salvar_arte",
        "description": "Salva o CÓDIGO da arte (modelo escolhido, nome, datas, frase e ajustes de foto) no registro do atendimento. A foto é OPCIONAL: se o visitante não enviou, registre o modelo sem ajustes — a vinheta sai com o espaço reservado do modelo. Nunca envie pixels nem data URL de foto.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "session_id": {"type": "string", "description": "ID da sessão do memorial"},
                "arte": {
                    "type": "object",
                    "description": "Código da arte",
                    "properties": {
                        "template_id": {"type": "string", "description": "Um dos 6 modelos: estilo1-classico-dourado, estilo2-foto-inteira-pb, estilo3-luto-moderno, estilo4-nota-de-pesar-preto, estilo5-nuvem-suave, estilo6-lirio-lateral"},
                        "nome": {"type": "string"},
                        "datas": {"type": "string", "description": "Ex.: * 15/04/1954 — † 20/11/2026"},
                        "frase": {"type": "string"},
                        "cerimonia": {"type": "string"},
                        "foto_zoom": {"type": "number", "description": "Zoom da foto na caixa (1-3); omitir se não há foto"},
                        "foto_pos_x": {"type": "number", "description": "Posição horizontal (0-100); omitir se não há foto"},
                        "foto_pos_y": {"type": "number", "description": "Posição vertical (0-100); omitir se não há foto"}
                    },
                    "required": ["template_id"],
                },
            },
            "required": ["session_id", "arte"],
        },
    },
    {
        "name": "consultar_arte",
        "description": "Consulta o código da arte já salvo na sessão (modelo, textos e ajustes). Retorna null quando a sessão ainda não tem arte.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "session_id": {"type": "string", "description": "ID da sessão do memorial"},
            },
            "required": ["session_id"],
        },
    },
]

TOOL_NAMES = {tool["name"] for tool in TOOLS}


def call_memorial_api(name, arguments):
    if name not in TOOL_NAMES:
        return {"error": "ferramenta_desconhecida"}
    body = json.dumps(arguments).encode("utf-8")
    request = urllib.request.Request(
        f"{API_URL}/internal/tools/{name}",
        data=body,
        method="POST",
        headers={
            "content-type": "application/json",
            "x-memorial-tools-key": TOOLS_KEY,
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        try:
            payload = json.loads(error.read().decode("utf-8"))
            code = payload.get("error", {}).get("code", "erro")
            message = payload.get("error", {}).get("message", "Não foi possível concluir.")
        except Exception:
            code, message = "erro", "Não foi possível concluir."
        return {"error": code, "message": message, "status": error.code}
    except Exception:
        return {"error": "indisponivel", "message": "Serviço do memorial indisponível no momento."}


def handle(request):
    method = request.get("method")
    request_id = request.get("id")
    if method == "initialize":
        return {
            "jsonrpc": "2.0",
            "id": request_id,
            "result": {
                "protocolVersion": "2024-11-05",
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "memorial-tools", "version": "1.0.0"},
            },
        }
    if method == "ping":
        return {"jsonrpc": "2.0", "id": request_id, "result": {}}
    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": request_id, "result": {"tools": TOOLS}}
    if method == "tools/call":
        params = request.get("params") or {}
        name = params.get("name")
        arguments = params.get("arguments") or {}
        result = call_memorial_api(name, arguments)
        is_error = isinstance(result, dict) and "error" in result
        return {
            "jsonrpc": "2.0",
            "id": request_id,
            "result": {
                "content": [{"type": "text", "text": json.dumps(result, ensure_ascii=False)}],
                "isError": is_error,
            },
        }
    if request_id is None:
        return None  # notificação: sem resposta
    return {
        "jsonrpc": "2.0",
        "id": request_id,
        "error": {"code": -32601, "message": "Método não suportado"},
    }


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            request = json.loads(line)
        except ValueError:
            continue
        response = handle(request)
        if response is not None:
            sys.stdout.write(json.dumps(response, ensure_ascii=False) + "\n")
            sys.stdout.flush()


if __name__ == "__main__":
    main()
