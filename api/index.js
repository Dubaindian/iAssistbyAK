// Vercel Node.js Function entry point for the Express application.
// All requests are rewritten here by vercel.json; Express handles API and static routes.
const app = require('../server');
module.exports = app;
