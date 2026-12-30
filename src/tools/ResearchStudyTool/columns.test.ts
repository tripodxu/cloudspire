import { expect, test } from 'bun:test'
import { computeColumn, inspectTable, scoreTable, sharedTableSample } from './columns.js'

const daily = 'site\tdate\tobs\test\tbase\nX\t1\t0\t1\t2\nY\t1\t5\t3\t5\nY\t2\t-999\t0\t2\nY\t3\t2\tNA\t1\nX\t2\t2\t8\t\n'
const columns = { reference: 'obs', estimate: 'est', baseline: 'base', keys: ['site', 'date'], missing: [-999] }

test('the local inventory and paired scores use the same row quality mask without averaging flags', () => {
  const text = 'obs,estimate,qc\n4,5,01\nNA,6,01\n111,100,1\nbad,invalid,02'
  const quality = { column: 'qc', allow: ['01'] }
  const inventory = inspectTable(text, [], quality)
  expect(inventory).toMatchObject({ rows: 4, qualityRejected: 2, columns: [
    { name: 'obs', numeric: true, valid: 1, missing: 1, mean: 4 },
    { name: 'estimate', numeric: true, valid: 2, missing: 0, mean: 5.5 },
    { name: 'qc', numeric: false, valid: 2, missing: 0 },
  ] })
  expect(inventory.columns[2]).not.toHaveProperty('mean')
  const score = scoreTable(text, { reference: 'obs', estimate: 'estimate', quality })
  expect(score).toMatchObject({ qualityRejected: inventory.qualityRejected, valid: 1, missing: 1 })
  expect(inspectTable(text)).not.toHaveProperty('qualityRejected')
  expect(() => inspectTable(text, [], { column: 'unknown', allow: ['01'] })).toThrow()
  expect(inspectTable(text, [], { column: 'qc', allow: ['none'] }))
    .toMatchObject({ rows: 4, qualityRejected: 4, columns: [{ valid: 0, missing: 0 }, { valid: 0, missing: 0 }, { valid: 0, missing: 0 }] })
})

test('an explicit quality mask selects the same exact raw codes for all compared columns', () => {
  const quality = { column: 'qc', allow: ['01', 'G'] }
  const text = [
    'site,date,obs,est,base,qc',
    'A,1,3,3,0,01', 'A,2,90,0,0,1', 'A,3,NA,7,7,', 'A,4,-999,0,0,G',
    'A,5,4,6,5,G', 'A,6,7,9,NA,G', 'A,7,9,0,5,g', 'A,8,9,0,2, G ',
  ].join('\n')
  const stats = scoreTable(text, { ...columns, quality })
  expect(stats).toMatchObject({
    rows: 8, valid: 2, missing: 2, qualityRejected: 4, minimum: 3, maximum: 4,
    paired: { mae: 1 }, baseline: { mae: 2 }, differences: { maximum: { value: 2, row: 5 } },
  })
  expect(JSON.stringify(stats)).not.toContain('qc')
  expect(scoreTable(text, columns)).not.toHaveProperty('qualityRejected')
  expect(() => scoreTable(text.replace('A,2,', 'A,1,'), { ...columns, quality })).toThrow(/duplicate/i)
  expect(() => scoreTable(text, { ...columns, quality: { ...quality, allow: ['Q'] } })).toThrow(/usable/i)
  expect(scoreTable(text.replace(',90,', ',unusable,'), { ...columns, quality })).toEqual(stats)
  expect(() => scoreTable(text.replace(',3,3,', ',corrupt,3,'), { ...columns, quality })).toThrow(/finite/i)
})

test('quality rules require an independent, real column and explicit non-missing, unique text codes', () => {
  const text = 'site,date,obs,est,base,qc\nA,1,1,1,1,1'
  for (const column of ['site', 'date', 'obs', 'est', 'base', 'absent']) {
    expect(() => scoreTable(text, { ...columns, quality: { column, allow: ['1'] } })).toThrow()
  }
  for (const allow of [[], [''], [' '], [' G '], ['NaN'], ['null'], ['N/A'], ['na'], ['1', '1'],
    ['1\n2'], ['x'.repeat(65)], Array.from({ length: 17 }, (_, i) => String(i))]) {
    expect(() => scoreTable(text, { ...columns, quality: { column: 'qc', allow } })).toThrow()
  }
})

