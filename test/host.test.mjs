import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { apply, inject } from '../index.js'
import { createRoute } from '../src/host.js'

const song = { name: '枫', singer: '周杰伦', albumName: '十一月的萧邦', interval: '04:35' }

async function call(route, path, { method = 'GET', peer = {}, ip = '127.0.0.1', body, type = 'application/json' } = {}) {
  const bytes = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body ?? {}))
  const req = Object.assign(Readable.from([bytes.subarray(0, 11), bytes.subarray(11)]), {
    url: '/api/lx-music' + path, method, headers: { 'content-type': type }, socket: { remoteAddress: ip },
  })
  const headers = {}
  const res = {
    setHeader(key, value) { headers[key.toLowerCase()] = value },
    end(data) { this.data = JSON.parse(data) },
  }
  await route.handler(req, res, peer)
  assert.equal(headers['cache-control'], 'no-store')
  assert.match(headers['content-type'], /^application\/json/)
  if (res.statusCode !== 200) assert.match(res.data.error, /[\u4e00-\u9fff]/)
  return { status: res.statusCode, data: res.data }
}

test('使用宿主鉴权和卸载钩子，拒绝无身份、非本机及错误路由', async () => {
  let route, dispose
  apply({
    effect(fn) { dispose = fn() },
    webServer: { register(entry) { route = entry; return () => { route = null } } },
  })
  assert.deepEqual(inject, ['webServer'])
  assert.equal(route.kind, 'prefix')
  assert.equal(route.path, '/api/lx-music')
  assert.equal(route.auth, 'required')
  assert.equal((await call(route, '/favorites', { peer: null })).status, 401)
  assert.equal((await call(route, '/favorites', { ip: '192.168.1.10' })).status, 403)
  assert.equal((await call(route, '/favorites', { ip: null })).status, 403)
  assert.equal((await call(route, '/no-such-path', { ip: '::1' })).status, 404)
  assert.equal((await call(route, '/play', { ip: '::ffff:127.0.0.1' })).status, 405)
  dispose()
  assert.equal(route, null)
})

test('只读 love 收藏：缺库不建库，空库返回空列表，按 LX 顺序且仅输出歌曲字段', async t => {
  const dbPath = join(realpathSync(tmpdir()), `dsh-lx-${randomUUID()}.db`)
  t.after(() => { if (existsSync(dbPath) && realpathSync(dbPath) === dbPath) unlinkSync(dbPath) })
  const route = createRoute({ dbPath })
  assert.equal((await call(route, '/favorites')).status, 503)
  assert.equal(existsSync(dbPath), false)
  const db = new DatabaseSync(dbPath)
  try {
    db.exec(`CREATE TABLE my_list_music_info(id TEXT, listId TEXT, name TEXT, singer TEXT, interval TEXT, meta TEXT);
      CREATE TABLE my_list_music_info_order(listId TEXT, musicInfoId TEXT, "order" INTEGER);
      INSERT INTO my_list_music_info VALUES ('1','other','别的歌单','歌手','01:01','{}');
      INSERT INTO my_list_music_info_order VALUES ('other','1',0);`)
    assert.deepEqual(await call(route, '/favorites'), { status: 200, data: { songs: [] } })
    db.exec(`INSERT INTO my_list_music_info VALUES
      ('1','love','另一首','歌手',NULL,'{}'),
      ('2','love','枫','周杰伦','04:35','{"albumName":"十一月的萧邦","extra":"字段"}');
      INSERT INTO my_list_music_info_order VALUES ('love','1',2),('love','2',1);`)
  } finally { db.close() }
  const before = readFileSync(dbPath)
  assert.deepEqual(await call(route, '/favorites'), { status: 200, data: { songs: [
    song, { name: '另一首', singer: '歌手', albumName: '', interval: '' },
  ] } })
  assert.deepEqual(readFileSync(dbPath), before)
})

