const { bootstrapDatabase } = require("../services/bootstrapService");

bootstrapDatabase()
  .then(() => {
    console.log("Nexera database bootstrap completed.");
    process.exit(0);
  })
  .catch((error) => {
    console.error("Nexera database bootstrap failed:", error);
    process.exit(1);
  });