test('quality exclusions cannot create a complete calendar or be hidden in the time axis', () => {
  const fields = { reference: 'x', estimate: 'y', quality: { column: 'flag', allow: ['A'] } }
  const text = ['day,x,y,flag', ...Array.from({ length: 28 }, (_, i) =>
    '2019-02-' + String(i + 1).padStart(2, '0') + ',2,3,A')].join('\n')
  const time = { column: 'day', cadence: 'day', aggregate: 'month', reduction: 'mean' } as const
  expect(scoreTable(text, fields, time)).toMatchObject({ qualityRejected: 0, aggregate: { valid: 1 } })
  expect(() => scoreTable(text.replace(',3,A', ',3,X'), fields, time)).toThrow(/quality/i)
  expect(() => scoreTable(text, fields, { ...time, column: 'flag' })).toThrow(/time/i)
})

test('quality flags and changing the filter cannot make a projection independent evidence', () => {
  const text = 't,x,y,qc\n2022-01-01T00:00Z,2,3,01\n2022-01-01T01:00Z,4,5,00'
  const quality = { column: 'qc', allow: ['01'] }
  const pair = { reference: 'x', estimate: 'y', keys: ['t'], quality }
  const series = { time: 't', value: 'x', quality }
  const revised = { column: 'flag', allow: ['G'] }
  const copy = text.replace('qc', 'flag').replace(',01\n', ',G\n').replace(',00', ',X')
  expect(sharedTableSample({ text, columns: pair }, { text: copy, columns: { ...pair, quality: revised } })).toBe(true)
  expect(sharedTableSample({ text, series }, { text: copy, series: { ...series, quality: revised } })).toBe(true)
  const flagged = text.replace(',4,5,', ',skip,5,')
  expect(sharedTableSample({ text: flagged, series }, { text: 't,x\n2022-01-01T00:00Z,2' })).toBe(true)
  expect(sharedTableSample({ text, series }, { text: 't,x\n2022-01-01T00:00Z,2' })).toBe(true)
  expect(sharedTableSample({ text, series }, { text: 't,x\n2022-01-01T00:00Z,3' })).toBe(false)
})

test('inspects each column independently while preserving order, zeroes and every missing marker', () => {
  const input = '\uFEFF site \tday\tmeasure\tblank\r\nA\t1\t0\t \r\nB\t2\t NA \tn/A\r\nA\t3\t-.5e+1\tNaN\r\nB\t4\tNULL\t\r\n'
  expect(inspectTable(input)).toEqual({
    rows: 4, columns: [
      { name: 'site', valid: 4, missing: 0, numeric: false },
      { name: 'day', valid: 4, missing: 0, numeric: true, min: 1, max: 4, mean: 2.5 },
      { name: 'measure', valid: 2, missing: 2, numeric: true, min: -5, max: 0, mean: -2.5 },
      { name: 'blank', valid: 0, missing: 4, numeric: false },
    ],
  })
})

