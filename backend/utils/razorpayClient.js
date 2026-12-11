const Razorpay = require("razorpay");

function getRazorpayConfig() {
  const key_id = process.env.RAZORPAY_KEY_ID;
  const key_secret = process.env.RAZORPAY_KEY_SECRET;

  if (!key_id || !key_secret) {
    return null;
  }

  return { key_id, key_secret };
}

function createRazorpayClient() {
  const config = getRazorpayConfig();
  if (!config) {
    return null;
  }

  return new Razorpay(config);
}

module.exports = {
  createRazorpayClient,
  getRazorpayConfig,
};
