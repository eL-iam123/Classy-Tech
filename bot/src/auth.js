const { config } = require('./config');
const { query } = require('./db');

async function getActor(telegramUserId) {
  const numericId = Number(telegramUserId);

  if (!Number.isInteger(numericId) || numericId <= 0) {
    return null;
  }

  const dbMatch = await query(
    `
      SELECT id, full_name, role
      FROM app_users
      WHERE telegram_user_id = $1
        AND is_active = TRUE
      LIMIT 1
    `,
    [numericId]
  );

  if (dbMatch.rows.length > 0) {
    const row = dbMatch.rows[0];
    return {
      id: row.id,
      fullName: row.full_name,
      telegramUserId: numericId,
      role: row.role,
      source: 'db'
    };
  }

  if (config.adminTelegramIds.has(numericId)) {
    return {
      id: null,
      fullName: 'Admin (env)',
      telegramUserId: numericId,
      role: 'ADMIN',
      source: 'env'
    };
  }

  if (config.staffTelegramIds.has(numericId)) {
    return {
      id: null,
      fullName: 'Staff (env)',
      telegramUserId: numericId,
      role: 'STAFF',
      source: 'env'
    };
  }

  return null;
}

function isAuthorized(actor, allowedRoles) {
  return Boolean(actor) && allowedRoles.includes(actor.role);
}

module.exports = {
  getActor,
  isAuthorized
};
