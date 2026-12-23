// Distance is signed and normalized to the page width. Velocity uses the
// same units per second. A cubic with x controls at 1/3 and 2/3 has a
// linear time axis, so its initial slope can match the release velocity.
export function swipeTransition(distance: number, velocity: number) {
  const remaining = Math.abs(distance)
  const speed = Math.max(0, Math.sign(distance) * velocity)
  const duration = Math.max(0.1, Math.min(0.12 + remaining * 0.16, 2 * remaining / Math.max(speed, 1)))
  const first = remaining ? Math.min(1, speed * duration / (3 * remaining)) : 0
  const ease: [number, number, number, number] = [1 / 3, first, 2 / 3, 1]
  return { duration, ease }
}
