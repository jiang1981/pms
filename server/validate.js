export function httpError(status, message, extra) {
  const error = new Error(message);
  error.status = status;
  if (extra) Object.assign(error, extra);
  return error;
}

export function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function parseDateInput(value, fieldLabel) {
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(new Date(`${value}T00:00:00`).getTime())) {
    throw httpError(400, `${fieldLabel}格式不正确`);
  }
  return value;
}

export function requireDateRange(startDate, endDate) {
  if (startDate && endDate && endDate < startDate) {
    throw httpError(400, '结束日期不能早于开始日期');
  }
}
