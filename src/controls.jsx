import React, { useEffect, useState } from 'react'
import { control, formatTime } from './playback.js'

const paths = {
  note: 'M9 17V5l12-2v12M9 17a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0m12-2a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0M9 9l12-2',
  prev: 'M5 5h1.5v14H5zM19 5v14L8 12z', next: 'M17.5 5H19v14h-1.5zM5 5v14l11-7z',
  pause: 'M6 5h4v14H6zm8 0h4v14h-4z', play: 'M6.5 4.5v15l13-7.5z',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0m-2 5 6 6', close: 'M6 6l12 12M6 18 18 6',
  heart: 'M20.4 5.4a5.3 5.3 0 0 0-7.5 0l-.9.9-.9-.9a5.3 5.3 0 1 0-7.5 7.5L12 21l8.4-8.1a5.3 5.3 0 0 0 0-7.5Z',
  later: 'M3 5h15M3 11h10M3 17h6m8-4v8m-4-4h8', refresh: 'M20 4v6h-6m6 0a8.3 8.3 0 1 0-.8 6',
}

export function Icon({ name, size = 16, fill = false }) {
  const solid = ['play', 'pause', 'prev', 'next'].includes(name)
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill={solid || fill ? 'currentColor' : 'none'}
    stroke="currentColor" strokeWidth={solid ? 0.7 : 1.8} strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]}/></svg>
}

export function Transport({ track, compact = false, onLaunch }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!failed) return
    const timer = setTimeout(() => setFailed(false), 2500)
    return () => clearTimeout(timer)
  }, [failed])
  const playing = track?.status === 'playing'
  const playLabel = track ? (playing ? '暂停' : '继续播放') : '启动 LX 并播放'
  const actions = [['prev', '上一首'], playing ? ['pause', '暂停'] : ['play', playLabel], ['next', '下一首']]
  async function run(action) {
    if (busy) return
    setBusy(true)
    try {
      if (!track && action === 'play' && onLaunch) await onLaunch()
      else await control(action)
    } catch {
      if (track || action !== 'play' || !onLaunch) setFailed(true)
    } finally { setBusy(false) }
  }
  return <div className="lxnp-controls">
    {failed && <span className="lxnp-fault" role="alert">操作失败</span>}
    {actions.map(([key, label]) => <button key={key} type="button" title={label} aria-label={label}
      disabled={busy || (!track && (key !== 'play' || !onLaunch))} onClick={() => run(key)}><Icon name={key} size={compact ? 15 : 18}/></button>)}
  </div>
}

function Position({ track }) {
  const [draft, setDraft] = useState(null)
  const [pending, setPending] = useState(null)
  const [failed, setFailed] = useState(false)
  const { duration, progress } = track
  useEffect(() => {
    if (!failed) return
    const timer = setTimeout(() => setFailed(false), 2500)
    return () => clearTimeout(timer)
  }, [failed])
  // 提交 seek 后短时保持目标进度，等待 LX SSE 推回新进度，避免滑块闪回旧位置。
  useEffect(() => {
    if (pending == null) return
    if (Math.abs(progress - pending) <= 2) {
      setPending(null)
      return
    }
    const timer = setTimeout(() => setPending(null), 1200)
    return () => clearTimeout(timer)
  }, [progress, pending])
  const position = Math.min(draft ?? pending ?? progress, duration)
  // 拖动过程中只预览，释放或键盘调整后才通知 LX。
  async function commit(e) {
    const seconds = Number(e.currentTarget.value)
    setDraft(null)
    setPending(seconds)
    setFailed(false)
    try { await control('seek', fetch, seconds) } catch { setPending(null); setFailed(true) }
  }
  return <div className="lxnp-seek">
    <span>{failed ? '失败' : formatTime(position)}</span>
    <input type="range" min="0" max={duration} value={position} aria-label="播放进度" aria-valuetext={formatTime(position)}
      onPointerDown={e => e.currentTarget.setPointerCapture?.(e.pointerId)}
      onChange={e => setDraft(Number(e.target.value))} onPointerUp={commit} onPointerCancel={() => setDraft(null)}
      onKeyUp={e => { if (draft != null) commit(e) }} onBlur={e => { if (draft != null) commit(e) }} />
    <span>{formatTime(duration)}</span>
  </div>
}

export function PlayerFooter({ track, onLyrics, onLaunch }) {
  const [message, setMessage] = useState('')
  const [launching, setLaunching] = useState(false)
  useEffect(() => { setMessage('') }, [track?.name, track?.singer, track?.collect])
  useEffect(() => { if (track) { setLaunching(false); setMessage('') } }, [Boolean(track)])
  useEffect(() => {
    if (!message) return
    const timer = setTimeout(() => setMessage(''), 2500)
    return () => clearTimeout(timer)
  }, [message])
  const favorite = Boolean(track?.collect)
  const label = favorite ? '移出 LX 收藏' : '加入 LX 收藏'
  async function launchAndPlay() {
    if (!onLaunch || launching) return
    setLaunching(true)
    setMessage('')
    try {
      await onLaunch()
    } catch (err) {
      setMessage(err?.message || '启动 LX 失败')
    } finally {
      setLaunching(false)
    }
  }
  return <footer className="lxnp-footer">
    <div className="lxnp-current">
      <button type="button" className="lxnp-meta" onClick={onLyrics} disabled={!track?.name} title="查看同步歌词">
        <strong className="lxnp-clip">{track?.name || (track ? '暂无播放' : '未连接 LX')}</strong>
        <span className="lxnp-clip">{launching ? '正在启动 LX…' : (message || (track ? [track.status === 'paused' ? '已暂停' : '', track.singer].filter(Boolean).join(' · ') : '点播放或选歌将自动启动 LX'))}</span>
      </button>
      {track?.name && <button type="button" className="lxnp-like" aria-label={label} title={label} disabled={!!message}
        aria-pressed={favorite} onClick={async () => {
          const removing = favorite
          setMessage(removing ? '正在移出收藏…' : '正在收藏…')
          try { await control(removing ? 'uncollect' : 'collect') }
          catch { setMessage(removing ? '移出收藏失败，请重试' : '收藏失败，请重试') }
        }}><Icon name="heart" fill={favorite} size={17}/></button>}
      <Transport track={track} onLaunch={onLaunch ? launchAndPlay : undefined}/>
    </div>
    {track?.duration > 0 && <Position key={track.name + track.singer} track={track}/>}
  </footer>
}
