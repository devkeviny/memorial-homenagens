-- ==============================================================================
-- FIXTURE: tabela legada `public.homenagens` exatamente como em 8011279
-- (specs/004-supabase-schema.sql de 2026-11-26) + linhas de teste, incluindo
-- casos que o R3 NÃO aceita. Usado só pelo harness local (verify_supabase_migration.sh).
-- ==============================================================================
create extension if not exists pgcrypto;

CREATE TABLE IF NOT EXISTS public.homenagens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    nome_falecido TEXT NOT NULL,
    data_nascimento TEXT,
    data_falecimento TEXT,
    cidade_cerimonia TEXT,
    local_cerimonia TEXT,
    horario_cerimonia TEXT,
    mensagem_homenagem TEXT,
    audio_url TEXT,
    artes JSONB DEFAULT '{}'::jsonb,
    status TEXT DEFAULT 'concluido',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('America/Sao_Paulo'::text, now()) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_homenagens_created_at ON public.homenagens (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_homenagens_nome ON public.homenagens (nome_falecido);

ALTER TABLE public.homenagens ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Leitura pública de homenagens" ON public.homenagens FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "Inserção pública de homenagens" ON public.homenagens FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY "Exclusão pública de homenagens" ON public.homenagens FOR DELETE TO anon, authenticated USING (true);

GRANT SELECT, INSERT, DELETE ON public.homenagens TO anon, authenticated;

-- Linhas legadas ---------------------------------------------------------------
insert into public.homenagens (id, nome_falecido, data_nascimento, data_falecimento, cidade_cerimonia,
                               local_cerimonia, horario_cerimonia, mensagem_homenagem, audio_url, artes, status, created_at)
values
  -- r1: caso normal, concluído
  ('11111111-1111-4111-8111-111111111111', 'Maria das Dores', '1945-03-02', '2026-11-20',
   'São Paulo', 'Capela São Judas', '19:00', 'Saudade eterna.', 'artifact://audio/1.mp3',
   '{"feed_3x4":"artifact://artes/1-feed.png","stories_9x16":"artifact://artes/1-stories.png"}'::jsonb,
   'concluido', timestamptz '2026-12-01 12:00:00+00'),
  -- r2: rascunho (estado legítimo)
  ('22222222-2222-4222-8222-222222222222', 'José Antônio', null, null,
   'Campinas', null, null, null, null, '{}'::jsonb,
   'rascunho', timestamptz '2026-12-02 09:30:00+00'),
  -- r3: status desconhecido no R3 -> normalizado para 'concluido'
  ('33333333-3333-4333-8333-333333333333', 'Antônia Souza', null, '2026-11-25',
   'Santos', 'Memorial da Orla', '10:00', 'Luz e paz.', null, '{}'::jsonb,
   'publicado', timestamptz '2026-12-03 15:45:00+00'),
  -- r4: artes com data:URL base64 > 32 KB -> quarentena 'artes_excede_32k'
  ('44444444-4444-4444-8444-444444444444', 'Com Foto Grande', null, null,
   'Sorocaba', null, null, null, null,
   jsonb_build_object('feed_3x4', 'data:image/png;base64,' || repeat('A', 40000)),
   'concluido', timestamptz '2026-12-04 08:00:00+00'),
  -- r5: nome vazio -> quarentena 'nome_falecido_invalido'
  ('55555555-5555-4555-8555-555555555555', '', null, null,
   null, null, null, null, null, '{}'::jsonb,
   'concluido', timestamptz '2026-12-05 08:00:00+00'),
  -- r6: mensagem > 4000 chars -> quarentena 'mensagem_excede_4000'
  ('66666666-6666-4666-8666-666666666666', 'Mensagem Grande', null, null,
   null, null, null, repeat('B', 4500), null, '{}'::jsonb,
   'concluido', timestamptz '2026-12-06 08:00:00+00'),
  -- r7: artes NULL -> coalesce para {} e migra
  ('77777777-7777-4777-8777-777777777777', 'Sem Artes', null, null,
   'Osasco', null, null, 'Texto curto.', null, null,
   'concluido', timestamptz '2026-12-07 08:00:00+00');
