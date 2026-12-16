import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const API_PREFIX = '/api/lx-music'
const DEFAULT_DB_PATH = join(homedir(), 'Library/Application Support/lx-music-desktop/LxDatas/lx.data.db')
const LX_BUNDLE_ID = 'cn.toside.music.desktop'
const MAX_BODY_BYTES = 8192
const PLAY_KEYS = new Set(['name', 'singer', 'albumName', 'interval', 'playLater', 'tx'])
const ID_RE = /^[A-Za-z0-9]{1,64}$/
const ALLOWED_QUALITIES = new Set(['128k', '320k', 'flac', 'flac24bit'])
const CONTROL_RE = /[\x00-\x1f\x7f]/

function sendJson(res, status, payload) {
  res.statusCode = status
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(payload))
}

export function isLoopback(ip) {
  if (typeof ip !== 'string') return false
  return ip === '::1' ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ip) ||
    /^::ffff:127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/i.test(ip)
}

function cleanText(value, max = 200) {
  if (typeof value !== 'string') return ''
  const trimmed = value.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim()
  if (!trimmed || CONTROL_RE.test(trimmed)) return ''
  return trimmed.slice(0, max)
}

function formatSeconds(raw) {
  const n = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isFinite(n) || n <= 0) return ''
  const sec = Math.floor(n)
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = String(sec % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${String(m).padStart(2, '0')}:${s}`
}

function normalizeInterval(raw) {
  if (typeof raw === 'string') {
    const text = raw.trim()
    if (/^\d{1,2}:[0-5]\d$/.test(text) || /^\d{1,2}:[0-5]\d:[0-5]\d$/.test(text)) return text
  }
  return ''
}

function cleanId(value) {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  return ID_RE.test(text) ? text : ''
}

function cleanCoverUrl(value) {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  if (!text || text.length > 1024 || CONTROL_RE.test(text)) return ''
  return /^https?:\/\/[^\s]+$/i.test(text) ? text : ''
}

function cleanTxTypes(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const type = typeof item.type === 'string' ? item.type.trim() : ''
    const size = typeof item.size === 'string' ? item.size.trim() : ''
    if (!ALLOWED_QUALITIES.has(type) || !size || size.length > 32 || CONTROL_RE.test(size)) continue
    out.push({ type, size })
  }
  return out
}

function buildTxInfo(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const songmid = cleanId(raw.songmid)
  const strMediaMid = cleanId(raw.strMediaMid)
  if (!songmid || !strMediaMid) return null
  const albumMid = cleanId(raw.albumMid)
  const albumId = cleanId(raw.albumId)
  const img = cleanCoverUrl(raw.img) || (albumMid ? `https://y.gtimg.cn/music/photo_new/T002R500x500M000${albumMid}.jpg` : '')
  const types = cleanTxTypes(raw.types)
  return {
    songmid,
    strMediaMid,
    ...(albumMid ? { albumMid } : {}),
    ...(albumId ? { albumId } : {}),
    ...(img ? { img } : {}),
    types: types.length ? types : [{ type: '128k', size: '4.00MB' }],
  }
}

function extractFavoriteTx(rowId, meta) {
  if (typeof rowId !== 'string' || !rowId.startsWith('tx_')) return undefined
  const songmid = cleanId(meta?.songId != null ? String(meta.songId) : rowId.slice(3))
  const strMediaMid = cleanId(meta?.strMediaMid)
  if (!songmid || !strMediaMid) return undefined
  const albumMid = cleanId(meta?.albumMid != null ? String(meta.albumMid) : '')
  const albumId = cleanId(meta?.albumId != null ? String(meta.albumId) : '')
  const img = cleanCoverUrl(meta?.picUrl)
  const types = cleanTxTypes(meta?.qualitys)
  return {
    songmid,
    strMediaMid,
    ...(albumMid ? { albumMid } : {}),
    ...(albumId ? { albumId } : {}),
    ...(img ? { img } : {}),
    ...(types.length ? { types } : {}),
  }
}

function defaultOpen(command, argv, options) {
  return new Promise((resolve, reject) => {
    execFile(command, argv, options, err => (err ? reject(err) : resolve()))
  })
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let settled = false
    const fail = (status, message) => {
      if (settled) return
      settled = true
      const err = new Error(message)
      err.status = status
      reject(err)
    }
    req.on('data', chunk => {
      if (settled) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buf.length
      if (size > MAX_BODY_BYTES) return fail(413, '请求体过大')
      chunks.push(buf)
    })
    req.on('end', () => {
      if (settled) return
      let parsed
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch {
        return fail(400, '请求格式无效')
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return fail(400, '请求参数无效')
      }
      settled = true
      resolve(parsed)
    })
    req.on('error', () => fail(400, '读取请求失败'))
  })
}

