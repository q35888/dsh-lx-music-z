import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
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
  const route = createRoute({ open: async (...args) => { calls.push(args) }, probe: async () => true })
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
  const route = createRoute({ open: async () => { attempts++; throw new Error('open failed') }, probe: async () => true })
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
    probe: async () => true,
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

test('LX 未启动时点播先后台拉起并等待开放 API 就绪后再发深链，超时返回 503', async () => {
  const calls = []
  let checks = 0
  const route = createRoute({
    open: async (...args) => { calls.push(args) },
    probe: async () => {
      checks++
      return checks >= 3
    },
    sleep: async () => {},
    readyPollMs: 1,
    readyTimeoutMs: 500,
  })
  const res = await call(route, '/play', { method: 'POST', body: { ...song, playLater: false } })
  assert.deepEqual(res, { status: 200, data: { ok: true, launched: true } })
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0][1], ['-g', '-b', 'cn.toside.music.desktop'])
  assert.deepEqual(calls[1][1].slice(0, 3), ['-g', '-b', 'cn.toside.music.desktop'])
  assert.match(calls[1][1][3], /^lxmusic:\/\/music\/searchPlay\?data=/)

  const timeoutCalls = []
  const timeoutRoute = createRoute({
    open: async (...args) => { timeoutCalls.push(args) },
    probe: async () => false,
    sleep: async () => new Promise(resolve => setTimeout(resolve, 5)),
    readyPollMs: 5,
    readyTimeoutMs: 15,
  })
  const timeoutRes = await call(timeoutRoute, '/play', { method: 'POST', body: { ...song, playLater: false } })
  assert.equal(timeoutRes.status, 503)
  assert.equal(timeoutCalls.length, 1)
})

test('POST /launch 校验参数，支持拉起 LX 并按需恢复播放', async () => {
  const calls = []
  const lxHits = []
  let checks = 0
  const route = createRoute({
    open: async (...args) => { calls.push(args) },
    probe: async () => (++checks >= 2),
    lxFetch: async (url, init) => { lxHits.push({ url, init }); return { ok: true } },
    sleep: async () => {},
  })
  assert.equal((await call(route, '/launch', { method: 'GET' })).status, 405)
  assert.equal((await call(route, '/launch', { method: 'POST', body: {}, type: 'text/plain' })).status, 415)
  assert.equal((await call(route, '/launch', { method: 'POST', body: { play: 1 } })).status, 400)
  assert.equal((await call(route, '/launch', { method: 'POST', body: { extra: true } })).status, 400)

  const launched = await call(route, '/launch', { method: 'POST', body: { play: true } })
  assert.deepEqual(launched, { status: 200, data: { ok: true, launched: true } })
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0][1], ['-g', '-b', 'cn.toside.music.desktop'])
  assert.equal(lxHits.length, 1)
  assert.equal(lxHits[0].url, 'http://127.0.0.1:23330/play')

  const already = await call(route, '/launch', { method: 'POST', body: { play: false } })
  assert.deepEqual(already, { status: 200, data: { ok: true } })
  assert.equal(calls.length, 1)
  assert.equal(lxHits.length, 1)
})

test('元数据清洗支持数字 HTML 实体与空白归一化，搜索透传 128k/320k/flac 多音质', async () => {
  const route = createRoute({
    request: async () => Response.json({
      code: 0,
      data: {
        song: {
          list: [{
            songname: '晴天&#40;Live&#41;\t',
            albumname: '叶惠美\n精选',
            singer: [{ name: '周杰伦' }, { name: 'A&#38;B' }],
            interval: 269,
            songmid: '0039MnYb0qxYhV',
            strMediaMid: '0039MnYb0qxYhV',
            albummid: '000MkMni19ClKG',
            size128: 4194304,
            size320: 10485760,
            sizeflac: 31457280,
          }],
        },
      },
    }),
  })
  const res = await call(route, '/search?q=晴天')
  assert.equal(res.status, 200)
  assert.equal(res.data.songs.length, 1)
  assert.equal(res.data.songs[0].name, '晴天(Live)')
  assert.equal(res.data.songs[0].singer, '周杰伦、A&B')
  assert.equal(res.data.songs[0].albumName, '叶惠美 精选')
  assert.deepEqual(res.data.songs[0].tx.types, [
    { type: '128k', size: '4.00MB' },
    { type: '320k', size: '10.00MB' },
    { type: 'flac', size: '30.00MB' },
  ])
})

