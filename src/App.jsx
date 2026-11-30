import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { supabase, isConfigured } from './lib/supabase'
import { addPending, getPending, removePending, getCache, putCache } from './lib/offlineDb'
import { resizeImage } from './lib/images'
import './App.css'

const LOCAIS = ['PWT', 'Pátio', 'Doca']

function toEmail(matricula) {
  return `${String(matricula).trim().toLowerCase()}@inventario.local`
}

function formatDateTime(value) {
  if (!value) return ''
  const date = new Date(value)
  return `${date.toLocaleDateString('pt-BR')} ${date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`
}

function toDateTimeLocal(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

function useCarPhotos(carros, online) {
  const [photoMap, setPhotoMap] = useState({})

  useEffect(() => {
    let active = true
    async function loadPhotos() {
      if (!carros.length) return
      const entries = await Promise.all(
        carros.map(async (carro) => {
          if (!carro.foto_url) return [carro.id, '']
          if (/^https?:/.test(carro.foto_url)) return [carro.id, carro.foto_url]
          if (!online || !supabase) return [carro.id, '']
          try {
            const { data } = await supabase.storage.from('inventario-fotos').createSignedUrl(carro.foto_url, 3600)
            return [carro.id, data?.signedUrl || '']
          } catch {
            return [carro.id, '']
          }
        })
      )
      if (active) {
        setPhotoMap((prev) => ({ ...prev, ...Object.fromEntries(entries) }))
      }
    }
    loadPhotos()
    return () => { active = false }
  }, [carros, online])

  return photoMap
}

function CarPlaceholderIcon() {
  return (
    <svg viewBox="0 0 64 40" fill="none" aria-hidden="true" className="car-placeholder-svg">
      <path d="M8 26h48M14 26l4-11a4 4 0 0 1 3.8-2.7h20.4A4 4 0 0 1 46 15l4 11M10 26v5a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2v-1h28v1a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2v-5"
        stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="19" cy="21" r="2" fill="currentColor" />
      <circle cx="45" cy="21" r="2" fill="currentColor" />
    </svg>
  )
}

function App() {
  const [session, setSession] = useState(null)
  const [profile, setProfile] = useState(null)
  const [loading, setLoading] = useState(true)
  const [tab, setTab] = useState('inventario')
  const [online, setOnline] = useState(navigator.onLine)
  const [pendingCount, setPendingCount] = useState(0)
  const [toast, setToast] = useState('')
  const [photoPreview, setPhotoPreview] = useState(null)
  const closePhotoPreview = useCallback(() => setPhotoPreview(null), [])

  useEffect(() => {
    if (!isConfigured()) {
      setLoading(false)
      return
    }
    supabase.auth.getSession().then(({ data }) => setSession(data.session))
    const { data } = supabase.auth.onAuthStateChange((_event, nextSession) => setSession(nextSession))
    return () => data.subscription.unsubscribe()
  }, [])

  useEffect(() => {
    if (!session) {
      setProfile(null)
      setLoading(false)
      return
    }
    async function loadProfile() {
      if (!navigator.onLine) {
        const cached = await getCache('usuarios')
        setProfile(cached.find((item) => item.id === session.user.id && item.ativo) || null)
        setLoading(false)
        return
      }
      const { data, error } = await supabase.from('usuarios').select('*').eq('id', session.user.id).single()
      if (!error && data) {
        await putCache('usuarios', [data])
        setProfile(data.ativo ? data : null)
      } else {
        setProfile(null)
      }
      setLoading(false)
    }
    loadProfile()
  }, [session])

  useEffect(() => {
    const refresh = () => setOnline(navigator.onLine)
    const sync = () => syncPending().finally(refreshPending)
    window.addEventListener('online', refresh)
    window.addEventListener('offline', refresh)
    window.addEventListener('online', sync)
    refreshPending()
    const interval = window.setInterval(sync, 30000)
    return () => {
      window.removeEventListener('online', refresh)
      window.removeEventListener('offline', refresh)
      window.removeEventListener('online', sync)
      window.clearInterval(interval)
    }
  }, [session])

  async function refreshPending() {
    setPendingCount((await getPending()).length)
  }

  async function syncPending() {
    if (!navigator.onLine || !supabase || !(await supabase.auth.getSession()).data.session) return
    const pending = await getPending()
    for (const item of pending) {
      try {
        let fotoUrl = item.foto_ocorrencia_url
        if (item.fotoBlob) {
          const path = `ocorrencias/${item.id}.jpg`
          const { error } = await supabase.storage.from('inventario-fotos').upload(path, item.fotoBlob, {
            contentType: 'image/jpeg', upsert: true,
          })
          if (error) throw error
          fotoUrl = path
        }
        const { error } = await supabase.from('registros_inventario').upsert({
          id: item.id,
          carro_id: item.carro_id,
          usuario_id: item.usuario_id,
          quantidade: item.quantidade,
          local: item.local,
          foto_ocorrencia_url: fotoUrl,
          observacao: item.observacao,
          data_hora: item.data_hora,
        }, { onConflict: 'id', ignoreDuplicates: false })
        if (error) throw error
        await removePending(item.id)
      } catch (error) {
        console.error('Falha ao sincronizar registro', error)
        break
      }
    }
  }

  const notify = useCallback((message) => {
    setToast(message)
    window.setTimeout(() => setToast(''), 2800)
  }, [])

  async function logout() {
    await supabase?.auth.signOut()
  }

  if (!isConfigured()) {
    return <SetupScreen />
  }
  if (loading) return <div className="loader">Carregando...</div>
  if (!session) return <Login onLogin={() => {}} />
  if (!profile) return <InactiveScreen onLogout={logout} />

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-brand">
          <img src="/lsl-logo-white.png" alt="LSL" />
          <div>
            <strong>LSL - INVENTÁRIO</strong>
            <span>{profile.nome}</span>
          </div>
        </div>
        <button className="icon-button" onClick={logout} aria-label="Sair">
          Sair
        </button>
      </header>
      <main>
        {tab === 'inventario' && (
          <Inventario profile={profile} online={online} pendingCount={pendingCount}
            syncPending={syncPending} refreshPending={refreshPending} notify={notify}
            onEnlargePhoto={(src, alt) => setPhotoPreview({ src, alt })} />
        )}
        {tab === 'carros' && profile.perfil === 'admin' && (
          <Carros notify={notify} onEnlargePhoto={(src, alt) => setPhotoPreview({ src, alt })} />
        )}
        {tab === 'locais' && profile.perfil === 'admin' && <Locais notify={notify} />}
        {tab === 'usuarios' && profile.perfil === 'admin' && <Usuarios profile={profile} notify={notify} />}
        {tab === 'consulta' && <Consulta profile={profile} online={online} notify={notify} />}
      </main>
      <nav className="bottom-nav" aria-label="Navegação principal">
        <button className={tab === 'inventario' ? 'active' : ''} onClick={() => setTab('inventario')}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <path d="M8 9h8M8 13h5" />
          </svg>
          <span>Inventário</span>
        </button>
        <button className={tab === 'consulta' ? 'active' : ''} onClick={() => setTab('consulta')}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M4 19h16M7 16V9m5 7V5m5 11v-4" />
          </svg>
          <span>Consulta</span>
        </button>
        {profile.perfil === 'admin' && (
          <>
            <button className={tab === 'carros' ? 'active' : ''} onClick={() => setTab('carros')}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M5 16l2-7a2 2 0 0 1 2-1.4h6a2 2 0 0 1 2 1.4l2 7" />
                <rect x="3" y="15" width="18" height="5" rx="1.5" />
              </svg>
              <span>Carros</span>
            </button>
            <button className={tab === 'locais' ? 'active' : ''} onClick={() => setTab('locais')}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M12 21s-6-5.4-6-10a6 6 0 1 1 12 0c0 4.6-6 10-6 10z" />
                <circle cx="12" cy="11" r="2.2" />
              </svg>
              <span>Locais</span>
            </button>
            <button className={tab === 'usuarios' ? 'active' : ''} onClick={() => setTab('usuarios')}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <circle cx="12" cy="8" r="4" />
                <path d="M4 20c0-3.5 3.6-6 8-6s8 2.5 8 6" />
              </svg>
              <span>Usuários</span>
            </button>
          </>
        )}
      </nav>
      <PhotoViewer photo={photoPreview} onClose={closePhotoPreview} />
      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}

function PhotoViewer({ photo, onClose }) {
  const closeButtonRef = useRef(null)

  useEffect(() => {
    if (!photo) return undefined
    const previousFocus = document.activeElement
    const scrollY = window.scrollY
    const previousBodyStyles = {
      overflow: document.body.style.overflow,
      position: document.body.style.position,
      top: document.body.style.top,
      width: document.body.style.width,
    }
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') onClose()
    }

    document.body.style.position = 'fixed'
    document.body.style.top = `-${scrollY}px`
    document.body.style.width = '100%'
    document.body.style.overflow = 'hidden'
    window.addEventListener('keydown', handleKeyDown)
    closeButtonRef.current?.focus()

    return () => {
      Object.assign(document.body.style, previousBodyStyles)
      window.removeEventListener('keydown', handleKeyDown)
      window.scrollTo(0, scrollY)
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus()
    }
  }, [photo, onClose])

  if (!photo) return null

  return createPortal(
    <div className="photo-lightbox" onClick={(event) => {
      if (event.target === event.currentTarget) onClose()
    }}>
      <div className="photo-lightbox-dialog" role="dialog" aria-modal="true" aria-label="Foto ampliada">
        <button ref={closeButtonRef} type="button" className="photo-lightbox-close"
          onClick={onClose} aria-label="Fechar foto ampliada">
          ×
        </button>
        <img src={photo.src} alt={photo.alt} />
      </div>
    </div>,
    document.body,
  )
}