function readFavorites(dbPath) {
  if (!existsSync(dbPath)) {
    const err = new Error('未找到 LX 音乐数据目录，请先启动 LX')
    err.status = 503
    throw err
  }
  let db
  try {
    // 只读打开 LX 的 SQLite 数据库，避免创建文件或干扰运行中的 LX 实例。
    db = new DatabaseSync(dbPath, { readOnly: true })
    const rows = db.prepare(`
      SELECT m.id, m.name, m.singer, m.interval, m.meta
      FROM my_list_music_info AS m
      LEFT JOIN my_list_music_info_order AS o
        ON m.id = o.musicInfoId AND o.listId = m.listId
      WHERE m.listId = 'love'
      ORDER BY COALESCE(o."order", 2147483647) ASC, m.rowid ASC
    `).all()
    const songs = []
    for (const row of rows) {
      const name = cleanText(row.name, 200)
      if (!name) continue
      let albumName = ''
      let tx
      if (typeof row.meta === 'string' && row.meta) {
        try {
          const meta = JSON.parse(row.meta)
          albumName = cleanText(meta?.albumName, 200)
          tx = extractFavoriteTx(row.id, meta)
        } catch { /* 忽略损坏的扩展字段 */ }
      }
      const entry = {
        name,
        singer: cleanText(row.singer, 200),
        albumName,
        interval: normalizeInterval(row.interval),
      }
      if (tx) entry.tx = tx
      songs.push(entry)
    }
    return songs
  } catch (err) {
    if (err && err.status) throw err
    const wrapped = new Error('无法读取 LX 收藏数据库')
    wrapped.status = 503
    throw wrapped
  } finally {
    try { db?.close() } catch { /* ignore */ }
  }
}

function parsePlayPayload(body) {
  for (const key of Object.keys(body)) {
    if (!PLAY_KEYS.has(key)) return null
  }
  const { name, singer, albumName, interval, playLater, tx } = body
  if (typeof name !== 'string' || typeof singer !== 'string' || typeof albumName !== 'string' ||
      typeof interval !== 'string' || typeof playLater !== 'boolean') return null
  if (CONTROL_RE.test(name) || CONTROL_RE.test(singer) || CONTROL_RE.test(albumName) || CONTROL_RE.test(interval)) return null
  const cleanName = name.trim()
  if (!cleanName || cleanName.length > 200) return null
  if (singer.length > 200 || albumName.length > 200 || interval.length > 64) return null
  if (interval !== '' && !/^\d{1,2}:[0-5]\d$/.test(interval) && !/^\d{1,2}:[0-5]\d:[0-5]\d$/.test(interval)) return null
  const parsed = { name: cleanName, singer, albumName, interval, playLater }
  if (tx !== undefined) {
    const cleanTx = buildTxInfo(tx)
    if (!cleanTx) return null
    parsed.tx = cleanTx
  }
  return parsed
}

