function renderSignInCallback(complete) {
  const message = complete ? "Return to Keynivo to continue." : "Return to Keynivo to try again.";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="#050709">
  <title>Keynivo sign-in</title>
  <style>
    @font-face {
      font-family: "Bebas Neue";
      src: url("../../sign-in-font.ttf") format("truetype");
      font-display: swap;
    }

    :root {
      color-scheme: dark;
      background: #050709;
      color: #f3f7f5;
      font: 100%/1.5 system-ui, sans-serif;
    }

    * { box-sizing: border-box; }

    body {
      display: grid;
      min-height: 100vh;
      min-height: 100svh;
      margin: 0;
      padding: 24px 20px;
      padding: max(24px, env(safe-area-inset-top)) max(20px, env(safe-area-inset-right))
        max(24px, env(safe-area-inset-bottom)) max(20px, env(safe-area-inset-left));
      place-items: center;
    }

    main {
      display: grid;
      gap: 14px;
      width: min(100%, 364px);
      text-align: center;
    }

    h1 {
      margin: 0;
      color: #65d9a8;
      font: 400 3.5rem/1.15 "Bebas Neue", "Arial Narrow", system-ui, sans-serif;
      letter-spacing: 2px;
    }

    p {
      margin: 0;
      color: #b3c4bc;
    }

    a {
      display: grid;
      min-height: 48px;
      padding: 9px 14px;
      border-radius: 12px;
      background: #1ea672;
      color: #061f16;
      font-weight: 700;
      place-items: center;
      text-decoration: none;
    }

    a:hover, a:active { background: #28bb82; }
    a:focus-visible { outline: 2px solid #65d9a8; outline-offset: 4px; }
  </style>
</head>
<body>
  <main>
    <h1>KEYNIVO</h1>
    <p>${message}</p>
    <a href="org.example.keynivo://signin">Open Keynivo</a>
  </main>
</body>
</html>`;
}

module.exports = { renderSignInCallback };
