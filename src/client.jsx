import React, { useSyncExternalStore } from 'react'
import { createPlayer, formatTime, lyricCue } from './playback.js'
import { Icon, Transport } from './controls.jsx'
import { MusicBoard } from './board.jsx'
import css from './player.css'

const player = createPlayer(window.EventSource, window.location.hostname, window.location.protocol)

// 三个插槽各自挂载，只有浮层持有面板内容，不向宿主消息区插入弹窗。
const subscribers = new Set()
let panel = null
function subscribe(notify) {
  subscribers.add(notify)
  return () => subscribers.delete(notify)
}
const usePanel = () => useSyncExternalStore(subscribe, () => panel)
function setPanel(next, restoreFocus = false) {
  const trigger = panel?.trigger
  panel = next
  for (const notify of subscribers) notify()
  if (restoreFocus) {
    const target = trigger?.isConnected
      ? trigger
      : (typeof document !== 'undefined' ? document.querySelector?.('.lxnp-entry [data-lx-trigger]') : null)
    target?.focus?.({ preventScroll: true })
  }
}
function toggle(trigger, tab) {
  if (panel && (tab === 'search' || panel.tab === tab)) setPanel(null)
  else setPanel({ trigger, tab })
}

function NowPlaying() {
  const track = useSyncExternalStore(player.subscribe, player.getSnapshot)
  const view = usePanel()
  if (!track) return null
  const { name, singer, progress, duration } = track
  const { text } = lyricCue(track)
  const title = singer ? `${name} · ${singer}` : name
  const expanded = view?.tab === 'lyrics'
  const hint = expanded ? '收起歌词' : '展开歌词'
  return <div className="lxnp lxnp-root" role="group" aria-label="LX 正在播放">
    <style>{css}</style>
    <div className="lxnp-row" data-caption={!!text}>
      <button type="button" className="lxnp-song" data-lx-trigger="" aria-expanded={expanded}
        aria-label={`${hint}：${title}`} title={`${title} · ${hint}`} onClick={e => toggle(e.currentTarget, 'lyrics')}>
        <Icon name="note" size={13}/><span className="lxnp-clip">{name}</span>
      </button>
      {text && <><span className="lxnp-dot" aria-hidden="true">·</span>
        <span className="lxnp-clip lxnp-caption" title={text}>{text}</span></>}
      <div className="lxnp-extra">
        <span className="lxnp-meter">{formatTime(progress)}{duration > 0 && <span className="lxnp-end"> / {formatTime(duration)}</span>}</span>
        <Transport track={track} compact/>
      </div>
    </div>
  </div>
}

function Launcher() {
  const open = !!usePanel()
  if (!player.allowed) return null
  return <div className="lxnp lxnp-entry" style={{ order: -1000, flex: 'none' }}>
    <style>{css}</style>
    <button type="button" aria-label="LX 音乐" title="LX 音乐" aria-expanded={open} aria-haspopup="dialog"
      data-lx-trigger="" onClick={e => toggle(e.currentTarget, 'search')}><Icon name="note" size={16}/></button>
  </div>
}

function Overlay() {
  const view = usePanel()
  return view ? <MusicBoard player={player} view={view} setPanel={setPanel}/> : null
}

export const inject = ['slots']
export function apply(ctx) {
  if (ctx.effect && typeof window !== 'undefined' && typeof document !== 'undefined' && window.addEventListener && document.addEventListener) {
    ctx.effect(() => {
      const retry = () => {
        if (document.visibilityState !== 'hidden') player.reconnect()
      }
      window.addEventListener('focus', retry)
      document.addEventListener('visibilitychange', retry)
      return () => {
        window.removeEventListener('focus', retry)
        document.removeEventListener('visibilitychange', retry)
      }
    })
  }
  for (const [name, id, order, component] of [
    ['conversation.input.dock', 'lx-music.now-playing', 40, NowPlaying],
    ['conversation.composer.dock', 'lx-music.entry', -1000, Launcher],
    ['shell.overlay', 'lx-music.panel', 20, Overlay],
  ]) ctx.slots.inject(name, () => ctx.slots.register({ name, id, order }, component))
}
