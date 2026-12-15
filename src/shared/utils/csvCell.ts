/** Quote text cells and prevent spreadsheet formula interpretation. Leave ordinary numbers intact. */
export function csvCell(value: string): string {
  const safe = /^(?:[\t\r\n]|\s*[=+\-@])/.test(value) && !/^-?\d+(\.\d+)?$/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
