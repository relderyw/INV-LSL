import { createClient } from 'npm:@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  const authHeader = req.headers.get('Authorization') || ''
  const supabaseUrl = Deno.env.get('SUPABASE_URL')!
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

  const requester = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  })
  const { data: { user }, error: authError } = await requester.auth.getUser()
  if (authError || !user) return new Response(JSON.stringify({ error: 'Não autenticado' }), { status: 401, headers: corsHeaders })

  const admin = createClient(supabaseUrl, serviceKey)
  const { data: profile } = await admin.from('usuarios').select('perfil, ativo').eq('id', user.id).single()
  if (profile?.perfil !== 'admin' || !profile.ativo) {
    return new Response(JSON.stringify({ error: 'Acesso negado' }), { status: 403, headers: corsHeaders })
  }

  const body = await req.json()
  try {
    if (body.action === 'create') {
      if (!/^\d{6}$/.test(body.pin)) throw new Error('O PIN deve ter 6 dígitos.')
      if (!body.matricula?.trim() || !body.nome?.trim()) throw new Error('Preencha nome e matrícula.')
      if (!['coletor', 'admin'].includes(body.perfil)) throw new Error('Perfil inválido.')
      const matricula = body.matricula.trim()
      const email = `${matricula.toLowerCase()}@inventario.local`
      const { data, error } = await admin.auth.admin.createUser({
        email,
        password: body.pin,
        email_confirm: true,
        user_metadata: { matricula, nome: body.nome },
      })
      if (error) throw error
      const { error: profileError } = await admin.from('usuarios').insert({
        id: data.user.id,
        nome: body.nome.trim(),
        matricula,
        perfil: body.perfil,
        ativo: true,
      })
      if (profileError) throw profileError
      return new Response(JSON.stringify({ ok: true }), { headers: corsHeaders })
    }

    if (body.action === 'reset-pin') {
      if (!/^\d{6}$/.test(body.pin)) throw new Error('O PIN deve ter 6 dígitos.')
      const { error } = await admin.auth.admin.updateUserById(body.id, { password: body.pin })
      if (error) throw error
      return new Response(JSON.stringify({ ok: true }), { headers: corsHeaders })
    }

    if (body.action === 'deactivate' || body.action === 'reactivate') {
      const ativo = body.action === 'reactivate'
      const { error } = await admin.from('usuarios').update({ ativo }).eq('id', body.id)
      if (error) throw error
      return new Response(JSON.stringify({ ok: true }), { headers: corsHeaders })
    }

    if (body.action === 'delete') {
      if (body.id === user.id) throw new Error('Não é possível excluir o próprio usuário.')

      const { data: target, error: targetError } = await admin
        .from('usuarios').select('perfil, ativo').eq('id', body.id).maybeSingle()
      if (targetError) throw targetError
      if (!target) throw new Error('Usuário não encontrado.')

      const { data: records, error: recordsError } = await admin
        .from('registros_inventario').select('id').eq('usuario_id', body.id).limit(1)
      if (recordsError) throw recordsError
      if (records?.length) {
        throw new Error('Não é possível excluir este usuário porque ele possui registros de inventário. Desative-o para preservar o histórico.')
      }

      if (target.perfil === 'admin' && target.ativo) {
        const { count, error: adminsError } = await admin
          .from('usuarios').select('id', { count: 'exact', head: true }).eq('perfil', 'admin').eq('ativo', true)
        if (adminsError) throw adminsError
        if ((count || 0) <= 1) throw new Error('Não é possível excluir o último administrador ativo.')
      }

      const { error } = await admin.auth.admin.deleteUser(body.id)
      if (error) throw error
      return new Response(JSON.stringify({ ok: true }), { headers: corsHeaders })
    }

    throw new Error('Ação inválida.')
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return new Response(JSON.stringify({ error: message }), { status: 400, headers: corsHeaders })
  }
})
