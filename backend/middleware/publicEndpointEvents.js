const { recordPublicEndpointEvent } = require("../services/authEventService");

function shouldCaptureBody(value) {
  if (value === null || value === undefined) {
    return true;
  }

  if (Buffer.isBuffer(value)) {
    return false;
  }

  return typeof value === "object" || typeof value === "string";
}

function parseSendBody(value) {
  if (!shouldCaptureBody(value)) {
    return null;
  }

  if (typeof value !== "string") {
    return value;
  }

  try {
    return JSON.parse(value);
  } catch (error) {
    return value.slice(0, 1000);
  }
}

function publicEndpointEvents({ surface = "public" } = {}) {
  return (req, res, next) => {
    if (res.locals.nexeraPublicEndpointEventsAttached) {
      return next();
    }

    res.locals.nexeraPublicEndpointEventsAttached = true;
    req.nexeraPublicEventStartedAt = Date.now();

    const originalJson = res.json.bind(res);
    const originalSend = res.send.bind(res);

    res.json = (body) => {
      res.locals.nexeraPublicEventResponseBody = body;
      return originalJson(body);
    };

    res.send = (body) => {
      if (res.locals.nexeraPublicEventResponseBody === undefined) {
        res.locals.nexeraPublicEventResponseBody = parseSendBody(body);
      }
      return originalSend(body);
    };

    res.on("finish", () => {
      recordPublicEndpointEvent({
        req,
        res,
        responseBody: res.locals.nexeraPublicEventResponseBody,
        surface,
      }).catch(() => {});
    });

    return next();
  };
}

module.exports = publicEndpointEvents;
