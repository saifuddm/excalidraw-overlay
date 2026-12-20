const INSTALL = "https://github.com/saifuddm/doodlepin#install";

/**
 * The page a share link opens. The link's #fragment holds the room's key and
 * never reaches the server, so the page names neither the key nor the site;
 * the extension reads the link itself. It loads nothing, so nothing on it can
 * read the fragment either.
 */
export function sharePage(exists: boolean): Response {
  const body = exists
    ? `<h1>Someone shared drawings with you</h1>
      <p>This link opens a web page with drawings on it that you can see and add to together, live.</p>
      <p>Opening it needs the <strong>Doodlepin</strong> browser extension. <a href="${INSTALL}">Install Doodlepin</a>, then open this link again.</p>`
    : `<h1>This link doesn't lead anywhere</h1>
      <p>There are no shared drawings at this address. Check that you copied the whole link.</p>`;
  return new Response(
    `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex" />
    <title>Doodlepin</title>
    <style>
      :root { color-scheme: dark; }
      body {
        margin: 0;
        padding: 15vh 24px 60px;
        display: flex;
        justify-content: center;
        font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
        line-height: 1.7;
        color: #94a3b8;
        background: #0f1115;
      }
      main { max-width: 520px; width: 100%; }
      .brand { margin: 0 0 32px; font-size: 14px; letter-spacing: 0.08em; text-transform: uppercase; color: #38bdf8; }
      h1 { margin: 0 0 16px; font-size: 28px; font-weight: 500; letter-spacing: -0.025em; color: #f8fafc; }
      p { margin: 0 0 16px; }
      strong { color: #f8fafc; font-weight: 600; }
      a { color: #38bdf8; font-weight: 600; }
    </style>
  </head>
  <body>
    <main>
      <p class="brand">Doodlepin</p>
      ${body}
    </main>
  </body>
</html>
`,
    {
      status: exists ? 200 : 404,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
      },
    },
  );
}
