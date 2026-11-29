/** 回傳拿掉指定欄位的淺拷貝（欄位整個不存在，不是設成 undefined）。 */
export function without<T extends object, K extends keyof T>(value: T, ...keys: K[]): Omit<T, K> {
  const copy = { ...value }
  for (const key of keys) delete copy[key]
  return copy
}
