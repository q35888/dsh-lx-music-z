import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Icon, PlayerFooter } from './controls.jsx'
import { control, formatTime, lyricCue } from './playback.js'
import boardCss from './board.css'

const tabs = [['search', '搜歌'], ['favorites', '我的收藏'], ['lyrics', '歌词']]
const normSinger = s => String(s || '').replace(/\s*[、,/&]\s*/g, '、').trim()

async function api(path, options) {
  const res = await fetch(`/api/lx-music/${path}`, { cache: 'no-store', redirect: 'error', ...options })
  const data = await res.json().catch(() => null)
  if (!res.ok || !data) throw new Error(data?.error || '音乐服务未连接，请重新启用插件')
  return data
}

function Lyrics({ track }) {
  const pane = useRef(null)
  const manualUntil = useRef(0)
  const { index, text } = track ? lyricCue(track) : { index: -1, text: '' }
  const lines = track?.lines
  useLayoutEffect(() => { manualUntil.current = 0 }, [lines])
  useLayoutEffect(() => {
    if (Date.now() < manualUntil.current) return
    const container = pane.current
    const row = container?.children[Math.max(index, 0)]
    // 只滚动歌词，不让聊天记录跟着跳动。
    if (row) container.scrollTop = row.offsetTop - (container.clientHeight - row.offsetHeight) / 2
  }, [lines, index])
  const pauseAuto = () => { manualUntil.current = Date.now() + 4000 }
  if (!lines?.length) return <div className="lxnp-empty">{text || (track?.name ? '暂无歌词' : '还没有播放歌曲')}</div>
  return <div className="lxnp-lyrics" role="region" aria-label="同步歌词" tabIndex={0} ref={pane}
    onWheel={pauseAuto} onTouchMove={pauseAuto} onPointerDown={e => { if (e.target === pane.current) pauseAuto() }}>
    {lines.map(({ time, text }, i) => {
      const target = Math.max(0, track?.duration > 0 ? Math.min(time, track.duration) : time)
      return <button key={i} type="button" aria-current={i === index ? 'true' : undefined}
        title={`跳转到 ${formatTime(target)}`} onClick={() => {
          manualUntil.current = 0
          control('seek', fetch, target).catch(() => {})
        }}>{text}</button>
    })}
  </div>
}

function Songs({ songs, track, onReconnect }) {
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  useEffect(() => {
    if (!notice || busy) return
    const timer = setTimeout(() => setNotice(''), 3200)
    return () => clearTimeout(timer)
  }, [notice, busy])
  async function request(song, playLater) {
    if (busy) return
    setBusy(true)
    setNotice(!track ? (playLater ? '正在启动 LX 并加入待播…' : `正在启动 LX 并播放《${song.name}》…`) : '')
    try {
      await api('play', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...song, playLater }), signal: AbortSignal.timeout(20000) })
      onReconnect?.()
      setNotice(playLater ? '已发送至 LX 待播' : `已请求 LX 播放《${song.name}》`)
    } catch (err) { setNotice(err.message || '点播失败') } finally { setBusy(false) }
  }
  return <>
    <ul className="lxnp-list">
      {songs.map((song, i) => {
        const title = [song.name, song.singer].filter(Boolean).join(' · ')
        const current = track?.name === song.name && normSinger(track?.singer) === normSinger(song.singer)
        return <li key={`${song.tx?.songmid || song.lx?.songmid || song.name}-${i}`} data-current={current}>
          <button type="button" className="lxnp-result" title={`播放：${title}`} aria-label={`播放：${title}`}
            onClick={() => request(song, false)} disabled={busy}>
            <span className="lxnp-index" aria-hidden="true">{current ? <Icon name="note" size={15}/> : String(i + 1).padStart(2, '0')}</span>
            <span className="lxnp-meta"><strong className="lxnp-clip">{song.name}</strong>
              <span className="lxnp-clip">{[song.singer, song.albumName].filter(Boolean).join(' · ')}</span></span>
            <span className="lxnp-time">{song.interval}</span>
          </button>
          <button type="button" className="lxnp-later" title="加入待播" aria-label={`加入待播：${title}`}
            onClick={() => request(song, true)} disabled={busy}><Icon name="later" size={17}/></button>
        </li>
      })}
    </ul>
    {notice && <div className="lxnp-notice" role="status">{notice}</div>}
  </>
}

