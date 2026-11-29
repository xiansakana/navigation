module.exports = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^NAVIGATION_(?:(?:.+_)?POSTGRES_URL|POSTGRES_DATABASE|DATABASE_ENGINE|POSTGRES_APP_ROLE)$/.test(key)
));
