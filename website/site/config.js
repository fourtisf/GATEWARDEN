// Gatewarden web config — edit this file, no rebuild needed.
window.GW_CONFIG = {
  // true  = free DEMO (waves 1-10, all 5 heroes, all 8 lands) with a "Wishlist on Steam" button.
  // false = the FULL game in the browser (not recommended while you sell it on Steam).
  demo: true,
  demoWaves: 10,
  // Paste your Steam store link here once the Coming Soon page is live, e.g. "https://store.steampowered.com/app/1234560/Gatewarden/"
  steamUrl: "",
  // Optional community links for the landing page. Leave "" to hide the button.
  // discordUrl: your Discord invite, e.g. "https://discord.gg/xxxx"
  discordUrl: "",
  // notifyUrl: a page where visitors leave their email for launch news (Google Form, Mailchimp, etc.)
  notifyUrl: "",
  // Player accounts (login, name, player ID, cloud save). "/api" = the account server from website/server on this VPS.
  // The login button only appears while that server answers. Set "" to turn accounts off.
  apiUrl: "/api",
  // true = players must log in before they can play (only while the account server answers). false = login is optional.
  requireLogin: true,
  // true = show the "Test mode: unlock all" button in Settings (or open the site with ?dev). Keep false in production.
  dev: false
};