test('仅向 QQ 元数据接口发送一次编码后的关键词，限制长度、返回字段与时长格式', async () => {
  let count = 0
  const route = createRoute({ request: async (url, options) => {
    count++
    const target = new URL(url)
    assert.equal(target.origin + target.pathname, 'https://c.y.qq.com/soso/fcgi-bin/client_search_cp')
    assert.deepEqual(Object.fromEntries(target.searchParams), { w: '枫 & 周杰伦', format: 'json', p: '1', n: '30' })
    assert.ok(options.signal instanceof AbortSignal)
    assert.equal(options.redirect, 'error')
    return Response.json({ code: 0, data: { song: { list: [
      { songname: song.name, albumname: song.albumName, singer: [{ name: song.singer }], interval: 275, other: 1 },
    ] } } })
  } })
  for (const q of ['', '%20', 'a'.repeat(200), 'x%00y', 'a&q=b']) {
    assert.equal((await call(route, '/search?q=' + q)).status, 400)
  }
  assert.deepEqual(await call(route, '/search?q=枫%20%26%20周杰伦'), { status: 200, data: { songs: [song] } })
  assert.equal(count, 1)
})

test('离线、超时和异常响应均以中文报错，不泄露原始错误', async () => {
  for (const [request, status] of [
    [async () => { throw new Error('network detail') }, 502],
    [async () => { throw new DOMException('timeout', 'TimeoutError') }, 504],
    [async () => new Response('network detail', { status: 503 }), 502],
    [async () => Response.json({ code: 1 }), 502],
  ]) {
    const result = await call(createRoute({ request }), '/search?q=枫')
    assert.equal(result.status, status)
    assert.doesNotMatch(result.data.error, /network detail/)
  }
})

test('点播与稍后播放只向指定 LX 应用传递编码后的白名单字段，不启动真实进程', async () => {
  const calls = []
  const route = createRoute({ open: async (...args) => { calls.push(args) } })
  for (const playLater of [false, true]) {
    const body = { ...song, name: '枫 & 再见？#', playLater }
    const result = await call(route, '/play', { method: 'POST', body, type: 'application/json; charset=utf-8' })
    assert.deepEqual(result, { status: 200, data: { ok: true } })
    const [command, argv, options] = calls.at(-1)
    assert.equal(command, '/usr/bin/open')
    assert.deepEqual(argv.slice(0, 3), ['-g', '-b', 'cn.toside.music.desktop'])
    assert.equal(argv[3], 'lxmusic://music/searchPlay?data=' + encodeURIComponent(JSON.stringify(body)))
    assert.ok(!options.shell && options.timeout > 0)
  }
  assert.equal(calls.length, 2)
})

test('无效 JSON、超限、错误类型、无关字段及非法曲目信息不会交给 LX', async () => {
  let attempts = 0
  const route = createRoute({ open: async () => { attempts++; throw new Error('open failed') } })
  const valid = { ...song, playLater: false }
  const play = (body, type) => call(route, '/play', { method: 'POST', body, type })
  for (const body of ['{', 'null', '[]', {}, song, { ...valid, url: 'other:' }, { ...valid, name: ' ' },
    { ...valid, singer: [1] }, { ...valid, albumName: '\n' }, { ...valid, name: 'a'.repeat(600) },
    { ...valid, interval: '04:99' }, { ...valid, playLater: 1 }]) {
  assert.equal((await play(body)).status, 400)
  }
  assert.equal((await play('a'.repeat(9000))).status, 413)
  assert.equal((await play(valid, 'text/plain')).status, 415)
  assert.equal(attempts, 0)
  assert.equal((await play(valid)).status, 502)
  assert.equal(attempts, 1)
})

