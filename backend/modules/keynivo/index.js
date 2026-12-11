const express = require("express");
const { createKeynivoAccountRouter } = require("./accountRouter");

function createKeynivoRouter(env = process.env) {
  const router = express.Router();

  if (env.KEYNIVO_CAPABILITIES_ENABLED === "true") {
    router.get("/capabilities", (_req, res) => {
      res.set("Cache-Control", "no-store");
      res.json({
        product: "Keynivo",
        mode: "offline",
        cloud: {
          signIn: false,
          backup: false,
          synchronization: false,
        },
      });
    });
  }

  router.use("/account", createKeynivoAccountRouter(env));

  // Terminate the namespace here before Nexera's public endpoint event recorder.
  router.use((_req, res) => {
    res.set("Cache-Control", "no-store");
    res.status(404).json({ error: "Not found." });
  });

  return router;
}

module.exports = createKeynivoRouter;
