const base = 'http://127.0.0.1:23330/'
const fields = ['status', 'name', 'singer', 'duration', 'progress', 'lyric', 'lyricLineText', 'collect']
const actions = new Map([
  ['prev', 'skip-prev'],
  ['pause', 'pause'],
  ['next', 'skip-next'],
  ['play', 'play'],
  ['collect', 'collect'],
  ['uncollect', 'uncollect'],
])
const second = n => Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
const pad = n => String(n).padStart(2, '0')

export function formatTime(seconds) {
  const n = second(seconds)
  const minutes = Math.floor(n / 60)
  const prefix = minutes < 60 ? minutes : `${Math.floor(minutes / 60)}:${pad(minutes % 60)}`
  return `${prefix}:${pad(n % 60)}`
}

export async function control(action, send = fetch, value) {
  const path = action === 'seek' && Number.isFinite(value) && value >= 0
    ? `seek?offset=${value}` : actions.get(action)
  if (!path) throw new Error('不支持的操作')
  const res = await send(base + path, {
    cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
    signal: AbortSignal.timeout(2500),
  })
  if (!res.ok) throw new Error('LX 未响应')
}

export function parseLrc(source) {
  const offset = Number(source.match(/\[offset:([+-]?\d+)\]/i)?.[1] ?? 0)
  const stamp = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g
  const lines = []
  for (const row of source.split('\n')) {
    const text = row.replace(stamp, '').trim()
    if (!text) continue
    for (const [, min, sec, ms = ''] of row.matchAll(stamp)) {
      const time = (Number(min) * 60 + Number(sec)) * 1000 + Number(ms.padEnd(3, '0')) - offset
      lines.push({ time: time / 1000, text })
    }
  }
  return lines.sort((a, b) => a.time - b.time)
}

// 实际演唱行由 LX 推送；时间戳用来在有重复句的段落中消歧。
export function activeLine(lines, position, live) {
  let past = -1, match = -1
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].time <= position) past = i
    if (live && lines[i].text === live && (match < 0 ||
        Math.abs(lines[i].time - position) < Math.abs(lines[match].time - position))) match = i
  }
  return match >= 0 ? match : past
}

export function lyricCue({ lines, progress, line, name, singer }) {
  const index = activeLine(lines, progress, line)
  const text = line || lines[index]?.text || ''
  // 一些音源将“歌名 - 歌手”作为第零句，避免前奏里出现两个歌名。
  const header = index <= 0 && (text === name || (singer &&
    text.replace(/\s*[-–—]\s*/g, '-') === `${name}-${singer}`))
  return { index, text: header ? '' : text }
}

const empty = () => ({ status: '', name: '', singer: '', progress: 0, duration: 0, lines: [], line: '', collect: false })

// 同页多个会话共享一条订阅，断线时不保留上一次的 playing 快照。
export function createPlayer(Stream, hostname, protocol) {
  const allowed = (protocol === 'dsh-app:' && hostname === 'app') ||
    ['localhost', '127.0.0.1', '[::1]'].includes(hostname)
  const listeners = new Set()
  let stream, timer, retry = 1000, state = empty()

  function publish(next) {
    state = next
    for (const notify of listeners) notify()
  }

  function receive(key, value) {
    if (key === 'progress' || key === 'duration') value = second(value)
    else if (key === 'collect') value = value === true
    else if (key === 'status' && typeof value !== 'string') value = ''
    else if (typeof value !== 'string') return
    else value = value.trim()
    if (key === 'lyric') return publish({ ...state, lines: parseLrc(value) })
    if (key === 'lyricLineText') key = 'line'
    if (state[key] === value) return
    if (key === 'name' && state.name) {
      // LX 切歌广播顺序为 collect -> name -> singer，切歌清理旧歌词与进度时需保留新的 collect 状态。
      publish({ ...empty(), status: state.status, name: value, collect: state.collect })
    } else if (key === 'singer' && state.singer) {
      publish({ ...state, singer: value, lines: [], line: '' })
    } else publish({ ...state, [key]: value })
  }

  function connect() {
    if (!allowed || !Stream || !listeners.size) return
    const current = new Stream(base + 'subscribe-player-status?filter=' + fields.join(','))
    stream = current
    for (const key of fields) current.addEventListener(key, event => {
      if (stream !== current) return
      let value
      try { value = JSON.parse(event.data) } catch { return }
      retry = 1000
      receive(key, value)
    })
    current.addEventListener('error', () => {
      if (stream !== current) return
      current.close()
      stream = null
      timer = setTimeout(connect, retry)
      retry = Math.min(8000, retry * 2)
      publish(empty())
    })
  }

  return {
    allowed,
    // 状态行只关心正在播放的曲目；主动打开的面板还需要暂停时的上下文。
    getSnapshot: () => state.status === 'playing' && state.name ? state : null,
    getTrack: () => state.status ? state : null,
    reconnect() {
      if (!allowed || !Stream || !listeners.size || stream) return
      clearTimeout(timer)
      timer = null
      retry = 1000
      connect()
    },
    subscribe(notify) {
      listeners.add(notify)
      if (listeners.size === 1) connect()
      return () => {
        listeners.delete(notify)
        if (listeners.size) return
        clearTimeout(timer)
        stream?.close()
        stream = null
        retry = 1000
        publish(empty())
      }
    },
  }
}
