function parseIdList(value) {
  if (!value) {
    return [];
  }

  return value
    .split(',')
    .map((chunk) => Number(chunk.trim()))
    .filter((id) => Number.isInteger(id) && id > 0);
}

const config = {
  databaseUrl: process.env.DATABASE_URL,
  botToken: process.env.BOT_TOKEN || '',
  port: Number(process.env.CRM_PORT || 8080),
  appTz: process.env.APP_TZ || 'UTC',
  cookieName: process.env.CRM_COOKIE_NAME || 'crm_telegram_id',
  adminTelegramIds: parseIdList(process.env.ADMIN_TELEGRAM_IDS),
  staffTelegramIds: parseIdList(process.env.STAFF_TELEGRAM_IDS)
};

if (!config.databaseUrl) {
  throw new Error('DATABASE_URL is required');
}

module.exports = {
  config
};
