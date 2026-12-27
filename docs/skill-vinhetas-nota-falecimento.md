# Texto da vinheta — skill `skill-vinhetas-nota-falecimento` v2.0.0

> **Origem:** skill `skill-vinhetas-nota-falecimento` **v2.0.0**, do Kevinny.
> Ordem dele (25/dez/2026): *"não é pra adequar a skill, é pra deixar seguindo
> quase exatamente ela; o texto da vinheta está muito bem explicado na skill"*.
> O texto da vinheta reproduz o **modelo editorial-base (§6 "Estrutura
> narrativa padrão")**, na ordem e com as fórmulas dela.
>
> **Implementação:** `server/src/narration.ts` — `buildNarrationText`,
> `idadeNaData`, `numeroPorExtenso`, `dataPorExtenso`, `horaPorExtenso`,
> `parseWhen`, `textoFalado`. Reexportada por `server/src/types.ts`.
>
> **Nota de proveniência:** o arquivo copiado em
> `/opt/data/cache/scratch/vinheta-teste/SKILL-MEMORIAL-TEXTO-VINHETA.md` não
> estava no disco; este documento reproduz as 9 fórmulas e as regras recebidas
> no despacho. Quando o arquivo canônico chegar, comparar e ajustar — e subir
> `NARRATION_VERSION` se o texto mudar.

## §6 — Estrutura narrativa padrão (9 blocos, nesta ordem)

| # | Fórmula |
|---|---|
| 1 | `Nota de falecimento.` |
| 2 | `É com profundo pesar que comunicamos o falecimento de {NOME COMPLETO}, conhecido carinhosamente como {APELIDO}, ocorrido {DATA}.` |
| 3 | `{NOME COMPLETO ou NOME + APELIDO} parte aos {IDADE POR EXTENSO} anos de idade, deixando saudades entre familiares e amigos.` |
| 4 | `O velório de {NOME} está sendo realizado/será realizado {LOCAL, ENDEREÇO, BAIRRO, REFERÊNCIA E HORÁRIO}.` |
| 5 | `O sepultamento será realizado {HOJE/AMANHÃ/DAQUI A POUCO/NA DATA}, às {HORÁRIO POR EXTENSO}, no {LOCAL}.` |
| 6 | `Parentes e amigos convidam a todos para participarem deste momento de despedida, prestando suas últimas homenagens.` |
| 7 | `{HOMENAGEM OU VERSÍCULO, SE HOUVER}` |
| 8 | `Que Deus, em sua infinita bondade, conceda o descanso eterno e conforte o coração de todos os familiares e amigos.` |
| 9 | `Acabamos de comunicar o falecimento de {NOME COMPLETO}, {APELIDO, SE ÚTIL}.` |

### Regras da skill que valem junto (§2, §4, §5, §6)

- **Nunca narrar a data de nascimento** — ela só serve para calcular a idade na
  data do falecimento (ano a ano, subtraindo 1 se o aniversário ainda não tinha
  ocorrido). Sem ano em uma das datas, a idade **não** é calculada (nada de chute).
- **Tempos verbais seguem o estado real do evento:** velório no mesmo dia do
  falecimento → `está sendo realizado`; caso contrário → `será realizado`.
  Sepultamento no mesmo dia → `hoje`; se o dado trouxer `hoje`/`amanhã`/`daqui a
  pouco`, o texto usa a expressão relativa; sem isso, data absoluta (`no dia 22
  de dezembro de dois mil e vinte e seis`).
- **Datas relativas só em relação à data de transmissão:** o card não tem esse
  campo; o texto só usa relativo quando ele veio do próprio dado e, fora isso,
  escreve a data absoluta.
- **Bloco sem dado é omitido; nada é inventado** (parentesco, endereço, capela,
  causa, circunstância).
- **`cidade`** entra onde a skill prevê local/localidade: no fim do bloco 2
  (`…, em Belo Horizonte.`). Os locais de velório e sepultamento vêm dos
  próprios campos livres.
- **Datas e horários por extenso** (ver conversores abaixo).

### Conversores (testados em `server/test/narrationText.test.ts`)

| entrada | saída |
|---|---|
| `20/12/2026` | `vinte de dezembro de dois mil e vinte e seis` |
| `21/12` | `vinte e um de dezembro` |
| `9h` | `nove horas da manhã` |
| `8h30` | `oito horas e trinta minutos da manhã` |
| `16h30` | `dezesseis horas e trinta minutos da tarde` |
| `18h` | `dezoito horas da noite` |
| `76` | `setenta e seis` |

Período do dia: `< 12` manhã · `12–17` tarde · `>= 18` noite.

### Campos livres (`velorio`, `sepultamento`, `falecimento`)

O card continua aceitando texto livre. Se o texto tiver **data e/ou hora
reconhecíveis** (`21/12`, `22/12/2026`, `8h`, `9h30`, `18h`, `09h00`, `9:30`,
`hoje`, `amanhã`), o texto sai no formato da skill (local, data e horário, cada
um no seu lugar). Se não for possível reconhecer nada, o campo é narrado **como
foi informado**, só com os números falados por extenso — nada é inventado.

## Exemplo com os dados de teste

Dados: `nome = Maria Aparecida de Souza`, `nascimento = 15/05/1950`,
`falecimento = 20/12/2026`, `cidade = Belo Horizonte`,
`velorio = "Capela do Planalto dia 21/12 das 8h às 18h"`,
`sepultamento = "22/12/2026 às 9h no Cemitério Parque da Paz"`,
`mensagem = "sua doçura fica para sempre em nossos corações"`.

```
Nota de falecimento. É com profundo pesar que comunicamos o falecimento de Maria
Aparecida de Souza, ocorrido em vinte de dezembro de dois mil e vinte e seis, em
Belo Horizonte. Maria Aparecida de Souza parte aos setenta e seis anos de idade,
deixando saudades entre familiares e amigos. O velório de Maria Aparecida de Souza
será realizado na Capela do Planalto, no dia vinte e um de dezembro, das oito horas
da manhã às dezoito horas da noite. O sepultamento será realizado no dia vinte e
dois de dezembro de dois mil e vinte e seis, às nove horas da manhã, no Cemitério
Parque da Paz. Parentes e amigos convidam a todos para participarem deste momento
de despedida, prestando suas últimas homenagens. sua doçura fica para sempre em
nossos corações. Que Deus, em sua infinita bondade, conceda o descanso eterno e
conforte o coração de todos os familiares e amigos. Acabamos de comunicar o
falecimento de Maria Aparecida de Souza.
```

## Decisões de dados (onde o card é menor que a skill)

- **`apelido`** — a skill usa "quando houver". Virou campo **opcional** do
  `CardData` (`apelido?: string`, até 80 caracteres; vazio/ausente = não
  informado), aceito no estado do agente, exibido na edição do card e usado nos
  blocos **2, 3 e 9**. Não é exigido na coleta.
- **Gênero em "conhecido carinhosamente como"** — o card não tem o gênero da
  pessoa (o campo `voz` é a voz da narração, não a do homenageado). O texto usa
  a forma masculina como padrão; quando existir campo de gênero, é trocar uma
  palavra.
- **Data de transmissão** — o card não tem; por isso o relativo só aparece
  quando veio no dado (ver regras acima).
- **Aos 100 anos** — o §6 não traz fórmula própria; o texto segue o bloco 3
  igual para todas as idades (`parte aos cem anos de idade, deixando saudades…`).
  Se o Kevinny quiser o `alcançando um século de vida` da §2 do skill de
  pipeline, é uma linha.

## Contrato com o recibo / `data_version`

- O texto entra no **corpo assinado** do pedido (`request_sha256` do recibo HMAC).
- `computeDataHash` inclui `narration_version` (**atual: 3**). Card e
  `confirmation_data_hash` emitidos com o texto anterior **não valem**: o
  visitante é levado a reconferir (409) em vez de ouvir um áudio diferente do
  que leu.
- **Migração:** na abertura do banco (`SqliteSessionStore.migrateNarrationVersion`),
  sessões com card sobem `data_version` em 1, voltam a `collecting` e perdem
  token/hash/recibo da confirmação antiga. Roda **uma vez** por banco (marco em
  `memorial_meta.narration_version`).
