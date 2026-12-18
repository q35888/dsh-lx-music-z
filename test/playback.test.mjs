import test from 'node:test'
import assert from 'node:assert/strict'
import { createPlayer, formatTime, parseLrc, activeLine, control, lyricCue } from '../src/playback.js'

function fixture() {
  const connections = []
  class Stream extends EventTarget {
    constructor(url) { super(); this.url = url; connections.push(this) }
    fire(key, data) { this.dispatchEvent(new MessageEvent(key, { data: JSON.stringify(data) })) }
    close() { this.closed = true }
  }
  const player = createPlayer(Stream, '127.0.0.1')
  const stop = player.subscribe(() => {})
  return { player, connections, stop, stream: connections[0] }
}

test('只接受 playing 且有歌名；所有非播放状态立即隐藏', () => {
  const { player, stream, stop } = fixture()
  assert.equal(player.getSnapshot(), null)
  stream.fire('status', 'playing')
  assert.equal(player.getSnapshot(), null)
  stream.fire('name', '枫')
  stream.fire('singer', '周杰伦')
  stream.fire('duration', 275.6)
  stream.fire('progress', 13.5)
  assert.equal(player.getSnapshot().name, '枫')
  assert.equal(player.getSnapshot().progress, 13)
  for (const state of ['paused', 'stoped', 'stopped', 'error', 'loading', null]) {
    stream.fire('status', state)
    assert.equal(player.getSnapshot(), null)
    stream.fire('status', 'playing')
    assert.equal(player.getSnapshot().singer, '周杰伦')
  }
  stop()
})

test('切歌清理旧词；断线立即消失；同一页面始终只有一个订阅，最后一处卸载后释放', () => {
  const { player, stream, connections, stop } = fixture()
  const other = player.subscribe(() => {})
  assert.equal(connections.length, 1)
  assert.match(stream.url, /^http:\/\/127\.0\.0\.1:23330\/subscribe-player-status\?filter=/)
  stream.fire('name', 'A'); stream.fire('status', 'playing'); stream.fire('singer', 'S')
  stream.fire('lyric', '[00:02]before'); stream.fire('lyricLineText', 'before')
  stream.fire('name', 'B')
  assert.equal(player.getSnapshot().line, '')
  assert.deepEqual(player.getSnapshot().lines, [])
  stop(); assert.ok(!stream.closed)
  stream.dispatchEvent(new Event('error'))
  assert.equal(player.getSnapshot(), null)
  other(); assert.ok(stream.closed)
  stream.fire('name', 'late'); stream.fire('status', 'playing')
  assert.equal(player.getSnapshot(), null)
  const unsub = player.subscribe(() => {})
  assert.equal(connections.length, 2)
  unsub()
})

test('仅本机页面及桌面专用 dsh-app://app 可建立播放订阅', () => {
  let count = 0
  class Fake extends EventTarget { constructor() { super(); count++ } close() {} }
  for (const [host, protocol] of [['other.example','https:'], ['app','http:'], ['other','dsh-app:']]) {
    const p = createPlayer(Fake, host, protocol)
    p.subscribe(() => {})()
    assert.equal(p.getSnapshot(), null)
  }
  assert.equal(count, 0)
  createPlayer(Fake, 'app', 'dsh-app:').subscribe(() => {})()
  assert.equal(count, 1)
})

test('初始化时当前行可能先于整首歌词，收到 LRC 后仍沿用 LX 当前行', () => {
  const {stream, player, stop} = fixture()
  stream.fire('status', 'playing'); stream.fire('name', 'A')
  stream.fire('lyricLineText', '当前句'); stream.fire('lyric', '[00:03]当前句')
  assert.equal(player.getSnapshot().line, '当前句')
  stop()
})

