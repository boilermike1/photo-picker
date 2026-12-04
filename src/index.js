// Routes /picks and /picks/* to the photo picker; everything else is a static file from public/.
import * as picks from "./picks.js";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/picks" || url.pathname.startsWith("/picks/")) return picks.handle(request, env, url);
    return env.ASSETS.fetch(request);
  },
};