function SetupScreen() {
  return (
    <div className="setup-screen">
      <div className="card setup-card">
        <h1>Configuração necessária</h1>
        <p>Defina <code>VITE_SUPABASE_URL</code> e <code>VITE_SUPABASE_ANON_KEY</code> no arquivo <code>.env</code>.</p>
      </div>
    </div>
  )
}

function Login() {
  const [matricula, setMatricula] = useState('')
  const [pin, setPin] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    const { error: authError } = await supabase.auth.signInWithPassword({
      email: toEmail(matricula),
      password: pin,
    })
    if (authError) setError('Usuário ou PIN inválidos.')
    setBusy(false)
  }

  return (
    <div className="login-screen">
      <div className="auth-shell">
        <div className="login-brand-logo">
          <img src="/lsl-logo-white.png" alt="LSL Transportes" />
        </div>
        <div className="login-brand-copy">
          <span>LSL TRANSPORTES</span>
          <h1>LSL - INVENTÁRIO</h1>
        </div>
        <form className="card login-card" onSubmit={submit}>
          <div className="login-form-heading">
            <span>Acesso ao sistema</span>
            <h2>Entrar</h2>
            <p>Entre com seu usuário e PIN para continuar.</p>
          </div>
          <label>Usuário
            <input value={matricula} onChange={(e) => setMatricula(e.target.value)}
              autoCapitalize="none" autoComplete="username" required />
          </label>
          <label>PIN de 6 dígitos
            <input value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
              inputMode="numeric" type="password" autoComplete="current-password"
              pattern="[0-9]{6}" minLength="6" maxLength="6" required />
          </label>
          {error && <p className="form-error">{error}</p>}
          <button className="primary" disabled={busy}>{busy ? 'Entrando...' : 'Entrar'}</button>
        </form>
      </div>
    </div>
  )
}

function InactiveScreen({ onLogout }) {
  return (
    <div className="login-screen">
      <div className="card setup-card">
        <h1>Usuário desativado</h1>
        <p>Procure um administrador para reativar seu acesso.</p>
        <button className="secondary" onClick={onLogout}>Sair</button>
      </div>
    </div>
  )
}

const INITIAL_MANUTENCAO = {
  soldaDanificada: false,
  rodizioTravado: false,
  rodizioQtd: 1,
  semProtecaoPlastica: false,
  semPintura: false,
  outros: false,
  outrosTexto: '',
}

function buildObservacao(manutencao, observacaoLivre) {
  const itens = []
  if (manutencao.soldaDanificada) itens.push('Solda danificada')
  if (manutencao.rodizioTravado) itens.push(`Rodízio travado (${manutencao.rodizioQtd} de 4)`)
  if (manutencao.semProtecaoPlastica) itens.push('Sem proteção plástica')
  if (manutencao.semPintura) itens.push('Sem pintura')
  if (manutencao.outros) {
    const detalhe = manutencao.outrosTexto.trim()
    itens.push(detalhe ? `Outros (${detalhe})` : 'Outros')
  }
  const partes = []
  if (itens.length) partes.push(`Manutenção: ${itens.join('; ')}`)
  if (observacaoLivre.trim()) partes.push(observacaoLivre.trim())
  return partes.join(' | ') || null
}