test('歌词支持多时间戳、偏移、毫秒、空行与重复句，优先采用 LX 当前句', () => {
  const lines = parseLrc('[offset:100]\n[ar:s]\n[00:01.10][00:03.100]甲\n[00:02.5]乙\n[00:02.8]\n[00:05]丙')
  assert.deepEqual(lines.map(l => l.text), ['甲','乙','甲','丙'])
  assert.equal(activeLine(lines, 0, ''), -1)
  assert.equal(activeLine(lines, 1, ''), 0)
  assert.equal(activeLine(lines, 2.5, ''), 1)
  assert.equal(activeLine(lines, 2, '乙'), 1)
  assert.equal(activeLine(lines, 3, '甲'), 2)
  assert.equal(activeLine([], 1, 'unknown'), -1)
  assert.equal(formatTime(3601.4), '1:00:01')
  assert.equal(formatTime(-1), '0:00')
  assert.equal(formatTime(NaN), '0:00')
})

test('收起时和全文共用当前句：实时优先，缺失时按时间补齐，不重复歌名', () => {
  const track = { name: '曲名', singer: '歌手', lines: parseLrc('[00:00]曲名 - 歌手\n[00:08.1]第一句\n[00:10.5]第二句'), progress: 0, line: '' }
  assert.deepEqual(lyricCue(track), { index: 0, text: '' })
  track.progress = 9
  assert.deepEqual(lyricCue(track), { index: 1, text: '第一句' })
  track.line = '第二句'
  assert.deepEqual(lyricCue(track), { index: 2, text: '第二句' })
  track.lines = []
  assert.deepEqual(lyricCue(track), { index: -1, text: '第二句' })
  track.line = ''
  assert.deepEqual(lyricCue(track), { index: -1, text: '' })
})

test('暂停仍保留面板曲目和收藏状态，断线清空，状态行始终隐藏', () => {
  const {player, stream, stop} = fixture()
  stream.fire('name', '雨'); stream.fire('status', 'paused'); stream.fire('collect', true)
  assert.equal(player.getSnapshot(), null)
  assert.equal(player.getTrack().name, '雨')
  assert.equal(player.getTrack().collect, true)
  stream.fire('collect', false)
  assert.equal(player.getTrack().collect, false)
  stream.dispatchEvent(new Event('error'))
  assert.equal(player.getTrack(), null)
  stop()
})

test('切歌按 LX 实际顺序先推 collect 再推 name/singer 时保留新曲目的收藏状态', () => {
  const { player, stream, stop } = fixture()
  stream.fire('status', 'playing')
  stream.fire('collect', false)
  stream.fire('name', '曲一')
  stream.fire('singer', '甲')
  assert.equal(player.getTrack().collect, false)
  stream.fire('collect', true)
  stream.fire('name', '曲二')
  stream.fire('singer', '乙')
  assert.equal(player.getTrack().collect, true)
  stream.fire('collect', true)
  stream.fire('name', '曲二')
  stream.fire('singer', '丙')
  assert.equal(player.getTrack().collect, true)
  stream.fire('collect', false)
  stream.fire('name', '曲三')
  stream.fire('singer', '丁')
  assert.equal(player.getTrack().collect, false)
  stop()
})

test('控制限于明确动作及有效进度，不重试、不携带凭据、不跟随跳转', async () => {
  const requests = []
  const fetcher = async (url, init) => { requests.push(url); assert.equal(init.credentials, 'omit'); assert.equal(init.redirect, 'error'); return { ok: true } }
  for (const key of ['prev', 'pause', 'next', 'play', 'collect', 'uncollect']) await control(key, fetcher)
  await control('seek', fetcher, 33.5)
  await assert.rejects(control('seek', fetcher, -1))
  await assert.rejects(control('seek', fetcher, NaN))
  await assert.rejects(control('seek', fetcher, '1&x=100'))
  await assert.rejects(control('constructor', fetcher))
  assert.deepEqual(requests, ['skip-prev', 'pause', 'skip-next', 'play', 'collect', 'uncollect', 'seek?offset=33.5'].map(path => 'http://127.0.0.1:23330/' + path))
  await assert.rejects(control('pause', async () => ({ok:false})))
})

test('断线退避期间调用 reconnect 可立即重连，已连接时不重复建连', () => {
  const { player, stream, connections, stop } = fixture()
  player.reconnect()
  assert.equal(connections.length, 1)
  stream.dispatchEvent(new Event('error'))
  assert.equal(connections.length, 1)
  player.reconnect()
  assert.equal(connections.length, 2)
  player.reconnect()
  assert.equal(connections.length, 2)
  stop()
})
