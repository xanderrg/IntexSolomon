const express = require('express');
const path = require('node:path');
const { Pool } = require('pg');
const createAuth = require('./field/auth');
const createRoutes = require('./field/routes');

const app = express();
app.disable('x-powered-by');
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.get('/', (req, res) => res.render('index'));

// AWS's HTTPS load balancer is the single trusted proxy in production.
if (process.env.NODE_ENV === 'production') app.set('trust proxy', 1);
const preview = process.argv.includes('--field-preview');
if (preview && process.env.NODE_ENV === 'production') throw new Error('Field preview is for local use only.');

if (preview) {
  // Serve the same field screens with sample assignments and no upload or login endpoints.
  app.use('/fieldapp', express.static(path.join(__dirname, 'public/fieldapp'), { index: false }));
  app.get('/fieldapp', (req, res, next) => req.path.endsWith('/') ? next() : res.redirect('/fieldapp/'));
  app.get('/fieldapp/', (req, res) => res.render('fieldapp/fieldform'));
  app.get('/fieldapp/records/new', (req, res) => res.redirect('/fieldapp/' + new URL(req.originalUrl, 'http://localhost').search));
  app.get('/fieldapp/api/setup', (req, res) => res.set('Cache-Control', 'no-store').json({
    owner: 'local-preview', name: 'Sample field worker', preview: true, readyUntil: Date.now() + 45 * 86400000,
    works: [
      { id: '1', kind: 'project', name: 'Water and sanitation' },
      { id: '2', kind: 'project', name: 'School fee support' },
      { id: '3', kind: 'business', name: 'Café pilot' },
    ],
  }));
} else if (process.env.DATABASE_URL) {
  const db = new Pool({ connectionString: process.env.DATABASE_URL });
  const { field, admin } = createRoutes(db, createAuth(db, process.env));
  app.use('/fieldapp', express.static(path.join(__dirname, 'public/fieldapp'), { index: false }));
  app.get('/fieldapp', (req, res, next) => req.path.endsWith('/') ? next() : res.redirect('/fieldapp/'));
  app.use('/fieldapp', field);
  app.get('/admin', (req, res, next) => req.path.endsWith('/') ? next() : res.redirect('/admin/'));
  app.use('/admin', admin);
} else {
  // Keep the public site usable during setup, with staff routes unavailable until configured.
  app.use(['/fieldapp', '/admin'], (req, res) => res.status(503).send('Staff access has not been configured.'));
}

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error.code === 'LIMIT_FILE_SIZE' || error.type === 'entity.too.large') return res.sendStatus(413);
  if (error.name === 'MulterError' || error.type === 'entity.parse.failed') return res.sendStatus(400);
  console.error('Request failed:', error.code || error.name);
  res.sendStatus(500);
});

if (require.main === module) {
  if (preview) app.listen(3001, '127.0.0.1', () => console.log('Field preview: http://localhost:3001/fieldapp/'));
  else app.listen(process.env.PORT || 3000);
}
module.exports = app;
