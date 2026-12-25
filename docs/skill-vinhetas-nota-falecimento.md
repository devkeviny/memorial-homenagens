# Texto da vinheta — padrão "Nota de falecimento"

> **Origem:** skill `skill-vinhetas-nota-falecimento` **v2.0.0**, definida pelo Kevinny
> (25/dez/2026) e repassada pela Sage. O arquivo original
> (`/opt/data/cache/scratch/vinheta-teste/SKILL-MEMORIAL-TEXTO-VINHETA.md`) **não estava
> no disco** quando este repositório foi atualizado; a cópia abaixo reproduz fielmente as
> 8 regras do despacho. Quando o arquivo canônico chegar, comparar e ajustar aqui — e, se
> o texto mudar, subir `NARRATION_VERSION` (ver "Contrato").
>
> **Implementação:** `server/src/narration.ts` (`buildNarrationText`, `idadeNaData`,
> `numeroPorExtenso`, `dataPorExtenso`, `textoFalado`). Reexportada por
> `server/src/types.ts` para os adapters.

## Regras

1. **Abertura:** `Nota de falecimento.`
2. **Comunicação:** `É com profundo pesar que comunicamos o falecimento de {nome completo}, ocorrido em {data do falecimento}.`
   (a data vai por extenso; a cidade entra depois da data, quando informada)
3. **Identificação:** repetir o nome junto da idade, **calculada na data do falecimento**
   (ano a ano, subtraindo 1 se o aniversário ainda não tinha ocorrido), idade **por
   extenso**. A **data de nascimento não é narrada** — só serve para a conta.
   Aos 100 anos: `{nome}, aos cem anos de idade, alcançando um século de vida.`
4. **Cerimônia:** velório e sepultamento com data, hora e local — horários e datas
   falados por extenso (`09h00` → `nove horas`; `16h30` → `dezesseis horas e trinta
   minutos`; `25/11` → `vinte e cinco de novembro`).
5. **Convite padrão:** `Parentes e amigos convidam a todos para participarem deste momento de despedida, prestando suas últimas homenagens.`
6. **Mensagem da família**, se houver (verbatim — não reescrevemos a palavra da família).
7. **Conforto religioso padrão:** `Que Deus, em sua infinita bondade, conceda o descanso eterno e conforte o coração de todos os familiares e amigos.`
8. **Fecho:** `Acabamos de comunicar o falecimento de {nome completo}.`

**Omitir** o bloco cujo dado não foi informado. **Nunca inventar** sobrenome, parentesco,
cidade, capela, causa ou circunstância (skill `solemn-memorial-audio-pipeline` §2).

## Exemplo (todos os campos)

```
Nota de falecimento. É com profundo pesar que comunicamos o falecimento de Antônio Carlos
Ferreira, ocorrido em vinte e cinco de dezembro de dois mil e vinte e seis, em São Paulo/SP.
Antônio Carlos Ferreira, aos setenta e nove anos de idade. O velório será realizado em
Capela da Paz, às nove horas. O sepultamento será em Cemitério Municipal, às dezesseis
horas. "Sua lembrança continuará brilhando." Parentes e amigos convidam a todos para
participarem deste momento de despedida, prestando suas últimas homenagens. Que Deus, em
sua infinita bondade, conceda o descanso eterno e conforte o coração de todos os familiares
e amigos. Acabamos de comunicar o falecimento de Antônio Carlos Ferreira.
```

## Contrato com o recibo

- O texto entra no **corpo assinado** do pedido de geração (`request_sha256` do recibo HMAC),
  então mudar o roteiro muda o pedido assinado.
- `computeDataHash` (que sustenta `data_hash` do card e `confirmation_data_hash`) passa a
  incluir `narration_version`. **`NARRATION_VERSION` atual = 2.** Subir esse número invalida
  cards e confirmações antigos: um card emitido com o texto anterior não pode ser aceito e
  gerar um áudio diferente do que o visitante leu — ele reconfere e confirma de novo.
- `data_version` continua subindo a cada edição de dados (o hash novo já obriga a nova
  confirmação; a versão acompanha o fluxo normal de `PATCH /data`).
- **`apelido`:** o `CardData` não tem esse campo e **não precisa** agora — o padrão usa o
  nome completo na abertura, na identificação e no fecho. Criar `apelido` mexe em card
  (UI/edição), validação, hash e contrato do agente; fica como evolução opcional, com novo
  `NARRATION_VERSION`.
