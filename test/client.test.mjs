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
    assert.equal(id, 'dsh-lx-music')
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
