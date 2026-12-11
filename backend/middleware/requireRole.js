function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.auth?.role || !roles.includes(req.auth.role)) {
      return res.status(403).json({ error: "You do not have access to this resource." });
    }

    next();
  };
}

module.exports = requireRole;
