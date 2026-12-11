const express = require("express");
const { getAdminHealth } = require("../../../controllers/healthController");

const router = express.Router();

router.get("/", getAdminHealth);

module.exports = router;