function Inventario({ profile, online, pendingCount, syncPending, refreshPending, notify, onEnlargePhoto }) {
  const [carros, setCarros] = useState([])
  const [locais, setLocais] = useState(LOCAIS)
  const [loadingCarros, setLoadingCarros] = useState(true)
  const [carroId, setCarroId] = useState('')
  const [local, setLocal] = useState('PWT')
  const [count, setCount] = useState(0)
  const [savedTotal, setSavedTotal] = useState(0)
  const [clock, setClock] = useState(new Date())
  const [fotoOcorrencia, setFotoOcorrencia] = useState(null)
  const [observacao, setObservacao] = useState('')
  const [manutencao, setManutencao] = useState(INITIAL_MANUTENCAO)
  const [activeSlide, setActiveSlide] = useState(0)
  const [carSearch, setCarSearch] = useState('')
  const fileInput = useRef(null)
  const carouselRef = useRef(null)

  const photoMap = useCarPhotos(carros, online)
  const searchTerm = carSearch.trim().toLocaleLowerCase('pt-BR')
  const filteredCarros = carros.filter((item) =>
    item.nome.toLocaleLowerCase('pt-BR').includes(searchTerm)
    || (item.modelo || '').toLocaleLowerCase('pt-BR').includes(searchTerm)
  )

  useEffect(() => {
    const timer = window.setInterval(() => setClock(new Date()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    async function load() {
      const cached = await getCache('carros')
      if (cached.length) {
        setCarros(cached)
        setLoadingCarros(false)
      }
      if (!online) {
        setLoadingCarros(false)
        return
      }
      const { data } = await supabase.from('carros').select('*').eq('ativo', true).order('nome')
      if (data) {
        setCarros(data)
        await putCache('carros', data)
      }
      setLoadingCarros(false)

      const cachedLocais = await getCache('locais')
      if (cachedLocais.length) {
        const nomes = cachedLocais.filter((item) => item.ativo !== false).map((item) => item.nome)
        if (nomes.length) setLocais(nomes)
      }
      if (online) {
        const { data: locaisData, error: locaisErr } = await supabase.from('locais').select('*').eq('ativo', true).order('nome')
        if (!locaisErr && locaisData?.length) {
          const nomes = locaisData.map((item) => item.nome)
          setLocais(nomes)
          setLocal((prev) => (nomes.includes(prev) ? prev : nomes[0]))
          await putCache('locais', locaisData)
        }
      }
    }
    load()
  }, [online])

  const loadSavedTotal = useCallback(async () => {
    if (!carroId) return
    const pending = await getPending()
    const offlineTotal = pending.filter((item) => item.carro_id === carroId).reduce((sum, item) => sum + item.quantidade, 0)
    if (!online) {
      setSavedTotal(offlineTotal)
      return
    }
    const { data, error } = await supabase.from('registros_inventario').select('quantidade').eq('carro_id', carroId)
    if (error) {
      console.error('Falha ao atualizar total do inventário', error)
      return
    }
    setSavedTotal((data || []).reduce((sum, item) => sum + item.quantidade, 0) + offlineTotal)
  }, [carroId, online])

  useEffect(() => {
    if (!carroId) {
      setSavedTotal(0)
      return
    }
    loadSavedTotal()
  }, [carroId, online, pendingCount, loadSavedTotal])

  useEffect(() => {
    if (!carroId || !online || !supabase) return

    const channel = supabase
      .channel(`inventario-${carroId}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'registros_inventario',
        filter: `carro_id=eq.${carroId}`,
      }, () => { loadSavedTotal() })
      .subscribe((status, error) => {
        if (status === 'SUBSCRIBED') loadSavedTotal()
        else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          console.error('Falha na atualização em tempo real do inventário', error || status)
        }
      })

    const refreshVisible = () => {
      if (document.visibilityState === 'visible') loadSavedTotal()
    }
    window.addEventListener('focus', loadSavedTotal)
    document.addEventListener('visibilitychange', refreshVisible)

    return () => {
      window.removeEventListener('focus', loadSavedTotal)
      document.removeEventListener('visibilitychange', refreshVisible)
      supabase.removeChannel(channel)
    }
  }, [carroId, online, loadSavedTotal])

  const carro = carros.find((item) => item.id === carroId)

  function selectCar(id) {
    setCarroId(id)
    setCount(0)
    setFotoOcorrencia(null)
    setObservacao('')
    setManutencao(INITIAL_MANUTENCAO)
  }

  function scrollToSlide(index) {
    const track = carouselRef.current
    if (!track || !filteredCarros.length) return
    const clamped = Math.max(0, Math.min(index, filteredCarros.length - 1))
    const card = track.children[clamped]
    if (card) {
      const trackRect = track.getBoundingClientRect()
      const cardRect = card.getBoundingClientRect()
      const centeredLeft = track.scrollLeft + cardRect.left - trackRect.left
        - (track.clientWidth - card.clientWidth) / 2
      const maxScroll = track.scrollWidth - track.clientWidth
      track.scrollTo({
        left: Math.max(0, Math.min(centeredLeft, maxScroll)),
        behavior: 'smooth',
      })
      setActiveSlide(clamped)
    }
  }

  function handleCarouselScroll() {
    const track = carouselRef.current
    if (!track || !track.children.length) return
    const trackRect = track.getBoundingClientRect()
    const trackCenter = trackRect.left + track.clientWidth / 2
    let closestIndex = 0
    let closestDistance = Infinity
    Array.from(track.children).forEach((child, idx) => {
      const childCenter = child.getBoundingClientRect().left + child.clientWidth / 2
      const distance = Math.abs(trackCenter - childCenter)
      if (distance < closestDistance) {
        closestDistance = distance
        closestIndex = idx
      }
    })
    setActiveSlide(closestIndex)
  }

  function selectQuantity(value) {
    const next = Math.max(0, Math.floor(Number(value) || 0))
    setCount(next)
  }

  async function save() {
    if (!carro) return notify('Selecione um carro.')
    if (count < 1) return notify('A quantidade precisa ser maior que zero.')
    const pending = {
      id: crypto.randomUUID(),
      carro_id: carro.id,
      usuario_id: profile.id,
      quantidade: count,
      local,
      observacao: buildObservacao(manutencao, observacao),
      data_hora: new Date().toISOString(),
      foto_ocorrencia_url: null,
    }
    if (fotoOcorrencia) pending.fotoBlob = await resizeImage(fotoOcorrencia)
    await addPending(pending)
    setCount(0)
    setFotoOcorrencia(null)
    setObservacao('')
    setManutencao(INITIAL_MANUTENCAO)
    await refreshPending()
    notify(navigator.onLine ? 'Contagem salva. Enviando...' : 'Contagem salva no aparelho.')
    if (navigator.onLine) syncPending().finally(refreshPending)
  }

  const carPhoto = carro ? photoMap[carro.id] : ''

  return (
    <section className="screen inventario-screen">
      <div className={`network-status ${online ? 'online' : 'offline'}`}>
        <span className="status-dot" aria-hidden="true" />
        {online ? 'Online' : 'Offline'}{pendingCount > 0 ? ` • ${pendingCount} registro(s) pendente(s)` : ''}
      </div>

      {!carro ? (
        <div className="carousel-section">
          <div className="carousel-header">
            <div>
              <h1>Tipos de Carros</h1>
              <p>Toque na foto para ampliar ou inicie o inventário no botão</p>
            </div>
            {carros.length > 0 && (
              <span className="car-count-badge">
                {filteredCarros.length}{searchTerm ? ` de ${carros.length}` : ''} {carros.length === 1 ? 'tipo' : 'tipos'}
              </span>
            )}
          </div>

          {carros.length > 0 && (
            <label className="car-search">
              Pesquisar carro ou modelo
              <input type="search" value={carSearch}
                onChange={(event) => {
                  setCarSearch(event.target.value)
                  setActiveSlide(0)
                  if (carouselRef.current) carouselRef.current.scrollLeft = 0
                }}
                placeholder="Digite o nome do carro ou modelo" />
            </label>
          )}

          {loadingCarros ? (
            <div className="card empty-carousel">Carregando tipos de carros...</div>
          ) : carros.length === 0 ? (
            <div className="card empty-carousel">
              <CarPlaceholderIcon />
              <strong>Nenhum carro ativo encontrado</strong>
              <span>Cadastre ou ative um tipo de carro na aba Carros.</span>
            </div>
          ) : filteredCarros.length === 0 ? (
            <div className="card empty-carousel">
              <CarPlaceholderIcon />
              <strong>Nenhum carro encontrado</strong>
              <span>Tente outro nome para pesquisar.</span>
            </div>
          ) : (
            <>
              <div className="carousel-wrapper">
                {filteredCarros.length > 1 && (
                  <button type="button" className="carousel-arrow prev"
                    onClick={() => scrollToSlide(activeSlide - 1)}
                    disabled={activeSlide === 0}
                    aria-label="Carro anterior">
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="m15 18-6-6 6-6" />
                    </svg>
                  </button>
                )}

                <div ref={carouselRef} className="carousel-track" onScroll={handleCarouselScroll}
                  role="region" aria-label="Carrossel de tipos de carros">
                  {filteredCarros.map((item) => {
                    const thumb = photoMap[item.id]
                    return (
                      <article key={item.id} className="card car-slide-card">
                        <div className="car-slide-media">
                          {thumb ? (
                            <img src={thumb} alt={`Foto de ${item.nome}`} loading="lazy" />
                          ) : (
                            <div className="car-slide-placeholder">
                              <CarPlaceholderIcon />
                              <span>Sem foto</span>
                            </div>
                          )}
                          <div className="car-slide-overlay">
                            <span>Foto do carro</span>
                          </div>
                        </div>
                        <div className="car-slide-body">
                          <h2>{item.nome}</h2>
                          {item.modelo && <p className="car-slide-model">Modelo: {item.modelo}</p>}
                          <p className="car-slide-dims">
                            {item.comprimento ?? '--'} × {item.largura ?? '--'} × {item.altura ?? '--'} m
                          </p>
                          <div className="car-slide-actions">
                            <button type="button" className="car-slide-zoom"
                              onClick={() => onEnlargePhoto(thumb, `Foto de ${item.nome}`)}
                              disabled={!thumb}>
                              1. Ampliar a foto
                            </button>
                            <button type="button" className="car-slide-cta"
                            onClick={() => selectCar(item.id)}>
                              2. Inventário
                            </button>
                          </div>
                        </div>
                      </article>
                    )
                  })}
                </div>

                {filteredCarros.length > 1 && (
                  <button type="button" className="carousel-arrow next"
                    onClick={() => scrollToSlide(activeSlide + 1)}
                    disabled={activeSlide >= filteredCarros.length - 1}
                    aria-label="Próximo carro">
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="m15 18-6-6 6-6" />
                    </svg>
                  </button>
                )}
              </div>

              {filteredCarros.length > 1 && (
                <div className="carousel-controls">
                  <div className="carousel-dots" role="tablist" aria-label="Selecionar slide">
                    {filteredCarros.map((item, index) => (
                      <button key={item.id} type="button"
                        className={`carousel-dot ${index === activeSlide ? 'active' : ''}`}
                        onClick={() => scrollToSlide(index)}
                        aria-label={`Ver ${item.nome}`} />
                    ))}
                  </div>
                  <div className="carousel-pills">
                    {filteredCarros.map((item, index) => (
                      <button key={item.id} type="button"
                        className={`car-pill ${index === activeSlide ? 'active' : ''}`}
                        onClick={() => selectCar(item.id)}>
                        {item.nome}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      ) : (
        <>
          <div className="inventory-topbar">
            <button type="button" className="secondary back-button" onClick={() => selectCar('')}>
              ← Voltar aos carros
            </button>
          </div>
          <article className="card inventory-card">
            <div className="car-header">
              {carPhoto ? (
                <button type="button" className="car-header-photo photo-zoom-trigger"
                  onClick={() => onEnlargePhoto(carPhoto, `Foto de ${carro.nome}`)}
                  aria-label={`Ampliar foto de ${carro.nome}`}>
                  <img src={carPhoto} alt="" />
                </button>
              ) : (
                <div className="photo-placeholder">
                  <CarPlaceholderIcon />
                </div>
              )}
              <div>
                <h1>{carro.nome}</h1>
                {carro.modelo && <p className="inventory-car-model">Modelo: {carro.modelo}</p>}
                <span className="capacity">
                  {carro.comprimento ?? '--'} × {carro.largura ?? '--'} × {carro.altura ?? '--'} m
                </span>
              </div>
            </div>
            <div className="info-grid">
              <div><span>RESP</span><strong>{profile.nome}</strong></div>
              <div><span>DATA</span><strong>{clock.toLocaleDateString('pt-BR')}</strong></div>
              <div><span>HORA</span><strong>{clock.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</strong></div>
              <label><span>LOCAL</span>
                <select value={local} onChange={(event) => setLocal(event.target.value)}>
                  {locais.map((item) => <option key={item}>{item}</option>)}
                </select>
              </label>
            </div>
            <div className="measures">
              <div><span>C</span><strong>{carro.comprimento ?? '--'} m</strong></div>
              <div><span>L</span><strong>{carro.largura ?? '--'} m</strong></div>
              <div><span>A</span><strong>{carro.altura ?? '--'} m</strong></div>
            </div>
            <div className="count-panel">
              <span>CARROS ENCONTRADOS</span>
              <div className="count-stepper">
                <button type="button" className="secondary stepper-btn"
                  disabled={count <= 0} onClick={() => selectQuantity(count - 1)}
                  aria-label="Diminuir quantidade">
                  −
                </button>
                <input type="number" min="0" inputMode="numeric" className="count-input"
                  value={count === 0 ? '' : count} placeholder="0"
                  onChange={(e) => selectQuantity(e.target.value)}
                  aria-label="Quantidade de carros encontrados" />
                <button type="button" className="secondary stepper-btn"
                  onClick={() => selectQuantity(count + 1)}
                  aria-label="Aumentar quantidade">
                  +
                </button>
              </div>
              <small>salvo anteriormente: {savedTotal}</small>
            </div>
            <div className="maintenance-box">
              <div className="maintenance-header">
                <strong>Precisa de manutenção:</strong>
                <span>Marque se houver avarias</span>
              </div>
              <div className="maintenance-list">
                <label className={`check-card ${manutencao.soldaDanificada ? 'checked' : ''}`}>
                  <input type="checkbox" checked={manutencao.soldaDanificada}
                    onChange={(e) => setManutencao((m) => ({ ...m, soldaDanificada: e.target.checked }))} />
                  <span>Solda danificada</span>
                </label>

                <div className={`check-card check-card-rodizio ${manutencao.rodizioTravado ? 'checked' : ''}`}>
                  <label className="check-card-main">
                    <input type="checkbox" checked={manutencao.rodizioTravado}
                      onChange={(e) => setManutencao((m) => ({ ...m, rodizioTravado: e.target.checked }))} />
                    <span>Rodízio travado ({manutencao.rodizioTravado ? `${manutencao.rodizioQtd} de 4` : '1 a 4'})</span>
                  </label>
                  {manutencao.rodizioTravado && (
                    <div className="rodizio-selector" role="group" aria-label="Quantidade de rodízios travados">
                      {[1, 2, 3, 4].map((num) => (
                        <button key={num} type="button"
                          className={`rodizio-btn ${manutencao.rodizioQtd === num ? 'active' : ''}`}
                          onClick={() => setManutencao((m) => ({ ...m, rodizioQtd: num }))}>
                          {num}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <label className={`check-card ${manutencao.semProtecaoPlastica ? 'checked' : ''}`}>
                  <input type="checkbox" checked={manutencao.semProtecaoPlastica}
                    onChange={(e) => setManutencao((m) => ({ ...m, semProtecaoPlastica: e.target.checked }))} />
                  <span>Sem proteção plástica</span>
                </label>

                <label className={`check-card ${manutencao.semPintura ? 'checked' : ''}`}>
                  <input type="checkbox" checked={manutencao.semPintura}
                    onChange={(e) => setManutencao((m) => ({ ...m, semPintura: e.target.checked }))} />
                  <span>Sem pintura</span>
                </label>

                <div className={`check-card check-card-outros ${manutencao.outros ? 'checked' : ''}`}>
                  <label className="check-card-main">
                    <input type="checkbox" checked={manutencao.outros}
                      onChange={(e) => setManutencao((m) => ({ ...m, outros: e.target.checked }))} />
                    <span>Outros</span>
                  </label>
                  {manutencao.outros && (
                    <input type="text" className="outros-input" placeholder="Especifique o problema..."
                      value={manutencao.outrosTexto}
                      onChange={(e) => setManutencao((m) => ({ ...m, outrosTexto: e.target.value }))} />
                  )}
                </div>
              </div>
            </div>
            <button className="primary save-button" disabled={!count} onClick={save}>Salvar contagem</button>
            <div className="occurrence">
              <button type="button" className="text-button" onClick={() => fileInput.current?.click()}>
                {fotoOcorrencia ? 'Foto anexada ✓' : 'Anexar foto de ocorrência (opcional)'}
              </button>
              <input ref={fileInput} type="file" accept="image/*" capture="environment" hidden
                onChange={(event) => setFotoOcorrencia(event.target.files?.[0] || null)} />
              <textarea rows="2" placeholder="Observação opcional"
                value={observacao} onChange={(event) => setObservacao(event.target.value)} />
            </div>
          </article>
        </>
      )}
    </section>
  )
}

function Carros({ notify, onEnlargePhoto }) {
  const [items, setItems] = useState([])
  const [form, setForm] = useState({ nome: '', modelo: '', comprimento: '', largura: '', altura: '' })
  const [foto, setFoto] = useState(null)
  const [fotoPreview, setFotoPreview] = useState('')
  const [editing, setEditing] = useState(null)
  const [busy, setBusy] = useState(false)
  const [deletingId, setDeletingId] = useState(null)
  const fotoInputRef = useRef(null)
  const photoMap = useCarPhotos(items, navigator.onLine)

  async function load() {
    const { data, error } = await supabase.from('carros').select('*').order('nome')
    if (!error) setItems(data || [])
  }
  useEffect(() => { load() }, [])

  function handleFileChange(event) {
    const file = event.target.files?.[0] || null
    setFoto(file)
    if (fotoPreview) URL.revokeObjectURL(fotoPreview)
    setFotoPreview(file ? URL.createObjectURL(file) : '')
  }

  function resetForm() {
    setEditing(null)
    setFoto(null)
    if (fotoPreview) URL.revokeObjectURL(fotoPreview)
    setFotoPreview('')
    setForm({ nome: '', modelo: '', comprimento: '', largura: '', altura: '' })
    if (fotoInputRef.current) fotoInputRef.current.value = ''
  }

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    let fotoUrl = editing?.foto_url || null
    try {
      if (foto) {
        const blob = await resizeImage(foto)
        const path = `carros/${crypto.randomUUID()}.jpg`
        const { error } = await supabase.storage.from('inventario-fotos').upload(path, blob, { contentType: 'image/jpeg', upsert: false })
        if (error) throw error
        fotoUrl = path
      }
      const payload = {
        nome: form.nome,
        modelo: form.modelo.trim() || null,
        foto_url: fotoUrl,
        comprimento: form.comprimento ? Number(form.comprimento) : null,
        largura: form.largura ? Number(form.largura) : null,
        altura: form.altura ? Number(form.altura) : null,
        capacidade: editing?.capacidade || 1,
      }
      const query = editing
        ? supabase.from('carros').update(payload).eq('id', editing.id)
        : supabase.from('carros').insert(payload)
      const { error } = await query
      if (error) throw error
      notify(editing ? 'Carro atualizado.' : 'Carro cadastrado.')
      resetForm()
      await load()
    } catch (error) {
      notify(error.message || 'Não foi possível salvar o carro.')
    } finally {
      setBusy(false)
    }
  }

  function edit(item) {
    setEditing(item)
    setFoto(null)
    if (fotoPreview) URL.revokeObjectURL(fotoPreview)
    setFotoPreview('')
    setForm({
      nome: item.nome,
      modelo: item.modelo ?? '',
      comprimento: item.comprimento ?? '',
      largura: item.largura ?? '',
      altura: item.altura ?? '',
    })
  }

  async function toggle(item) {
    const { error } = await supabase.from('carros').update({ ativo: !item.ativo }).eq('id', item.id)
    if (error) notify('Não foi possível alterar o carro.')
    else { notify(item.ativo ? 'Carro desativado.' : 'Carro reativado.'); load() }
  }

  async function remove(item) {
    if (!window.confirm(`Excluir permanentemente o carro "${item.nome}"? Esta ação não pode ser desfeita.`)) return
    setDeletingId(item.id)
    try {
      const { data: records, error: recordsError } = await supabase
        .from('registros_inventario').select('id').eq('carro_id', item.id).limit(1)
      if (recordsError) throw recordsError
      if (records?.length) {
        notify('Não é possível excluir este carro porque há registros de inventário associados. Desative-o para preservar o histórico.')
        return
      }

      const { error } = await supabase.from('carros').delete().eq('id', item.id)
      if (error) {
        if (error.code === '23503') {
          notify('Não é possível excluir este carro porque há registros de inventário associados. Desative-o para preservar o histórico.')
          return
        }
        throw error
      }
      if (editing?.id === item.id) resetForm()
      notify('Carro excluído.')
      await load()
    } catch (error) {
      notify(error.message || 'Não foi possível excluir o carro.')
    } finally {
      setDeletingId(null)
    }
  }

  const currentPreview = fotoPreview || (editing ? photoMap[editing.id] : '')

  return (
    <section className="screen">
      <div className="screen-header">
        <div>
          <h1>Carros</h1>
          <p>Gerencie os tipos de veículos e suas fotos</p>
        </div>
        <span className="car-count-badge">{items.length} {items.length === 1 ? 'cadastrado' : 'cadastrados'}</span>
      </div>

      <form className="card form-card" onSubmit={submit}>
        <div className="form-card-head">
          <h2>{editing ? 'Editar carro' : 'Novo carro'}</h2>
          {editing && <span className="editing-pill">Editando: {editing.nome}</span>}
        </div>
        <label>Nome / tipo
          <input placeholder="Ex.: Carro Gaiola" value={form.nome}
            onChange={(e) => setForm({ ...form, nome: e.target.value })} required />
        </label>
        <label>Modelo (opcional)
          <input placeholder="Ex.: Accelo 1016" value={form.modelo}
            onChange={(e) => setForm({ ...form, modelo: e.target.value })} />
        </label>
        <div className="field">
          <span>Foto do carro (câmera ou galeria)</span>
          <input ref={fotoInputRef} type="file" accept="image/*" capture="environment" hidden
            onChange={handleFileChange} />
          <button type="button" className="file-dropzone" onClick={() => fotoInputRef.current?.click()}>
            {currentPreview ? (
              <img src={currentPreview} alt="Pré-visualização do carro" className="file-preview-thumb" />
            ) : (
              <div className="file-dropzone-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <path d="M4 7h3l2-2h6l2 2h3a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2z" />
                  <circle cx="12" cy="13" r="3.5" />
                </svg>
              </div>
            )}
            <div className="file-dropzone-text">
              <strong>{foto ? foto.name : currentPreview ? 'Alterar foto do veículo' : 'Selecionar ou tirar foto'}</strong>
              <span>Toque para abrir a câmera ou galeria</span>
            </div>
          </button>
        </div>
        <div className="three-fields">
          <label>Comprimento (m)<input type="number" step="0.01" placeholder="0,00" value={form.comprimento}
            onChange={(e) => setForm({ ...form, comprimento: e.target.value })} /></label>
          <label>Largura (m)<input type="number" step="0.01" placeholder="0,00" value={form.largura}
            onChange={(e) => setForm({ ...form, largura: e.target.value })} /></label>
          <label>Altura (m)<input type="number" step="0.01" placeholder="0,00" value={form.altura}
            onChange={(e) => setForm({ ...form, altura: e.target.value })} /></label>
        </div>
        <div className="form-actions">
          {editing && <button type="button" className="secondary" onClick={resetForm}>Cancelar</button>}
          <button className="primary" disabled={busy}>
            {busy ? 'Salvando...' : editing ? 'Salvar alterações' : 'Cadastrar carro'}
          </button>
        </div>
      </form>

      <div className="list">
        {items.map((item) => {
          const thumb = photoMap[item.id]
          return (
            <article className={`card list-item car-list-item ${!item.ativo ? 'inactive-item' : ''}`} key={item.id}>
              {thumb ? (
                <button type="button" className="car-list-thumb photo-zoom-trigger"
                  onClick={() => onEnlargePhoto(thumb, `Foto de ${item.nome}`)}
                  aria-label={`Ampliar foto de ${item.nome}`}>
                  <img src={thumb} alt="" loading="lazy" />
                </button>
              ) : (
                <div className="car-list-thumb"><CarPlaceholderIcon /></div>
              )}
              <div className="car-list-info">
                <div className="car-list-title">
                  <strong>{item.nome}</strong>
                  <span className={`status-pill ${item.ativo ? 'active' : 'inactive'}`}>
                    {item.ativo ? 'Ativo' : 'Inativo'}
                  </span>
                </div>
                {item.modelo && <small>Modelo: {item.modelo}</small>}
                <small>{item.comprimento ?? '--'} × {item.largura ?? '--'} × {item.altura ?? '--'} m</small>
              </div>
              <div className="item-actions">
                <button type="button" className="secondary" onClick={() => edit(item)}>Editar</button>
                <button type="button" className={item.ativo ? 'danger' : 'success'} onClick={() => toggle(item)}>
                  {item.ativo ? 'Desativar' : 'Reativar'}
                </button>
                <button type="button" className="danger" onClick={() => remove(item)}
                  disabled={deletingId === item.id}>
                  {deletingId === item.id ? 'Excluindo...' : 'Excluir'}
                </button>
              </div>
            </article>
          )
        })}
      </div>
    </section>
  )
}

function Usuarios({ profile, notify }) {
  const [items, setItems] = useState([])
  const [form, setForm] = useState({ nome: '', matricula: '', pin: '', perfil: 'coletor' })
  const [busy, setBusy] = useState(false)
  const activeAdminCount = items.filter((item) => item.perfil === 'admin' && item.ativo).length

  async function load() {
    const { data, error } = await supabase.from('usuarios').select('*').order('nome')
    if (!error) setItems(data || [])
  }
  useEffect(() => { load() }, [])

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    const { error } = await supabase.functions.invoke('admin-users', {
      body: { action: 'create', ...form },
    })
    if (error) notify(error.message || 'Não foi possível cadastrar o usuário.')
    else {
      notify('Usuário cadastrado.')
      setForm({ nome: '', matricula: '', pin: '', perfil: 'coletor' })
      load()
    }
    setBusy(false)
  }

  async function action(id, action, extra = {}) {
    const { error } = await supabase.functions.invoke('admin-users', { body: { action, id, ...extra } })
    if (error) notify(error.message || 'Não foi possível concluir a ação.')
    else { notify(action === 'delete' ? 'Usuário excluído.' : 'Usuário atualizado.'); load() }
  }

  async function remove(item) {
    if (!window.confirm(`Excluir permanentemente o usuário "${item.nome}"? Esta ação não pode ser desfeita.`)) return
    const { data: records, error } = await supabase
      .from('registros_inventario').select('id').eq('usuario_id', item.id).limit(1)
    if (error) {
      notify(error.message || 'Não foi possível verificar os registros do usuário.')
      return
    }
    if (records?.length) {
      notify('Não é possível excluir este usuário porque ele possui registros de inventário. Desative-o para preservar o histórico.')
      return
    }
    await action(item.id, 'delete')
  }

  return (
    <section className="screen">
      <h1>Usuários</h1>
      <form className="card form-card" onSubmit={submit}>
        <h2>Novo usuário</h2>
        <label>Nome completo<input value={form.nome} onChange={(e) => setForm({ ...form, nome: e.target.value })} required /></label>
        <label>Matrícula<input value={form.matricula} onChange={(e) => setForm({ ...form, matricula: e.target.value })} required /></label>
        <label>PIN de 6 dígitos<input type="password" inputMode="numeric" pattern="[0-9]{6}" minLength="6" maxLength="6"
          value={form.pin} onChange={(e) => setForm({ ...form, pin: e.target.value.replace(/\D/g, '').slice(0, 6) })} required /></label>
        <label>Perfil<select value={form.perfil} onChange={(e) => setForm({ ...form, perfil: e.target.value })}>
          <option value="coletor">Coletor</option><option value="admin">Administrador</option>
        </select></label>
        <button className="primary" disabled={busy}>{busy ? 'Cadastrando...' : 'Cadastrar usuário'}</button>
      </form>
      <div className="list">
        {items.map((item) => (
          <article className="card list-item user-item" key={item.id}>
            <div className="avatar">{item.nome.trim().charAt(0).toUpperCase()}</div>
            <div className="user-info"><strong>{item.nome}</strong><small>Matrícula {item.matricula} • {item.perfil === 'admin' ? 'Administrador' : 'Coletor'} • {item.ativo ? 'Ativo' : 'Inativo'}</small></div>
            <div className="item-actions">
              <button className="secondary" onClick={() => {
                const pin = window.prompt('Novo PIN de 6 dígitos:')
                if (/^\d{6}$/.test(pin || '')) action(item.id, 'reset-pin', { pin })
                else if (pin !== null) notify('O PIN deve ter 6 dígitos.')
              }}>Redefinir PIN</button>
              <button className={item.ativo ? 'danger' : 'success'} onClick={() => action(item.id, item.ativo ? 'deactivate' : 'reactivate')}>
                {item.ativo ? 'Desativar' : 'Reativar'}
              </button>
              <button className="danger" onClick={() => remove(item)}
                disabled={item.id === profile.id || (item.perfil === 'admin' && item.ativo && activeAdminCount <= 1)}
                title={item.id === profile.id
                  ? 'Não é possível excluir o próprio usuário'
                  : item.perfil === 'admin' && item.ativo && activeAdminCount <= 1
                    ? 'Não é possível excluir o último administrador ativo'
                    : undefined}>
                Excluir
              </button>
            </div>
          </article>
        ))}
      </div>
    </section>
  )
}

function Locais({ notify }) {
  const [items, setItems] = useState([])
  const [nome, setNome] = useState('')
  const [editing, setEditing] = useState(null)
  const [busy, setBusy] = useState(false)
  const [deletingId, setDeletingId] = useState(null)

  async function load() {
    const { data, error } = await supabase.from('locais').select('*').order('nome')
    if (error) {
      notify('Execute o SQL da tabela "locais" no Supabase para gerenciar locais.')
      return
    }
    setItems(data || [])
    await putCache('locais', data || [])
  }
  useEffect(() => { load() }, [])

  function resetForm() {
    setEditing(null)
    setNome('')
  }

  async function submit(event) {
    event.preventDefault()
    const clean = nome.trim()
    if (!clean) return
    setBusy(true)
    try {
      const query = editing
        ? supabase.from('locais').update({ nome: clean }).eq('id', editing.id)
        : supabase.from('locais').insert({ nome: clean })
      const { error } = await query
      if (error) throw error
      notify(editing ? 'Local atualizado.' : 'Local cadastrado.')
      resetForm()
      await load()
    } catch (error) {
      notify(error.message || 'Não foi possível salvar o local.')
    } finally {
      setBusy(false)
    }
  }

  async function toggle(item) {
    const { error } = await supabase.from('locais').update({ ativo: !item.ativo }).eq('id', item.id)
    if (error) notify('Não foi possível alterar o local.')
    else { notify(item.ativo ? 'Local desativado.' : 'Local reativado.'); load() }
  }

  async function remove(item) {
    if (!window.confirm(`Excluir permanentemente o local "${item.nome}"? Esta ação não pode ser desfeita.`)) return
    setDeletingId(item.id)
    try {
      const { error } = await supabase.from('locais').delete().eq('id', item.id)
      if (error) throw error
      if (editing?.id === item.id) resetForm()
      notify('Local excluído.')
      await load()
    } catch (error) {
      notify(error.message || 'Não foi possível excluir o local.')
    } finally {
      setDeletingId(null)
    }
  }

  return (
    <section className="screen">
      <div className="screen-header">
        <div>
          <h1>Locais</h1>
          <p>Cadastre os pontos de inventário disponíveis no app</p>
        </div>
        <span className="car-count-badge">{items.length} {items.length === 1 ? 'cadastrado' : 'cadastrados'}</span>
      </div>

      <form className="card form-card" onSubmit={submit}>
        <div className="form-card-head">
          <h2>{editing ? 'Editar local' : 'Cadastrar local'}</h2>
          {editing && <span className="editing-pill">Editando: {editing.nome}</span>}
        </div>
        <label>Nome do local
          <input placeholder="Ex.: PWT, Pátio, Doca 2" value={nome}
            onChange={(e) => setNome(e.target.value)} required />
        </label>
        <div className="form-actions">
          {editing && <button type="button" className="secondary" onClick={resetForm}>Cancelar</button>}
          <button className="primary" disabled={busy}>
            {busy ? 'Salvando...' : editing ? 'Salvar alterações' : 'Cadastrar local'}
          </button>
        </div>
      </form>

      <div className="list">
        {items.map((item) => (
          <article className={`card list-item ${!item.ativo ? 'inactive-item' : ''}`} key={item.id}>
            <div className="car-list-info">
              <div className="car-list-title">
                <strong>{item.nome}</strong>
                <span className={`status-pill ${item.ativo ? 'active' : 'inactive'}`}>
                  {item.ativo ? 'Ativo' : 'Inativo'}
                </span>
              </div>
            </div>
            <div className="item-actions">
              <button type="button" className="secondary" onClick={() => { setEditing(item); setNome(item.nome) }}>Editar</button>
              <button type="button" className={item.ativo ? 'danger' : 'success'} onClick={() => toggle(item)}>
                {item.ativo ? 'Desativar' : 'Reativar'}
              </button>
              <button type="button" className="danger" onClick={() => remove(item)}
                disabled={deletingId === item.id}>
                {deletingId === item.id ? 'Excluindo...' : 'Excluir'}
              </button>
            </div>
          </article>
        ))}
      </div>
    </section>
  )
}

function Consulta({ profile, online, notify }) {
  const [records, setRecords] = useState([])
  const [carros, setCarros] = useState([])
  const [usuarios, setUsuarios] = useState([])
  const [locais, setLocais] = useState(LOCAIS)
  const [filters, setFilters] = useState({ data: '', carro: '', usuario: '', local: '' })
  const [editingId, setEditingId] = useState(null)
  const [editForm, setEditForm] = useState(null)
  const [savingEdit, setSavingEdit] = useState(false)
  const [deletingId, setDeletingId] = useState(null)
  const isAdmin = profile.perfil === 'admin'

  const load = useCallback(async () => {
    let query = supabase.from('registros_inventario').select('*, carros(nome, modelo), usuarios(nome, matricula)')
      .order('data_hora', { ascending: false })
    if (filters.data) {
      query = query.gte('data_hora', `${filters.data}T00:00:00`).lte('data_hora', `${filters.data}T23:59:59`)
    }
    if (filters.carro) query = query.eq('carro_id', filters.carro)
    if (filters.usuario) query = query.eq('usuario_id', filters.usuario)
    if (filters.local) query = query.eq('local', filters.local)
    const [{ data, error }, cars, users, locs] = await Promise.all([
      query,
      supabase.from('carros').select('id,nome').order('nome'),
      supabase.from('usuarios').select('id,nome').order('nome'),
      supabase.from('locais').select('nome').order('nome'),
    ])
    if (error) {
      console.error('Falha ao carregar registros do inventário', error)
      notify('Não foi possível atualizar a consulta do inventário.')
      return
    }
    setRecords(data || [])
    setCarros(cars.data || [])
    setUsuarios(users.data || [])
    if (!locs.error && locs.data?.length) {
      setLocais(locs.data.map((item) => item.nome))
    }
  }, [filters, notify])

  useEffect(() => { load() }, [load])

  useEffect(() => {
    if (!online || !supabase) return

    const channel = supabase
      .channel('consulta-registros-inventario')
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'registros_inventario',
      }, () => { load() })
      .subscribe((status, error) => {
        if (status === 'SUBSCRIBED') load()
        else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          console.error('Falha na atualização em tempo real da consulta', error || status)
        }
      })

    const refreshVisible = () => {
      if (document.visibilityState === 'visible') load()
    }
    window.addEventListener('focus', load)
    document.addEventListener('visibilitychange', refreshVisible)

    return () => {
      window.removeEventListener('focus', load)
      document.removeEventListener('visibilitychange', refreshVisible)
      supabase.removeChannel(channel)
    }
  }, [load, online])

  function startEdit(item) {
    if (!online) {
      notify('Conecte-se à internet para editar registros.')
      return
    }
    setEditingId(item.id)
    setEditForm({
      carro_id: item.carro_id,
      quantidade: String(item.quantidade),
      local: item.local,
      observacao: item.observacao || '',
      data_hora: toDateTimeLocal(item.data_hora),
    })
  }

  function cancelEdit() {
    setEditingId(null)
    setEditForm(null)
  }

  async function saveEdit() {
    if (!online || !editingId || !editForm) {
      notify('Conecte-se à internet para editar registros.')
      return
    }
    const quantidade = Number(editForm.quantidade)
    const dataHora = new Date(editForm.data_hora)
    if (!editForm.carro_id || !editForm.local.trim()) {
      notify('Preencha o carro e o local.')
      return
    }
    if (!Number.isSafeInteger(quantidade) || quantidade < 1) {
      notify('A quantidade precisa ser um número inteiro maior que zero.')
      return
    }
    if (Number.isNaN(dataHora.getTime())) {
      notify('Informe uma data e hora válidas.')
      return
    }

    setSavingEdit(true)
    try {
      const { data, error } = await supabase.from('registros_inventario').update({
        carro_id: editForm.carro_id,
        quantidade,
        local: editForm.local.trim(),
        observacao: editForm.observacao.trim() || null,
        data_hora: dataHora.toISOString(),
      }).eq('id', editingId).select('id').maybeSingle()
      if (error) {
        console.error('Falha ao editar registro do inventário', error)
        notify('Não foi possível editar o registro no banco de dados.')
        return
      }
      if (!data) {
        notify('Registro não encontrado ou sem permissão para alterá-lo.')
        return
      }
      notify('Registro atualizado no banco de dados.')
      cancelEdit()
      await load()
    } catch (error) {
      console.error('Falha ao editar registro do inventário', error)
      notify('Não foi possível editar o registro no banco de dados.')
    } finally {
      setSavingEdit(false)
    }
  }

  async function deleteRecord(item) {
    if (!online) {
      notify('Conecte-se à internet para excluir registros.')
      return
    }
    const confirmed = window.confirm(
      `Excluir permanentemente o registro de ${item.carros?.nome || 'carro desconhecido'} (${item.quantidade})? Esta ação afeta o banco de dados e não pode ser desfeita.`
    )
    if (!confirmed) return

    setDeletingId(item.id)
    try {
      const { data, error } = await supabase.from('registros_inventario')
        .delete().eq('id', item.id).select('id').maybeSingle()
      if (error) {
        console.error('Falha ao excluir registro do inventário', error)
        notify('Não foi possível excluir o registro do banco de dados.')
        return
      }
      if (!data) {
        notify('Registro não encontrado ou sem permissão para excluí-lo.')
        return
      }
      if (editingId === item.id) cancelEdit()
      notify('Registro excluído do banco de dados.')
      await load()
    } catch (error) {
      console.error('Falha ao excluir registro do inventário', error)
      notify('Não foi possível excluir o registro do banco de dados.')
    } finally {
      setDeletingId(null)
    }
  }

  async function download() {
    const rows = [
      ['Data/hora', 'Carro', 'Modelo', 'Quantidade', 'Responsável', 'Local', 'Observação', 'Link da foto de ocorrência'],
      ...records.map((item) => [
        formatDateTime(item.data_hora),
        item.carros?.nome || '',
        item.carros?.modelo || '',
        item.quantidade,
        item.usuario_nome || item.usuarios?.nome || '',
        item.local,
        item.observacao || '',
        item.foto_ocorrencia_url || '',
      ]),
    ]
    const csv = rows.map((row) => row.map((value) => `"${String(value).replaceAll('"', '""')}"`).join(';')).join('\n')
    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `inventario-${new Date().toISOString().slice(0, 10)}.csv`
    link.click()
    URL.revokeObjectURL(url)
    notify('Arquivo CSV exportado.')
  }

  const totalGeral = records.reduce((sum, item) => sum + item.quantidade, 0)
  const porCarro = records.reduce((map, item) => {
    const nome = item.carros?.nome || 'Desconhecido'
    map[nome] = (map[nome] || 0) + item.quantidade
    return map
  }, {})

  return (
    <section className="screen">
      <h1>Consulta</h1>
      <div className="card form-card filter-card">
        <div className="three-fields">
          <label>Data<input type="date" value={filters.data} onChange={(e) => setFilters({ ...filters, data: e.target.value })} /></label>
          <label>Carro<select value={filters.carro} onChange={(e) => setFilters({ ...filters, carro: e.target.value })}>
            <option value="">Todos</option>{carros.map((item) => <option key={item.id} value={item.id}>{item.nome}</option>)}
          </select></label>
          <label>Responsável<select value={filters.usuario} onChange={(e) => setFilters({ ...filters, usuario: e.target.value })}>
            <option value="">Todos</option>{usuarios.map((item) => <option key={item.id} value={item.id}>{item.nome}</option>)}
          </select></label>
        </div>
        <label>Local<select value={filters.local} onChange={(e) => setFilters({ ...filters, local: e.target.value })}>
          <option value="">Todos</option>{locais.map((item) => <option key={item}>{item}</option>)}
        </select></label>
        <div className="filter-actions">
          <button className="secondary" onClick={load}>Aplicar filtros</button>
          <button className="primary" onClick={download}>Exportar CSV</button>
        </div>
      </div>
      {isAdmin && !online && (
        <p className="record-edit-note" role="status">
          Edição e exclusão exigem conexão; as alterações são gravadas diretamente no banco de dados.
        </p>
      )}
      {isAdmin && editingId && editForm && (
        <form className="card form-card record-edit-card" onSubmit={(event) => { event.preventDefault(); saveEdit() }}>
          <div className="form-card-head">
            <h2>Editar registro</h2>
            <span className="editing-pill">Gravado diretamente no banco</span>
          </div>
          <div className="record-edit-fields">
            <label>Carro
              <select value={editForm.carro_id}
                onChange={(event) => setEditForm({ ...editForm, carro_id: event.target.value })} required>
                {carros.map((item) => <option key={item.id} value={item.id}>{item.nome}</option>)}
              </select>
            </label>
            <label>Quantidade
              <input type="number" min="1" step="1" value={editForm.quantidade}
                onChange={(event) => setEditForm({ ...editForm, quantidade: event.target.value })} required />
            </label>
            <label>Data e hora
              <input type="datetime-local" value={editForm.data_hora}
                onChange={(event) => setEditForm({ ...editForm, data_hora: event.target.value })} required />
            </label>
            <label>Local
              <select value={editForm.local}
                onChange={(event) => setEditForm({ ...editForm, local: event.target.value })} required>
                {!locais.includes(editForm.local) && <option value={editForm.local}>{editForm.local}</option>}
                {locais.map((item) => <option key={item} value={item}>{item}</option>)}
              </select>
            </label>
            <label className="record-edit-wide">Manutenção / observação
              <textarea value={editForm.observacao}
                onChange={(event) => setEditForm({ ...editForm, observacao: event.target.value })} />
            </label>
          </div>
          <div className="filter-actions">
            <button type="button" className="secondary" onClick={cancelEdit} disabled={savingEdit}>Cancelar</button>
            <button type="submit" className="primary" disabled={!online || savingEdit}>
              {savingEdit ? 'Salvando...' : 'Salvar alterações'}
            </button>
          </div>
        </form>
      )}
      <div className="totals card">
        <strong>Total geral: {totalGeral}</strong>
        {Object.entries(porCarro).map(([nome, total]) => <span key={nome}>{nome}: {total}</span>)}
      </div>
      <div className="table-wrap card">
        <table className={isAdmin ? 'admin-table' : ''}>
          <thead><tr><th>Data/hora</th><th>Carro</th><th>Qtd.</th><th>Responsável</th><th>Local</th><th>Manutenção / Obs.</th>{isAdmin && <th>Ações</th>}</tr></thead>
          <tbody>{records.map((item) => (
            <tr key={item.id}>
              <td>{formatDateTime(item.data_hora)}</td><td>{item.carros?.nome}</td><td>{item.quantidade}</td>
              <td>{item.usuario_nome || item.usuarios?.nome || '—'}</td><td>{item.local}</td><td>{item.observacao || '—'}</td>
              {isAdmin && (
                <td>
                  <div className="item-actions record-actions">
                    <button type="button" className="secondary" onClick={() => startEdit(item)}
                      disabled={!online || savingEdit || deletingId !== null || (editingId !== null && editingId !== item.id)}>
                      {editingId === item.id ? 'Editando' : 'Editar'}
                    </button>
                    <button type="button" className="danger" onClick={() => deleteRecord(item)}
                      disabled={!online || savingEdit || deletingId !== null}>
                      {deletingId === item.id ? 'Excluindo...' : 'Excluir'}
                    </button>
                  </div>
                </td>
              )}
            </tr>
          ))}
            {records.length === 0 && (
              <tr><td colSpan={isAdmin ? 7 : 6}>Nenhum registro encontrado.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  )
}

export default App