test('compares scored table projections as multisets with typed values and textual observation keys', () => {
  const one = { text: 'site,obs,est,extra\n001,1.0,2,7\n002,3,4.00,8\n003,5,6,9',
    columns: { reference: 'obs', estimate: 'est', keys: ['site'] } }
  for (const copy of [
    one.text + '\n',
    'est\tsite\tobs\textra\r\n6\t003\t5.0\t9\r\n+2\t001\t1e0\t7\r\n4\t002\t3\t8',
    'site,obs,est\n003,5,6\n001, 1 , 2.0 ',
    'site,obs\n001,1\n003,5',
  ]) {
    expect(sharedTableSample(one, { text: copy })).toBe(true)
    expect(sharedTableSample({ text: copy }, one)).toBe(true)
  }
  for (const other of [
    'site,obs,est\n1,1,2\n003,5,6',
    'site,obs,est\n001,1,2\n003,5,7',
    'site,obs,est\n003,5,6\n001,1,2\n003,5,6',
    'site,obs,est\n003,5,6\n001,1,2,0',
    'site,obs,est\n003,5,6\n001,1,"2"',
    'site,obs,est\n001,valid,2\n003,5,6',
    'obs\n1\n3',
    'one,two\nsample,reading',
  ]) expect(sharedTableSample(one, { text: other })).toBe(false)
  const repeated = { text: 'obs,est\n1,2\n1,2\n3,4', columns: { reference: 'obs', estimate: 'est' } }
  expect(sharedTableSample(repeated, { text: 'obs,est\n3,4\n1,2\n3,4' })).toBe(false)
  expect(sharedTableSample(repeated, { text: 'obs,est\n1,2\n1,2' })).toBe(true)
  const gaps = { text: 'site,obs,est\n001,NA,NA\n002,2,3', columns: one.columns }
  expect(sharedTableSample(gaps, { text: 'site,obs\n001,null' })).toBe(false)
  expect(sharedTableSample(repeated, { text: 'obs,est\n1,2' })).toBe(false)
  expect(sharedTableSample(one, { text: 'site,obs,est\n001,1,2' })).toBe(true)
  expect(sharedTableSample({ ...gaps, columns: { ...one.columns, missing: [2] } }, { text: 'site,obs\n002,2' })).toBe(false)
  const large = 'obs,est\n' + '1,2\n3,4\n'.repeat(25_001)
  expect(sharedTableSample(repeated, { text: large })).toBe(false)
  expect(sharedTableSample({ text: 'title,author\nA,B' }, { text: 'title,author\nA,B\n' })).toBe(false)
})

test('a spot calculation cannot use a projection of either input column as corroboration', () => {
  const series = { time: 'stamp', value: 'a', combine: { column: 'b' } }
  const both = { series, text: 'stamp,a,b\n2006-04-01T00:00Z,4,2.0\n2006-04-01T01:00Z,1,5' }
  const time = '2006-04-01T03:00+03:00'
  for (const copy of [
    { text: 'stamp,b\n' + time + ',2' },
    { text: 'stamp,a\n' + time + ',4.0', series: { time: 'stamp', value: 'a' } },
    { text: 'stamp,b\n' + time + ',2', series: { time: 'stamp', value: 'b' } },
    { text: 'b,stamp,a\n2,' + time + ',4.0', series: { time: 'stamp', value: 'b', combine: { column: 'a' } } },
  ]) {
    expect(sharedTableSample(both, copy)).toBe(true)
    expect(sharedTableSample(copy, both)).toBe(true)
  }
  expect(sharedTableSample(both, { text: 'stamp,b\n' + time + ',5' })).toBe(false)
  expect(sharedTableSample(both, { text: 'stamp,c\n' + time + ',2' })).toBe(false)
})

test('recognizes copies and projections of a timed series, including an unscored read and known UTC offsets', () => {
  const series = { time: 'stamp', value: 'reading', missing: [-999] }
  const original = { series, text: 'stamp,reading,id\n2004-05-01T00:00Z,3.0,001\n2004-05-01T01:00Z,NA,002\n2004-05-01T02:00Z,-999,003\n2004-05-01T03:00Z,7,004' }
  for (const copy of [
    { text: 'reading,stamp,id\n7,2004-05-01T03:00Z,004\n-999,2004-05-01T02:00Z,003\nNULL,2004-05-01T01:00Z,002\n3,2004-05-01T00:00Z,001' },
    { text: 'reading\tstamp\r\n7.0\t2004-05-01T05:00:00+02:00\r\n3e0\t2004-04-30 23:00-01:00\r\n' },
    { text: 'stamp,reading\n2004-05-01T00:00+00:00,3', series },
  ]) {
    expect(sharedTableSample(original, copy)).toBe(true)
    expect(sharedTableSample(copy, original)).toBe(true)
  }
  const local = { series, text: 'stamp,reading\n2004-05-01T00:00,3\n2004-05-01T01:00,7' }
  expect(sharedTableSample(local, { text: 'reading,stamp\n7.0,2004-05-01T01:00' })).toBe(true)
  expect(sharedTableSample(local, { text: 'reading,stamp\n7.0,2004-05-01T01:00Z' })).toBe(false)
})

