/**
 * Offline parser tests for the keyless mobile 360 search fallback.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { parseSo360MobileSearchResponse } from '../../../src/plugins/websearch'

const SAMPLE = `
<div data-pcurl="https://cs.njupt.edu.cn/2017/0522/c1982a110389/page.htm" class="g-card res-list sumext-tpl-image-multi mso">
  <a class=alink href="https://m.so.com/jump?u=https%3A%2F%2Fcs.njupt.edu.cn%2F2017%2F0522%2Fc1982a110389%2Fpage.htm&m=1"><h3 class="res-title"> 方旭明博士 <em>2017年5月24日</em> 青年博士论坛预告 </h3></a>
  <div class="res-con"><div class="summary sumext-line-3"> 题目:基于自适应卡尔曼滤波器… </div></div>
</div>
<div data-pcurl="https://example.com/two" class="g-card res-list og">
  <a class=alink href="https://m.so.com/jump?u=https%3A%2F%2Fexample.com%2Ftwo"><h3 class="res-title">第二条结果</h3></a>
  <p class="g-main summary">第二条摘要</p>
</div>
<div class="g-card res-list og" data-pcurl="https://example.com/dup">
  <h3 class="res-title">重复</h3><div class="summary">x</div>
</div>
<div class="g-card res-list og" data-pcurl="https://example.com/dup">
  <h3 class="res-title">重复</h3><div class="summary">x</div>
</div>
`

void test('so360 mobile parser extracts data-pcurl URLs, titles and summaries', () => {
  const results = parseSo360MobileSearchResponse(SAMPLE)
  assert.equal(results.length, 3)
  assert.equal(
    results[0]?.url,
    'https://cs.njupt.edu.cn/2017/0522/c1982a110389/page.htm',
  )
  assert.match(results[0]?.title ?? '', /方旭明博士/)
  assert.match(results[0]?.snippet ?? '', /自适应卡尔曼滤波器/)
  assert.equal(results[1]?.url, 'https://example.com/two')
  assert.equal(results[1]?.title, '第二条结果')
  assert.equal(results[1]?.snippet, '第二条摘要')
})

void test('so360 mobile parser decodes jump links when data-pcurl is missing', () => {
  const html =
    '<div class="g-card res-list"><a href="https://m.so.com/jump?u=https%3A%2F%2Fexample.com%2Fa%3Fx%3D1"><h3 class="res-title">A</h3></a><div class="summary">S</div></div>'
  const results = parseSo360MobileSearchResponse(html)
  assert.equal(results[0]?.url, 'https://example.com/a?x=1')
})