test('携带 QQ 曲目元数据时立即点播直发 lxmusic://music/play，收藏与搜索自动透传 tx 字段', async t => {
  const dbPath = join(realpathSync(tmpdir()), `dsh-lx-tx-${randomUUID()}.db`)
  t.after(() => { if (existsSync(dbPath) && realpathSync(dbPath) === dbPath) unlinkSync(dbPath) })
  const db = new DatabaseSync(dbPath)
  try {
    db.exec(`CREATE TABLE my_list_music_info(id TEXT, listId TEXT, name TEXT, singer TEXT, interval TEXT, meta TEXT);
      CREATE TABLE my_list_music_info_order(listId TEXT, musicInfoId TEXT, "order" INTEGER);
      INSERT INTO my_list_music_info VALUES
        ('tx_0001loOV0GSHDS','love','Melody','陶喆','04:29','{"songId":"0001loOV0GSHDS","albumName":"黑色柳丁","picUrl":"https://y.gtimg.cn/music/photo_new/T002R500x500M000001mvhPh0qevad.jpg","strMediaMid":"004eEwnL00lOU9","albumMid":"001mvhPh0qevad","albumId":"663","qualitys":[{"type":"128k","size":"4.11MB"}]}'),
        ('kw_270878947','love','年少的你啊','浩然H.R','03:00','{"songId":270878947,"albumName":"年少的你啊","picUrl":null}');
      INSERT INTO my_list_music_info_order VALUES ('love','tx_0001loOV0GSHDS',0),('love','kw_270878947',1);`)
  } finally { db.close() }

  const calls = []
  const route = createRoute({
    dbPath,
    open: async (...args) => { calls.push(args) },
    request: async url => {
      assert.equal(new URL(url).origin + new URL(url).pathname, 'https://c.y.qq.com/soso/fcgi-bin/client_search_cp')
      return Response.json({ code: 0, data: { song: { list: [{
        songname: 'Melody', albumname: '黑色柳丁', albumid: 663, albummid: '001mvhPh0qevad',
        singer: [{ name: '陶喆' }], interval: 269, songmid: '0001loOV0GSHDS', strMediaMid: '004eEwnL00lOU9', size128: 4305179,
      }] } } })
    },
  })

  const fav = await call(route, '/favorites')
  assert.equal(fav.status, 200)
  assert.equal(fav.data.songs.length, 2)
  assert.deepEqual(fav.data.songs[0].tx, {
    songmid: '0001loOV0GSHDS', strMediaMid: '004eEwnL00lOU9',
    albumMid: '001mvhPh0qevad', albumId: '663',
    img: 'https://y.gtimg.cn/music/photo_new/T002R500x500M000001mvhPh0qevad.jpg',
    types: [{ type: '128k', size: '4.11MB' }],
  })
  assert.equal(fav.data.songs[1].tx, undefined)

  const searched = await call(route, '/search?q=Melody')
  assert.equal(searched.status, 200)
  assert.equal(searched.data.songs[0].tx.songmid, '0001loOV0GSHDS')

  // 立即点播带 tx 时走 lxmusic://music/play，加入待播则仍走 searchPlay
  const playNow = await call(route, '/play', { method: 'POST', body: { ...fav.data.songs[0], playLater: false } })
  assert.equal(playNow.status, 200)
  assert.match(calls[0][1][3], /^lxmusic:\/\/music\/play\?data=/)
  const playPayload = JSON.parse(decodeURIComponent(calls[0][1][3].split('?data=')[1]))
  assert.equal(playPayload.source, 'tx')
  assert.equal(playPayload.songmid, '0001loOV0GSHDS')
  assert.equal(playPayload.strMediaMid, '004eEwnL00lOU9')

  const playLater = await call(route, '/play', { method: 'POST', body: { ...fav.data.songs[0], playLater: true } })
  assert.equal(playLater.status, 200)
  assert.match(calls[1][1][3], /^lxmusic:\/\/music\/searchPlay\?data=/)

  // 非法 tx 字段必须拒绝
  const badTx = await call(route, '/play', { method: 'POST', body: { ...song, playLater: false, tx: { songmid: 'bad mid!', strMediaMid: '004' } } })
  assert.equal(badTx.status, 400)
})
