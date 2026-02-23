function parseIdList(value) {
  if (!value) {
    return new Set();
  }

  return new Set(
    value
      .split(',')
      .map((chunk) => chunk.trim())
      .filter(Boolean)
      .map((chunk) => Number(chunk))
      .filter((id) => Number.isInteger(id) && id > 0)
  );
}

const config = {
  botToken: process.env.BOT_TOKEN,
  databaseUrl: process.env.DATABASE_URL,
  appTz: process.env.APP_TZ || 'UTC',
  adminTelegramIds: parseIdList(process.env.ADMIN_TELEGRAM_IDS),
  staffTelegramIds: parseIdList(process.env.STAFF_TELEGRAM_IDS)
};

module.exports = {
  config,
  parseIdList
};