export function createRoute(deps = {}) {
  const dbPath = deps.dbPath ?? DEFAULT_DB_PATH
  const request = deps.request ?? globalThis.fetch
  const open = deps.open ?? defaultOpen

  return {
    kind: 'prefix',
    path: API_PREFIX,
    auth: 'required',
    async handler(req, res, peer) {
      if (!peer) return sendJson(res, 401, { error: '未通过身份验证' })
      if (!isLoopback(req?.socket?.remoteAddress)) {
        return sendJson(res, 403, { error: '仅允许本机访问音乐服务' })
      }

      const url = new URL(req.url || '/', 'http://localhost')
      let sub = url.pathname.slice(API_PREFIX.length) || '/'
      if (sub.length > 1 && sub.endsWith('/')) sub = sub.slice(0, -1)
      const method = String(req.method || 'GET').toUpperCase()

      if (sub === '/favorites') {
        if (method !== 'GET') return sendJson(res, 405, { error: '仅支持 GET 请求' })
        try {
          return sendJson(res, 200, { songs: readFavorites(dbPath) })
        } catch (err) {
          return sendJson(res, err?.status || 503, { error: err?.message || '无法读取 LX 收藏' })
        }
      }

      if (sub === '/search') {
        if (method !== 'GET') return sendJson(res, 405, { error: '仅支持 GET 请求' })
        const values = url.searchParams.getAll('q')
        const q = values.length === 1 ? values[0] : ''
        if (values.length !== 1 || !q.trim() || q.length > 100 || CONTROL_RE.test(q)) {
          return sendJson(res, 400, { error: '请输入有效的搜索关键词' })
        }
        const target = 'https://c.y.qq.com/soso/fcgi-bin/client_search_cp?' +
          new URLSearchParams({ w: q, format: 'json', p: '1', n: '30' })
        try {
          const upstream = await request(target, {
            headers: { Referer: 'https://y.qq.com/' },
            redirect: 'error',
            signal: AbortSignal.timeout(10000),
          })
          if (!upstream || !upstream.ok) {
            return sendJson(res, 502, { error: '曲库搜索暂不可用，请稍后重试' })
          }
          const data = await upstream.json()
          const list = data?.code === 0 ? data?.data?.song?.list : null
          if (!Array.isArray(list)) {
            return sendJson(res, 502, { error: '曲库返回异常，请稍后重试' })
          }
          const songs = []
          for (const item of list) {
            const name = cleanText(item?.songname, 200)
            if (!name) continue
            const singer = cleanText(
              Array.isArray(item.singer) ? item.singer.map(s => s?.name).filter(Boolean).join('、') : '',
              200,
            )
            const albumName = cleanText(item?.albumname, 200)
            const interval = formatSeconds(item?.interval)
            const songmid = cleanId(item?.songmid)
            const strMediaMid = cleanId(item?.strMediaMid || item?.media_mid)
            const entry = { name, singer, albumName, interval }
            if (songmid && strMediaMid) {
              const albumMid = cleanId(item?.albummid)
              const albumId = cleanId(item?.albumid != null ? String(item.albumid) : '')
              const sizeNum = Number(item?.size128)
              const size = Number.isFinite(sizeNum) && sizeNum > 0 ? `${(sizeNum / 1024 / 1024).toFixed(2)}MB` : '4.00MB'
              entry.tx = {
                songmid,
                strMediaMid,
                ...(albumMid ? { albumMid } : {}),
                ...(albumId ? { albumId } : {}),
                ...(albumMid ? { img: `https://y.gtimg.cn/music/photo_new/T002R500x500M000${albumMid}.jpg` } : {}),
                types: [{ type: '128k', size }],
              }
            }
            songs.push(entry)
          }
          return sendJson(res, 200, { songs })
        } catch (err) {
          const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError'
          return sendJson(res, isTimeout ? 504 : 502, {
            error: isTimeout ? '搜索超时，请重试' : '曲库搜索暂不可用，请稍后重试',
          })
        }
      }

      if (sub === '/play') {
        if (method !== 'POST') return sendJson(res, 405, { error: '仅支持 POST 请求' })
        const contentType = String(req.headers?.['content-type'] || '').toLowerCase()
        if (!contentType.startsWith('application/json')) {
          return sendJson(res, 415, { error: '仅支持 JSON 请求' })
        }
        let body
        try {
          body = await readJsonBody(req)
        } catch (err) {
          return sendJson(res, err?.status || 400, { error: err?.message || '请求格式无效' })
        }
        const payload = parsePlayPayload(body)
        if (!payload) return sendJson(res, 400, { error: '曲目参数无效' })
        // 命中 QQ 曲目元数据时直接投递 lxmusic://music/play，避免 searchPlay 回落到默认酷我试听片段。
        const deeplink = !payload.playLater && payload.tx
          ? 'lxmusic://music/play?data=' + encodeURIComponent(JSON.stringify({
              name: payload.name,
              singer: payload.singer,
              source: 'tx',
              songmid: payload.tx.songmid,
              ...(payload.tx.img ? { img: payload.tx.img } : {}),
              ...(payload.tx.albumId ? { albumId: payload.tx.albumId } : {}),
              ...(payload.tx.albumMid ? { albumMid: payload.tx.albumMid } : {}),
              albumName: payload.albumName,
              interval: payload.interval,
              strMediaMid: payload.tx.strMediaMid,
              types: payload.tx.types,
            }))
          : 'lxmusic://music/searchPlay?data=' + encodeURIComponent(JSON.stringify({
              name: payload.name,
              singer: payload.singer,
              albumName: payload.albumName,
              interval: payload.interval,
              playLater: payload.playLater,
            }))
        try {
          await open('/usr/bin/open', ['-g', '-b', LX_BUNDLE_ID, deeplink], { shell: false, timeout: 5000 })
          return sendJson(res, 200, { ok: true })
        } catch {
          return sendJson(res, 502, { error: '无法唤起 LX 播放，请确认 LX 已安装' })
        }
      }

      return sendJson(res, 404, { error: '接口不存在' })
    },
  }
}
