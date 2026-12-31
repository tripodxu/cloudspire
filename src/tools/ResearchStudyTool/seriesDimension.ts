// Restrict automatic checks to named dimensions. Coordinates can change on
// a single track, and a generic ID often identifies just one observation.
export function seriesDimension(column: string) {
  const key = column.toLowerCase().replace(/[ _-]/g, '')
  if (/^(?:(?:station|site|gauge)(?:id|code|name|no|number)?|wmostationid)$/u.test(key) ||
      /^(?:站号|站號|站名|(?:气象站|氣象站|测站|測站|站点|站點)(?:编号|編號|名称|名稱|代码|代碼|号|號|id)?)$/u.test(key)) return 'site'
  if (/^(?:(?:ensemble)?member(?:id|number|no)?|reali[sz]ation)$/u.test(key) ||
      /^(?:集合)?成[员員](?:编号|編號|号|號|id)?$/u.test(key)) return 'member'
  if (/^(?:(?:pressure)?level(?:pa|hpa)?|isobaricinh?pa|modellevelnumber)$/u.test(key) ||
      /^(?:气压层|氣壓層|等压面|等壓面|垂直层|垂直層)$/u.test(key)) return 'level'
  if (/^(?:(?:forecast)?(?:init|initial|initialization)time|forecastreferencetime)$/u.test(key) ||
      /^(?:起报时间|起報時間|起报时次|起報時次|预报起报时间|預報起報時間|初始时间|初始時間)$/u.test(key)) return 'initialization'
}