test('非 QQ 源收藏（kw/mg/kg）透传 lx 元数据并直发 lxmusic://music/play，非法字段返回 400', async t => {
  const dbPath = join(realpathSync(tmpdir()), `dsh-lx-multi-${randomUUID()}.db`)
  t.after(() => { if (existsSync(dbPath) && realpathSync(dbPath) === dbPath) unlinkSync(dbPath) })
  const db = new DatabaseSync(dbPath)
  try {
    db.exec(`CREATE TABLE my_list_music_info(id TEXT, listId TEXT, name TEXT, singer TEXT, interval TEXT, meta TEXT);
      CREATE TABLE my_list_music_info_order(listId TEXT, musicInfoId TEXT, "order" INTEGER);
      INSERT INTO my_list_music_info VALUES
        ('mg_1140505222','love','圣诞星','周杰伦','03:02','{"songId":"1140505222","albumName":"圣诞星","picUrl":"http://d.musicapp.migu.cn/cover.webp","qualitys":[{"type":"128k","size":"2.79 MiB"},{"type":"flac","size":"18.93 MiB"}],"albumId":"1140505221","copyrightId":"60054704965","lrcUrl":"https://d.musicapp.migu.cn/lrc"}'),
        ('kw_270878947','love','年少的你啊','浩然H.R','03:00','{"songId":270878947,"albumName":"年少的你啊","picUrl":"http://img1.kuwo.cn/a.jpg","qualitys":[{"type":"128k","size":"2.76MB"},{"type":"320k","size":"6.9MB"}],"albumId":37150117}'),
        ('kg_555_abc123','love','稻香','周杰伦','03:43','{"songId":"555","albumName":"魔杰座","hash":"abc123","qualitys":[{"type":"128k","size":"3.4MB","hash":"h128"}]}');
      INSERT INTO my_list_music_info_order VALUES ('love','mg_1140505222',0),('love','kw_270878947',1),('love','kg_555_abc123',2);`)
  } finally { db.close() }

  const calls = []
  const route = createRoute({ dbPath, open: async (...args) => { calls.push(args) }, probe: async () => true })
  const fav = await call(route, '/favorites')
  assert.equal(fav.status, 200)
  assert.equal(fav.data.songs[0].lx.source, 'mg')
  assert.equal(fav.data.songs[0].lx.copyrightId, '60054704965')
  assert.equal(fav.data.songs[1].lx.source, 'kw')
  assert.equal(fav.data.songs[1].lx.songmid, '270878947')
  assert.equal(fav.data.songs[2].lx.source, 'kg')
  assert.equal(fav.data.songs[2].lx.hash, 'abc123')

  for (const item of fav.data.songs) {
    const res = await call(route, '/play', { method: 'POST', body: { ...item, playLater: false } })
    assert.equal(res.status, 200)
    const deeplink = calls.at(-1)[1][3]
    assert.match(deeplink, /^lxmusic:\/\/music\/play\?data=/)
    const sent = JSON.parse(decodeURIComponent(deeplink.split('?data=')[1]))
    assert.equal(sent.source, item.lx.source)
    assert.equal(sent.songmid, item.lx.songmid)
  }
  assert.equal(calls.length, 3)

  for (const badLx of [
    { source: 'local', songmid: '1', types: [{ type: '128k', size: '1MB' }] },
    { source: 'mg', songmid: '1', types: [{ type: '128k', size: '1MB' }] },
    { source: 'kg', songmid: '1', hash: 'abc', types: [{ type: '128k', size: '1MB' }] },
    { source: 'kw', songmid: 'bad id!', types: [{ type: '128k', size: '1MB' }] },
  ]) {
    assert.equal((await call(route, '/play', { method: 'POST', body: { ...song, playLater: false, lx: badLx } })).status, 400)
  }
})

test('LX 配置明确关闭 openAPI.enable 时冷启动快速返回 503，不拉起应用也不空等轮询', async t => {
  const configPath = join(realpathSync(tmpdir()), `dsh-lx-cfg-${randomUUID()}.json`)
  writeFileSync(configPath, JSON.stringify({ setting: { 'openAPI.enable': false } }))
  t.after(() => { if (existsSync(configPath) && realpathSync(configPath) === configPath) unlinkSync(configPath) })

  let opens = 0
  const route = createRoute({
    configPath,
    open: async () => { opens++ },
    probe: async () => false,
  })
  const resPlay = await call(route, '/play', { method: 'POST', body: { ...song, playLater: false } })
  assert.equal(resPlay.status, 503)
  assert.match(resPlay.data.error, /开放 API/)
  const resLaunch = await call(route, '/launch', { method: 'POST', body: { play: true } })
  assert.equal(resLaunch.status, 503)
  assert.equal(opens, 0)
})