test('retains scored projections when the wider table was independently selected as a series', () => {
  const series = { time: 'stamp', value: 'reading' }
  const wide = 'stamp,reading,estimate,control\n2001-03-04T01:00Z,1,2,3\n2001-03-04T02:00Z,4,5,6'
  const pair = { reference: 'reading', estimate: 'estimate' }
  for (const scored of [
    { text: 'estimate,reading\n2,1\n5,4', columns: pair },
    { text: 'control,estimate,reading\n3,2,1\n6,5,4', columns: { ...pair, baseline: 'control' } },
  ]) {
    expect(sharedTableSample(scored, { text: wide, series })).toBe(true)
    expect(sharedTableSample({ text: wide, series }, scored)).toBe(true)
  }
  expect(sharedTableSample({ text: wide, columns: { ...pair, keys: ['stamp'] } },
    { series, text: 'stamp,reading\n2001-03-04T02:00+01:00,1' })).toBe(true)
})

test('requires an unambiguous timed value and a real observation before flagging a series projection', () => {
  const series = { time: 'stamp', value: 'reading', missing: [-999] }
  const text = 'stamp,reading\n2001-03-04T01:00Z,1\n2001-03-04T02:00Z,NA\n2001-03-04T03:00Z,-999'
  const original = { series, text }
  for (const other of [
    'stamp,reading\n2001-03-04T02:00Z,1',
    'stamp,reading\n2001-03-04T01:00Z,2',
    'stamp,reading\n2001-03-04T02:00Z,null\n2001-03-04T03:00Z,-999.0',
    'stamp,reading\n2001-03-04T01:00Z,1\n2001-03-04T01:00Z,1',
    'stamp,reading\n2001-03-04T01:00-00:00,1',
    'stamp,reading\n2001-03-04T01:00Z,1\n2001-03-04T02:00Z,4',
    'reading\n1', 'stamp\n2001-03-04T01:00Z', 'stamp,reading\n2001-03-04T01:00Z,"1"',
  ]) {
    expect(sharedTableSample(original, { text: other })).toBe(false)
    expect(sharedTableSample({ text: other }, original)).toBe(false)
  }
  const one = { series, text: 'stamp,reading\n2001-03-04T01:00Z,1' }
  const ambiguous = { text: one.text + '\n2001-03-04T02:00+01:00,8' }
  expect(sharedTableSample(one, ambiguous)).toBe(false)
  expect(sharedTableSample(ambiguous, one)).toBe(false)
  expect(sharedTableSample(original, { text, series: { time: 'stamp', value: 'other' } })).toBe(false)
  expect(sharedTableSample({ text }, { text })).toBe(false)
})

test('single rows, all-text tables and undocumented sentinels keep their observed meaning', () => {
  expect(inspectTable('time,code,unit\n2019-01-02,-999,K')).toEqual({
    rows: 1, columns: [
      { name: 'time', valid: 1, missing: 0, numeric: false },
      { name: 'code', valid: 1, missing: 0, numeric: true, min: -999, max: -999, mean: -999 },
      { name: 'unit', valid: 1, missing: 0, numeric: false },
    ],
  })
  expect(inspectTable('label\nblue\nNA\ngreen').columns).toEqual([
    { name: 'label', valid: 2, missing: 1, numeric: false },
  ])
})

test('never scores just the numeric subset of a mixed column or rounds an invalid observation to zero', () => {
  for (const raw of ['3mm', '-Infinity', '1e400', '1e-999', '+', '0x20', '2.4.5']) {
    const text = 'a,b\n1,2\n' + raw + ',3\n,4\n9,5'
    expect(inspectTable(text).columns).toEqual([
      { name: 'a', valid: 3, missing: 1, numeric: false },
      { name: 'b', valid: 4, missing: 0, numeric: true, min: 2, max: 5, mean: 3.5 },
    ])
    expect(() => computeColumn(text, 'a')).toThrow('Expected finite decimal observations')
  }
})

