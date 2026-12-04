/* Copyright © 2024 Richard Rodger, MIT License. */

import { describe, test } from 'node:test'
import assert from 'node:assert/strict'

import Seneca from 'seneca'
import type {} from '@seneca/entity'
import SenecaMsgTest from 'seneca-msg-test'

import Audit from '..'
import AuditMessages from './audit.messages'

type AuditRecord = { meta: any; msg: Record<string, any> }

describe('audit', () => {
  test('happy', async () => {
    assert.ok(null != Audit)

    const seneca = Seneca({ legacy: false }).test().use(Audit)
    await seneca.ready()
  })

  test('messages', async () => {
    const seneca = Seneca({ legacy: false }).test().use(Audit)
    await SenecaMsgTest(seneca, AuditMessages)()
  })

  test('basic', async () => {
    const seneca = Seneca({ legacy: false }).test().use(Audit)
    await seneca.ready()
    assert.ok(null != seneca.find_plugin('Audit'))
  })

  test('intercept', async () => {
    const records: AuditRecord[] = []

    const seneca = Seneca({ legacy: false })
      .test()
      .use(Audit, {
        active: true,

        auditCallback: function (data: AuditRecord) {
          records.push(data)
        },

        intercept: {
          'c:1': { include: ['c', 'x'], exclude: [] },
          'b:1': { include: ['b', 'x'], exclude: [] },
          'a:1': { include: '*', exclude: ['y'] },
        },
      })

      .message('a:1', async function a1(msg) {
        return { x: 1 + msg.x }
      })

      .message('b:1', async function b1(msg) {
        await this.post('a:1', { x: msg.x })
        return { x: 2 * msg.x }
      })

      .message('c:1', async function c1_0(msg) {
        await this.post('a:1', { x: msg.x })
        await this.post('b:1', { x: msg.x })
        return { x: 0.5 * msg.x }
      })

      // The prior call of c:1 is not recorded.
      .message('c:1', async function c1_1(msg) {
        return this.prior({ ...msg, x: msg.x + 1 })
      })

      .message('d:1', async function d1(msg) {
        return { x: msg.x }
      })

    await seneca.ready()

    assert.deepEqual(await seneca.post('c:1', { x: 2, z: 3 }), { x: 1.5 })

    // Not intercepted.
    assert.deepEqual(await seneca.post('d:1', { x: 4 }), { x: 4 })

    // Include '*' with exclude.
    assert.deepEqual(await seneca.post('a:1', { x: 5, y: 6, w: 7 }), { x: 6 })

    const msgs = records.map((r) => r.msg)
    assert.equal(msgs.length, 5)

    // Only the include list is recorded.
    assert.deepEqual(msgs[0], { c: 1, x: 2 })

    // Calls made inside the prior action are recorded.
    assert.equal(msgs[1].a, 1)
    assert.equal(msgs[1].x, 3)
    assert.deepEqual(msgs[2], { b: 1, x: 3 })
    assert.equal(msgs[3].a, 1)
    assert.equal(msgs[3].x, 3)

    assert.equal(msgs[4].a, 1)
    assert.equal(msgs[4].x, 5)
    assert.equal(msgs[4].w, 7)
    assert.ok(null == msgs[4].y)

    for (const r of records) {
      assert.equal(typeof r.meta.pattern, 'string')
    }

    assert.equal(seneca.export('Audit/raw')().active, true)
  })

  test('inactive', async () => {
    const records: AuditRecord[] = []

    const seneca = Seneca({ legacy: false })
      .test()
      .use(Audit, {
        auditCallback: function (data: AuditRecord) {
          records.push(data)
        },
        intercept: {
          'a:1': { include: '*' },
        },
      })
      .message('a:1', async function a1(msg) {
        return { x: 1 + msg.x }
      })

    await seneca.ready()

    assert.deepEqual(await seneca.post('a:1', { x: 1 }), { x: 2 })
    assert.equal(records.length, 0)
  })

  test('ignore', async () => {
    const records: AuditRecord[] = []

    const seneca = Seneca({ legacy: false })
      .test()
      .use(Audit, {
        active: true,

        // A list of any length, with string and object patterns.
        ignore: ['plugin: define', 'plugin: init', 'a:1,x:2', { a: 1, x: 3 }],

        auditCallback: function (data: AuditRecord) {
          records.push(data)
        },
        intercept: {
          'a:1': { include: ['a', 'x'] },
        },
      })
      .message('a:1', async function a1(msg) {
        return { x: 1 + msg.x }
      })

    await seneca.ready()

    assert.equal(seneca.find_plugin('Audit')?.options.ignore.length, 4)

    await seneca.post('a:1', { x: 1 })
    await seneca.post('a:1', { x: 2 })
    await seneca.post('a:1', { x: 3 })
    await seneca.post('a:1', { x: 4 })

    assert.deepEqual(records.map((r) => r.msg), [
      { a: 1, x: 1 },
      { a: 1, x: 4 },
    ])
  })

  test('ignore-default', async () => {
    const seneca = Seneca({ legacy: false }).test().use(Audit)
    await seneca.ready()
    assert.deepEqual(seneca.find_plugin('Audit')?.options.ignore, [
      'plugin: define',
      'plugin: init',
    ])

    const s1 = Seneca({ legacy: false }).test().use(Audit, { ignore: [] })
    await s1.ready()
    assert.deepEqual(s1.find_plugin('Audit')?.options.ignore, [])
  })

  test('entity', async () => {
    const records: AuditRecord[] = []

    const seneca = Seneca({ legacy: false })
      .test()
      .use('@seneca/entity', { mem_store: true })
      .use(Audit, {
        active: true,
        auditCallback: function (data: AuditRecord) {
          records.push(data)
        },
        intercept: {
          'sys:entity,base:sys,name:item,cmd:save': {
            include: '*',
            exclude: [],
          },
        },
      })

    await seneca.ready()

    await seneca.entity('sys/item').save$({ who: 'alice' })
    await seneca.entity('sys/item').data$({ who: 'bob' }).save$()
    await seneca.entity('sys/other').save$({ who: 'carol' })

    assert.equal(records.length, 2)
    assert.deepEqual(records.map((r) => r.msg.ent.data$(false).who), [
      'alice',
      'bob',
    ])
    assert.partialDeepStrictEqual(records[0].msg.ent.canon$({ object: true }), {
      base: 'sys',
      name: 'item',
    })
  })
})
