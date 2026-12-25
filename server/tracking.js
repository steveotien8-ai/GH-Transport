export function distanceMetres(a, b) {
  const radians = value => value * Math.PI / 180
  const latitude = radians(b.latitude - a.latitude)
  const longitude = radians(b.longitude - a.longitude)
  const h = Math.sin(latitude / 2) ** 2 +
    Math.cos(radians(a.latitude)) * Math.cos(radians(b.latitude)) * Math.sin(longitude / 2) ** 2
  const clamped = Math.min(1, Math.max(0, h))
  return 6371000 * 2 * Math.atan2(Math.sqrt(clamped), Math.sqrt(1 - clamped))
}

export function detectsDeparture(anchor, current, now) {
  if (!anchor || anchor.accuracy > 100 || current.accuracy > 100) return false
  const elapsed = now.getTime() - new Date(anchor.at).getTime()
  return elapsed >= 30000 && elapsed <= 15 * 60 * 1000 && distanceMetres(anchor, current) >= 1000
}
