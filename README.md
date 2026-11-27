# Inventário de Gaiolas

PWA mobile-first em português do Brasil para contagem de carros/gaiolas em armazém, com Supabase.

## 1. Configurar o Supabase

1. Crie um projeto em https://supabase.com.
2. No SQL Editor, execute `supabase/schema.sql`.
3. Confirme o bucket privado `inventario-fotos` em Storage.
4. Configure a Site URL do aplicativo em Authentication > URL Configuration.

### Administrador inicial

Em Authentication > Users, clique em **Add user** e crie por exemplo:

- E-mail: `admin@inventario.local`
- Senha: um PIN numérico de 6 dígitos

Copie o UUID criado e execute no SQL Editor:

```sql
insert into public.usuarios (id, nome, matricula, perfil, ativo)
values ('UUID-COPIADO-AQUI', 'Administrador', 'admin', 'admin', true);
```

Depois entre no app com matrícula `admin` e o PIN de 6 dígitos criado.

## 2. Edge Function

Instale e autentique o Supabase CLI:

```bash
npm install -g supabase
supabase login
supabase link --project-ref SEU_PROJECT_REF
supabase secrets set SUPABASE_SERVICE_ROLE_KEY=SUA_SERVICE_ROLE_KEY
supabase functions deploy admin-users --no-verify-jwt
```

A função valida o token e exige perfil administrador antes de criar ou alterar usuários.

## 3. Rodar localmente

Copie `.env.example` para `.env` e preencha:

```env
VITE_SUPABASE_URL=https://SEU-PROJETO.supabase.co
VITE_SUPABASE_ANON_KEY=SUA_CHAVE_ANON_PUBLICA
```

Depois execute:

```bash
npm install
npm run dev
```

## 4. Publicar

```bash
npm run build
npm run preview
```

Publique `dist/` na Vercel, Netlify ou Cloudflare Pages e configure as variáveis `VITE_SUPABASE_URL` e `VITE_SUPABASE_ANON_KEY`. Use HTTPS.

O PWA abre sem internet após a primeira visita. Contagens são guardadas no IndexedDB e sincronizadas na reconexão ou a cada 30 segundos.