test('a finite mean survives cancellation and overflow of the unrequested column sum', () => {
  const { columns } = inspectTable('a,b,c\n1e16,1e308,+.5\n1,1e308,1.\n-1e16,NA,0e-999')
  expect(columns.map(column => column.mean)).toEqual([1 / 3, 1e308, 0.5])
  for (const value of [Number.MAX_VALUE, -Number.MAX_VALUE, 1e-300]) {
    const constant = inspectTable('v\n' + Array(5).fill(value).join('\n'))
    expect(constant.columns[0]?.mean).toBe(value)
  }
})

test('rejects malformed tables and missing rows without disclosing source data', () => {
  for (const text of ['', ' ,x\n1,2', 'x, x\n1,2', 'x,y\n1,"2"']) {
    expect(() => inspectTable(text)).toThrow(/unquoted.*unique headers/)
  }
  expect(() => inspectTable('x,y\n')).toThrow(/data rows/)
  for (const row of ['x,y\n1,2\r3', 'x,y\n1,\0']) {
    expect(() => inspectTable(row)).toThrow(/line endings/)
  }
  expect(() => inspectTable('x,y\nprivate-value\n')).toThrow(/^Inconsistent table width$/)
})

test('a declared numeric fill value is applied consistently to inventory and paired calculations', () => {
  const rows = 'station,obs,sim\nS1,1,2\nS2,-9999.0,7\nS3,0,0\nS4,NA,-9.999e3'
  const fill = [-9999]
  expect(inspectTable(rows).columns[1]).toMatchObject({ valid: 3, missing: 1, min: -9999 })
  const table = inspectTable(rows, fill)
  expect(table.columns).toMatchObject([
    { name: 'station', valid: 4, missing: 0, numeric: false },
    { name: 'obs', valid: 2, missing: 2, min: 0, max: 1, mean: 0.5 },
    { name: 'sim', valid: 3, missing: 1, min: 0, max: 7, mean: 3 },
  ])
  const result = scoreTable(rows, { reference: 'obs', estimate: 'sim', missing: fill })
  expect(result).toMatchObject({ valid: 2, missing: 2, paired: { mae: 0.5 } })
  expect(() => inspectTable(rows, [Infinity])).toThrow()
  expect(() => inspectTable(rows, Array(17).fill(1))).toThrow()
})

test('fair paired errors use one common mask, preserve zeros and report every exclusion', () => {
  const result = scoreTable(daily, columns)
  expect(result).toMatchObject({ rows: 5, valid: 2, missing: 3, minimum: 0, maximum: 5, sum: 5, mean: 2.5,
    paired: { biasCompareMinusColumn: -0.5, mae: 1.5, rmse: Math.sqrt(2.5) },
    baseline: { biasCompareMinusColumn: 1, mae: 1, rmse: Math.sqrt(2) },
    mseSkill: -0.25, uniqueKeys: true })
  expect(scoreTable(daily, { ...columns, baseline: undefined }).valid).toBe(3)
  expect(scoreTable('obs,est,base\r\n1,2,1\r\n', { ...columns, keys: undefined })).toMatchObject({
    mseSkill: null, uniqueKeys: null,
  })
})

const pairedColumns = { reference: 'x', estimate: 'y' }

test('ordering detects reversals despite high correlation and respects the common valid sample', () => {
  const scores = scoreTable('x,y\n0,0\n1,2\n2,1\n1000,1000', pairedColumns)
  expect(scores.diagnostics.estimate.pearson).toBeGreaterThan(0.999)
  expect(scores.ordering).toEqual({
    pairs: 6, concordant: 5, discordant: 1, tiedReference: 0, tiedEstimate: 0, tiedBoth: 0,
  })
  expect(scoreTable(daily, columns).ordering).toMatchObject({ pairs: 1, concordant: 1 })
  expect(scoreTable(daily, { ...columns, baseline: undefined }).ordering).toMatchObject({
    pairs: 3, concordant: 2, discordant: 1,
  })
  expect(scoreTable('x,y\n0,NA\n0,0', pairedColumns).ordering).toEqual({
    pairs: 0, concordant: 0, discordant: 0, tiedReference: 0, tiedEstimate: 0, tiedBoth: 0,
  })
})

