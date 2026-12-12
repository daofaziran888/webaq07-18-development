import { readFile } from 'node:fs/promises'
import { SourceMap } from 'node:module'
import { findOriginal } from '/workspace/frontend/src/diagnostic/core.ts'

const pkg = process.argv[2]
const mapPath = process.argv[3]
const map = JSON.parse(await readFile(`${pkg}/${mapPath}`, 'utf8'))
const sm = new SourceMap(map)
// 每行抽取若干列，单次解析、少量调用。
const points = []
for (let l = 0; l < map.mappings.split(';').length; l += 1) {
  for (const c of [0, 1, 5, 30, 120, 400, 1000]) points.push([l, c])
}
let same = 0
let diff = 0
const examples = []
for (const [l, c] of points) {
  const b = sm.findEntry(l, c)
  const bk = b && b.originalSource
    ? { source: b.originalSource, line: b.originalLine + 1, column: b.originalColumn + 1 }
    : null
  const mine = findOriginal(map, l, c)
  if (JSON.stringify(bk) === JSON.stringify(mine)) same += 1
  else {
    diff += 1
    if (examples.length < 5) examples.push({ l: l + 1, c: c + 1, node: bk, mine })
  }
}
console.log('same', same, 'diff', diff)
if (examples.length) console.log(JSON.stringify(examples, null, 1))
