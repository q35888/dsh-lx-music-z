import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

test('上方状态行不占位，下方音符排在统计之前，浮层只注册一次', () => {
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  let plugin
  const entries = new Map()
  const react = { useSyncExternalStore: (_sub, get) => get() }
  const loader = { load({id, factory}) {
    assert.equal(id, 'dsh-lx-music-z')
    plugin = factory(name => { assert.equal(name, 'react'); return react })
  } }
  runInNewContext(source, { window: {__ModuleLoader__: loader, location: {hostname: '127.0.0.1'}} })
  const slots = {
    inject(name, mount) { return mount() },
    register(spec, component) {
      assert.ok(!entries.has(spec.name))
      entries.set(spec.name, { ...spec, render: component })
      return () => {}
    },
  }
  plugin.apply({slots})
  const top = entries.get('conversation.input.dock')
  assert.equal(top.order, 40)
  assert.equal(top.render({}), null)
  assert.ok(entries.get('conversation.composer.dock').order < 0)
  assert.equal(entries.get('shell.overlay').render({}), null)
  assert.equal(entries.size, 3)
})

test('切回窗口或页面可见时自动触发 SSE 立即重连，卸载时清理监听', () => {
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  let plugin
  const streams = []
  class FakeStream extends EventTarget {
    constructor(url) { super(); this.url = url; streams.push(this) }
    close() { this.closed = true }
  }
  const winTarget = new EventTarget()
  const docTarget = new EventTarget()
  docTarget.visibilityState = 'visible'
  let subscribeFn
  const react = { useSyncExternalStore: (sub, get) => { if (!subscribeFn) subscribeFn = sub; return get() } }
  const loader = { load({ factory }) { plugin = factory(() => react) } }
  runInNewContext(source, {
    setTimeout,
    clearTimeout,
    window: Object.assign(winTarget, {
      __ModuleLoader__: loader,
      EventSource: FakeStream,
      location: { hostname: '127.0.0.1', protocol: 'http:' },
    }),
    document: docTarget,
  })
  const cleanups = []
  const entries = new Map()
  const slots = {
    inject(_name, mount) { return mount() },
    register(spec, component) { entries.set(spec.name, component); return () => {} },
  }
  plugin.apply({ slots, effect(fn) { const stop = fn(); if (stop) cleanups.push(stop) } })
  entries.get('conversation.input.dock')({})
  const unsub = subscribeFn(() => {})
  assert.equal(streams.length, 1)
  streams[0].dispatchEvent(new Event('error'))
  winTarget.dispatchEvent(new Event('focus'))
  assert.equal(streams.length, 2)
  streams[1].dispatchEvent(new Event('error'))
  docTarget.dispatchEvent(new Event('visibilitychange'))
  assert.equal(streams.length, 3)
  for (const stop of cleanups) stop()
  streams[2].dispatchEvent(new Event('error'))
  winTarget.dispatchEvent(new Event('focus'))
  assert.equal(streams.length, 3)
  unsub()
})