test('ordering separates both-sided and one-sided ties, signed zeros and tiny reversed values', () => {
  expect(scoreTable('x,y\n0,0\n-0,0\n0,1\n1,0\n1,2', pairedColumns).ordering).toEqual({
    pairs: 10, concordant: 3, discordant: 1, tiedReference: 3, tiedEstimate: 2, tiedBoth: 1,
  })
  expect(scoreTable('x,y\n0,0\n-0,0\n0,-0', pairedColumns).ordering).toMatchObject({
    pairs: 3, tiedBoth: 3, tiedReference: 0, tiedEstimate: 0,
  })
  expect(scoreTable('x,y\n-3e-280,3e-280\n-1e-280,1e-280\n0,0\n1e-280,-1e-280', pairedColumns).ordering)
    .toMatchObject({ pairs: 6, discordant: 6 })
})

test('roundoff ties are local to each pair, without transitive chaining or an absolute floor', () => {
  const near = [1, 1 + 6 * Number.EPSILON, 1 + 12 * Number.EPSILON]
  const data = 'x,y\n' + near.map((value, i) => [value, -i].join(',')).reverse().join('\n')
  expect(scoreTable(data, pairedColumns).ordering).toMatchObject({ pairs: 3, tiedReference: 2, discordant: 1 })
  expect(scoreTable(data, { reference: 'y', estimate: 'x' }).ordering)
    .toMatchObject({ pairs: 3, tiedEstimate: 2, discordant: 1 })
})

test('ordering is recomputed on calendar buckets and tolerates rounding of equal decimal totals', () => {
  const data = ['date,x,y', ...Array.from({ length: 24 }, (_, i) => {
    const date = (i < 12 ? '2023-' : '2024-') + String(i % 12 + 1).padStart(2, '0')
    return [date, i === 0 ? 0.1 : i === 1 ? 0.2 : i === 12 ? 0.3 : 0, i < 12 ? 0 : 1].join(',')
  })].join('\n')
  for (const reduction of ['sum', 'mean'] as const) {
    const result = scoreTable(data, pairedColumns, { column: 'date', cadence: 'month', aggregate: 'year', reduction })
    expect(result.ordering.pairs).toBe(276)
    expect(result.aggregate?.ordering).toEqual({
      pairs: 1, concordant: 0, discordant: 0, tiedReference: 1, tiedEstimate: 0, tiedBoth: 0,
    })
  }
})

test('ordering agrees with direct pair enumeration on unsorted samples with overlapping tie windows', () => {
  function direction(a: number, b: number) {
    return Math.abs(a - b) <= 8 * Number.EPSILON * Math.max(Math.abs(a), Math.abs(b)) ? 0 : Math.sign(a - b)
  }
  const values = [-1e100, -1 - 12 * Number.EPSILON, -1 - 6 * Number.EPSILON, -1,
    -1e-90, 0, 1e-90, 0.3, 0.1 + 0.2, 1e100]
  const rows = values.flatMap(x => values.map(y => [x, y] as const))
  const sample = rows.map((_, i) => rows[(37 * i + 11) % rows.length]!).slice(0, 83)
  sample.push(sample[3]!, sample[3]!, sample[17]!)
  const expected = { pairs: 0, concordant: 0, discordant: 0, tiedReference: 0, tiedEstimate: 0, tiedBoth: 0 }
  for (const [i, [x, y]] of sample.entries()) {
    for (let j = 0; j < i; j++) {
      const [a, b] = sample[j]!
      const dx = direction(x, a), dy = direction(y, b)
      expected.pairs++
      if (!dx && !dy) expected.tiedBoth++
      else if (!dx) expected.tiedReference++
      else if (!dy) expected.tiedEstimate++
      else if (dx === dy) expected.concordant++
      else expected.discordant++
    }
  }
  const text = 'x,y\n' + sample.map(row => row.join(',')).join('\n')
  expect(scoreTable(text, pairedColumns).ordering).toEqual(expected)
})

