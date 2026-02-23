function formatCurrency(value) {
  const number = Number(value || 0);
  return `NGN ${number.toLocaleString('en-NG', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
}

function toUpperSafe(value) {
  return String(value || '').trim().toUpperCase();
}

module.exports = {
  formatCurrency,
  toUpperSafe
};
