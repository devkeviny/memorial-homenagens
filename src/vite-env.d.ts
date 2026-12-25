/// <reference types="vite/client" />

// Sem variáveis de ambiente do legado Supabase: o front não fala com Supabase
// (o schema/RLS do servidor vive em specs/ e scripts/, fora do bundle).
interface ImportMetaEnv {
  readonly [key: string]: unknown;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