test('rejects duplicates including excluded rows, ambiguous axes, corrupt values and zero overlap', () => {
  for (const table of [daily + 'Y\t2\t2\t6\t5\n', daily.replace('Y\t3', '\t3'),
    daily.replace('obs', 'base'), daily.replace('est', 'unknown'), daily.replace('\t2\n', '\t2\t3\n'),
    daily.replace('NA', '3mm'), daily.replace('NA', '1e309'), daily.replace('NA', '"2"')]) {
    expect(() => scoreTable(table, columns)).toThrow()
  }
  expect(() => scoreTable(daily, { ...columns, estimate: 'obs' })).toThrow()
  expect(() => scoreTable(daily, { ...columns, keys: ['site', 'site'] })).toThrow()
  expect(() => scoreTable(daily, { ...columns, missing: [0, 5, -999] })).toThrow()
  expect(() => computeColumn('a,b\n-1e308,1e308', 'a', 'b')).toThrow('Numeric overflow')
  expect(() => computeColumn('a,b\n0,1e-999', 'a', 'b')).toThrow('Expected finite decimal observations')
  expect(() => computeColumn('a\n1e308\n1e308', 'a')).toThrow('Numeric overflow')
  expect(() => scoreTable('obs,est,base\n0,1e280,1e-200', { ...columns, keys: undefined })).toThrow('Numeric overflow')
})

test('representable aggregate values survive intermediate overflow and widely separated scales', () => {
  const columns = { reference: 'x', estimate: 'y' }
  const wide = scoreTable('x,y\n1e308,0\n1e308,0\n-1e308,0\n-1e308,0', columns)
  expect(wide.sum).toBe(0)
  expect(wide.diagnostics.reference).toEqual({ mean: 0, populationStdDev: 1e308 })
  const offset = scoreTable('x,y\n0,1e-200\n0,1e308\n0,-1e308', columns)
  expect(offset.diagnostics.estimate.mean).toBe(1e-200 / 3)
  expect(offset.paired!.biasCompareMinusColumn).toBe(1e-200 / 3)
})

test('paired RMSE and skill survive tiny and huge residuals without changing the summary contract', () => {
  expect(computeColumn('a,b\n1,3\n3,2', 'a', 'b')).toEqual({
    column: 'a', rows: 2, valid: 2, missing: 0, minimum: 1, maximum: 3, sum: 4, mean: 2,
    paired: { compare: 'b', biasCompareMinusColumn: 0.5, mae: 1.5, rmse: Math.sqrt(2.5) },
  })
  for (const exponent of [-200, 280]) {
    const unit = Number('1e' + exponent)
    const text = 'obs,est,base\n0,' + unit + ',' + 2 * unit + '\n0,' + -unit + ',' + -2 * unit
    expect(computeColumn(text, 'obs', 'est').paired!.rmse / unit).toBeCloseTo(1, 14)
    const result = scoreTable(text, { ...columns, keys: undefined })
    expect(result.paired!.rmse / unit).toBeCloseTo(1, 14)
    expect(result.baseline!.rmse / unit).toBeCloseTo(2, 14)
    expect(result.mseSkill).toBeCloseTo(0.75, 14)
    expect(result.diagnostics.estimate.maxAbsoluteError).toBe(unit)
  }
  expect(computeColumn('x,y\n0,1e308\n0,1e308', 'x', 'y').paired).toMatchObject({
    rmse: 1e308, mae: 1e308, biasCompareMinusColumn: 1e308,
  })
})

test('diagnostics describe only jointly valid rows and retain the comparison minus reference sign', () => {
  const result = scoreTable(daily, columns)
  expect(result.diagnostics).toEqual({
    reference: { mean: 2.5, populationStdDev: 2.5 },
    estimate: { mean: 2, populationStdDev: 1, pearson: 1, maxAbsoluteError: 2 },
    baseline: { mean: 3.5, populationStdDev: 1.5, pearson: 1, maxAbsoluteError: 2 },
  })
  expect(result.paired!.biasCompareMinusColumn).toBe(-0.5)
  expect(result.baseline!.biasCompareMinusColumn).toBe(1)
  const reversed = scoreTable('x,y\n1,3\n2,2\n3,2', { reference: 'x', estimate: 'y' })
  expect(reversed.diagnostics.estimate.pearson).toBeCloseTo(-Math.sqrt(3) / 2, 14)
  expect(reversed.diagnostics.estimate.populationStdDev).toBeCloseTo(Math.sqrt(2) / 3, 14)
  expect(reversed.diagnostics).not.toHaveProperty('baseline')
  expect(reversed.diagnostics.estimate).not.toHaveProperty('rows')
})