function Library({ favorites, active, track, onReconnect }) {
  const [value, setValue] = useState('')
  const [request, setRequest] = useState(null)
  const [result, setResult] = useState({})
  const field = useRef(null)
  const collected = track?.collect
  useEffect(() => {
    if (!active) return
    if (favorites) setRequest({ path: 'favorites' })
    else field.current?.focus({ preventScroll: true })
  }, [active, favorites, favorites && collected])
  useEffect(() => {
    if (!request) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
    // 收藏页已有数据时静默刷新，保留当前列表与滚动位置。
    setResult(prev => (favorites && prev.songs?.length ? { ...prev, pending: true, error: undefined } : { pending: true }))
    api(request.path, { signal }).then(data => {
      if (!controller.signal.aborted) setResult({ songs: data.songs })
    }).catch(err => {
      if (!controller.signal.aborted) setResult({ error: signal.aborted ? '请求超时' : err.message })
    })
    return () => controller.abort()
  }, [request])
  const { songs, error, pending } = result
  const needle = value.trim().toLowerCase()
  const matches = favorites && needle ? songs?.filter(song =>
    `${song.name} ${song.singer} ${song.albumName}`.toLowerCase().includes(needle)) : songs
  return <section className="lxnp-library" hidden={!active}>
    <form className="lxnp-search" onSubmit={event => {
      event.preventDefault()
      if (favorites) setRequest({ path: 'favorites' })
      else if (needle) setRequest({ path: `search?q=${encodeURIComponent(value.trim())}` })
    }}>
      <label><Icon name="search"/><input type="search" maxLength={100} ref={field} value={value}
        aria-label={favorites ? '筛选我的收藏' : '歌曲或歌手'} placeholder={favorites ? '筛选我的收藏' : '搜索歌曲、歌手'}
        onChange={e => setValue(e.target.value)} /></label>
      {favorites ? <button type="submit" title="刷新收藏" aria-label="刷新收藏" disabled={pending}><Icon name="refresh"/></button> :
        <button type="submit" disabled={!needle || pending}>搜索</button>}
    </form>
    {pending && !songs?.length ? <div className="lxnp-empty" role="status">{favorites ? '读取收藏中…' : '搜索中…'}</div> :
      error ? <div className="lxnp-empty" role="alert">{error}<button type="button" onClick={() => setRequest({ ...request })}>重试</button></div> :
      matches?.length ? <Songs songs={matches} track={track} onReconnect={onReconnect}/> :
      <div className="lxnp-empty"><Icon name={favorites ? 'heart' : 'note'} size={24}/>
        {favorites && !songs?.length ? 'LX 收藏还是空的' : songs ? '没有找到匹配的歌曲' : '搜一首想听的歌'}
      </div>}
  </section>
}

function useFloatingBoard(ref, view, setPanel) {
  const drag = useRef(null)
  function position(x, y) {
    const box = ref.current
    if (!box) return
    const anchor = view.trigger?.isConnected
      ? view.trigger
      : document.querySelector?.('.lxnp-entry [data-lx-trigger]')
    const rect = (x == null || y == null) ? anchor?.getBoundingClientRect?.() : null
    const left = x ?? rect?.left ?? 16
    const top = y ?? (rect ? rect.top - box.offsetHeight - 8 : window.innerHeight - box.offsetHeight - 16)
    box.style.left = `${Math.max(8, Math.min(left, window.innerWidth - box.offsetWidth - 8))}px`
    box.style.top = `${Math.max(8, Math.min(top, window.innerHeight - box.offsetHeight - 8))}px`
  }
  useLayoutEffect(() => {
    position()
    const resize = () => position(ref.current.offsetLeft, ref.current.offsetTop)
    const outside = e => {
      if (!ref.current.contains(e.target) && !e.target.closest?.('[data-lx-trigger]')) setPanel(null)
    }
    const escape = e => {
      if (e.key !== 'Escape' || e.isComposing) return
      e.stopPropagation()
      e.preventDefault()
      setPanel(null, true)
    }
    window.addEventListener('resize', resize)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape, true)
    return () => {
      window.removeEventListener('resize', resize)
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape, true)
    }
  }, [view.trigger])
  return {
    onPointerDown(e) {
      if (e.button !== 0 || e.target.closest('button')) return
      drag.current = [e.clientX - ref.current.offsetLeft, e.clientY - ref.current.offsetTop]
      e.currentTarget.setPointerCapture(e.pointerId)
    },
    onPointerMove(e) {
      if (drag.current) position(e.clientX - drag.current[0], e.clientY - drag.current[1])
    },
    onLostPointerCapture() { drag.current = null },
  }
}

export function MusicBoard({ player, view, setPanel }) {
  const track = useSyncExternalStore(player.subscribe, player.getTrack)
  const board = useRef(null)
  const move = useFloatingBoard(board, view, setPanel)
  const select = tab => setPanel({ ...view, tab })
  async function launch() {
    await api('launch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ play: true }),
      signal: AbortSignal.timeout(20000),
    })
    player.reconnect()
  }
  useLayoutEffect(() => {
    if (view.tab !== 'search') board.current.querySelector('[aria-pressed=true]')?.focus({ preventScroll: true })
  }, [view.tab])
  return <section className="lxnp lxnp-board" ref={board} role="dialog" aria-label="LX 音乐面板"
    onKeyDown={e => e.stopPropagation()}>
    <style>{boardCss}</style>
    <header {...move}>
      <div className="lxnp-tabs" role="group" aria-label="音乐视图">
        {tabs.map(([key, name]) => <button type="button" key={key} aria-pressed={key === view.tab}
          onClick={() => select(key)}>{name}</button>)}
      </div>
      <button type="button" aria-label="关闭音乐面板" title="关闭" onClick={() => setPanel(null, true)}><Icon name="close" size={18}/></button>
    </header>
    <div className="lxnp-content">
      <Library favorites={false} active={view.tab === 'search'} track={track} onReconnect={player.reconnect}/>
      <Library favorites active={view.tab === 'favorites'} track={track} onReconnect={player.reconnect}/>
      {view.tab === 'lyrics' && <Lyrics track={track}/>}
    </div>
    <PlayerFooter track={track} onLyrics={() => select('lyrics')} onLaunch={launch}/>
  </section>
}
