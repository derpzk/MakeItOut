// Shared static assets for the local server and hosted Worker.
export const assets: Record<string, [string, string]> = {
  "/": ["public/index.html", "text/html"],
  "/app.js": ["dist/src/app.js", "text/javascript"],
  "/types.js": ["dist/src/types.js", "text/javascript"],
  "/style.css": ["public/style.css", "text/css"],
};
assets["/index.html"] = assets["/"];