test('correlation is centered, bounded, scale invariant and undefined for a constant or a single pair', () => {
  const pair = (values: string) => scoreTable('x,y\n' + values, { reference: 'x', estimate: 'y' }).diagnostics
  for (const values of ['1,2', '1,3\n1,4', '1,3\n2,3']) {
    expect(pair(values).estimate.pearson).toBeNull()
  }
  const shifted = pair('10000000000000000,2\n10000000000000002,0')
  expect(shifted.reference.populationStdDev).toBe(1)
  expect(shifted.estimate.pearson).toBe(-1)
  const scaled = pair('1e280,3e-200\n2e280,2e-200\n3e280,1e-200')
  expect(scaled.estimate.pearson).toBeCloseTo(-1, 14)
  expect(scaled.estimate.populationStdDev / 1e-200).toBeCloseTo(Math.sqrt(2 / 3), 14)
  expect(scaled.reference.populationStdDev / 1e280).toBeCloseTo(Math.sqrt(2 / 3), 14)
})

test('keeps signed extremes tied to data row numbers including gaps, not the filtered sample order', () => {
  const stats = scoreTable('x,y\n1,NA\n10,2\n-5,1\n0,0', { reference: 'x', estimate: 'y' })
  expect(stats.differences).toEqual({
    direction: 'estimate - reference', negative: 1, zero: 1, positive: 1, oppositeSigns: 1,
    minimum: { value: -8, row: 2 }, maximum: { value: 6, row: 3 },
  })
})

test('recomputes paired errors on complete coarser samples rather than averaging individual errors', () => {
  const columns = { reference: 'flux', estimate: 'test', baseline: 'control', keys: ['time'] }
  const series = ['time,flux,test,control', ...Array.from({ length: 48 }, (_, i) => {
    const day = Math.floor(i / 24) + 1, hour = i % 24
    return '2024-04-0' + day + 'T' + String(hour).padStart(2, '0') + ':00Z,' + [day, day + (i % 2 ? -1 : 1), 0].join(',')
  })].join('\n')
  const axis = { cadence: 'hour', aggregate: 'day', reduction: 'mean', column: 'time', stamp: 'start' } as const
  const out = scoreTable(series, columns, axis)
  expect(out.paired?.mae).toBe(1)
  expect(out.aggregate).toMatchObject({
    valid: 2, paired: { mae: 0, rmse: 0 }, mseSkill: 1,
    diagnostics: { reference: { mean: 1.5 }, estimate: { mean: 1.5, pearson: 1 } },
    first: '2024-04-01', last: '2024-04-02',
  })
  expect(scoreTable(series, columns, { ...axis, reduction: 'sum' }).aggregate?.mean).toBe(36)
  expect(() => scoreTable(series.replace('1,2,0', 'NA,2,0'), columns, axis)).toThrow(/missing/i)
  expect(() => scoreTable(series, columns, { ...axis, column: 'absent' })).toThrow(/time/i)
  expect(() => scoreTable(series, columns, { ...axis, column: 'test' })).toThrow(/time/i)
})

test('single-column statistics handle scientific notation, cancellation and gaps', () => {
  expect(computeColumn('\ufeffobs,val\n1e16,3\n1,2\n-1e16,1\nnull,0', 'obs')).toEqual({
    column: 'obs', rows: 4, valid: 3, missing: 1, minimum: -1e16, maximum: 1e16, sum: 1, mean: 1 / 3,
  })
  expect(computeColumn('x,y\n-1,+.3\n0,NaN', 'x', 'y').paired?.biasCompareMinusColumn).toBeCloseTo(1.3)
})
