const { isSandboxDatabase } = require("../utils/databaseEnvironment");

function requireConsoleDatabase(req, res, next) {
  return next();
}

module.exports = requireConsoleDatabase;
module.exports.isSandboxDatabase = isSandboxDatabase;
