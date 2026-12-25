import ExcelJS from 'exceljs'

export function calculatePrice(basePence, percentages) {
  const totalPercentage = percentages.reduce((sum, value) => sum + Number(value), 0)
  const total = Math.round(basePence * (1 + totalPercentage / 100))
  if (!Number.isSafeInteger(total) || total > 2147483647) throw new RangeError('Calculated price exceeds the supported limit.')
  return total
}

export async function readRoutePrices(buffer) {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(buffer)
  const sheet = workbook.getWorksheet('Route Price Table')
  if (!sheet) throw new Error('The workbook must contain a Route Price Table sheet.')
  const notes = workbook.getWorksheet('Read Me')
  let assumption = ''
  notes?.eachRow(row => {
    if (row.getCell(1).text.trim().toLowerCase() === 'route assumption') assumption = row.getCell(2).text.trim()
  })
  const match = assumption.match(/^(.+?)\s*\/\s*Glasgow\b/i)
  if (!match) throw new Error('The workbook must include its original route-assumption notes.')
  const alias = match[1].trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const aliasPattern = new RegExp(`\\b${alias}\\b`, 'gi')
  const normalize = value => value.replace(aliasPattern, 'Glasgow')
  const headers = sheet.getRow(1)
  if (headers.getCell(3).text.trim() !== 'Depot / route' ||
      headers.getCell(6).text.trim() !== 'Highest total GBP') {
    throw new Error('The route price table has unexpected columns.')
  }
  const routes = new Map()
  let skipped = 0
  sheet.eachRow((row, number) => {
    if (number === 1) return
    const name = normalize(row.getCell(3).text.trim())
    const value = Number(row.getCell(6).value)
    if (!name || name.length > 200 || !Number.isFinite(value) || value <= 0 || value > 1000000) {
      skipped++
      return
    }
    const key = name.toLowerCase()
    const amount = Math.round(value * 100)
    const previous = routes.get(key)
    const warning = normalize(row.getCell(15).text.trim()).slice(0, 1000)
    if (!previous || previous.basePence < amount || (previous.basePence === amount && previous.warning && !warning)) {
      routes.set(key, { name, basePence: amount, warning })
    }
  })
  if (!routes.size) throw new Error('No valid route prices were found.')
  return { routes: [...routes.values()], skipped, normalizeLabel: normalize }
}
