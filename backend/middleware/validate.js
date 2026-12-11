const { validationResult } = require("express-validator");

function validate(validations) {
  return [
    ...validations,
    (req, res, next) => {
      const errors = validationResult(req);
      if (errors.isEmpty()) {
        return next();
      }

      return res.status(400).json({
        error: "Validation failed",
        details: errors.array(),
      });
    },
  ];
}

module.exports = validate;
