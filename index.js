const express = require('express');
const app = express();
const path = require("path");
const bodyParser = require("body-parser");
const session = require("express-session");
const multer = require("multer");
const createKnex = require('knex');

// this allows a connection to the db in aws
const port = Number(process.env.PORT) || 3000;

const sessionSecret =
    process.env.SESSION_SECRET ||
    (process.env.NODE_ENV === 'production'
        ? null
        : 'local-development-only-secret');

if (!sessionSecret) {
    throw new Error('SESSION_SECRET must be set in production');
}
const { createInquiry, InquiryValidationError, InquiryReferenceDataError } = require('./db/inquiries');
const { getHomeContent, getImpactContent } = require('./db/public-content');
const port = Number(process.env.PORT || 3000);

// Preview the field app on its own loopback port so its offline cache and
// sample records stay separate from the main site.
const fieldPreview = process.argv.includes('--field-preview');
if (fieldPreview && process.env.NODE_ENV === 'production') {
    throw new Error('Field preview is for local use only.');
}

if (fieldPreview) {
    const preview = express();
    preview.set('views', path.join(__dirname, 'views'));
    preview.use('/fieldapp', express.static(path.join(__dirname, 'public/fieldapp'), { index: false }));
    preview.get('/fieldapp/', (req, res) => {
        if (!req.path.endsWith('/')) return res.redirect('/fieldapp/');
        res.render('fieldapp/fieldform.ejs');
    });
    preview.get('/fieldapp/api/setup', (req, res) => res.set('Cache-Control', 'no-store').json({
        owner: 'local-preview',
        name: 'Sample field worker',
        preview: true,
        readyUntil: Date.now() + 45 * 86400000,
        works: [
            { id: '1', kind: 'project', name: 'Water and sanitation' },
            { id: '2', kind: 'project', name: 'School fee support' },
            { id: '3', kind: 'business', name: 'Café pilot' },
        ],
    }));
    preview.listen(3001, '127.0.0.1', error => {
        if (error) throw error;
        console.log('Field preview: http://localhost:3001/fieldapp/');
    });
    return;
}



const db = require('./db/connection');

// Serve shared CSS, uploaded media, and other browser assets from /public.
app.use(express.static(path.join(__dirname, 'public')));

// REQUIRE LOGIN FUNCTION

function requireLogin(req, res, next){
    if (req.session.loggedIn) {
        next();
    } else {
        res.redirect('/');
    };
};

// set up bodyParser
app.use(bodyParser.urlencoded({extended: true}));
app.use(bodyParser.json());

// set up sessions and make it aws-compatible
app.use(session({
    secret: sessionSecret,
    resave: false,
    saveUninitialized: false
}));
const missingFieldSettings = ['DATABASE_URL', 'APP_ORIGIN', 'COGNITO_DOMAIN',
    'COGNITO_CLIENT_ID', 'SESSION_SECRET'].filter(name => !process.env[name]);
if (missingFieldSettings.length === 0) {
    const createFieldAuth = require('./field/auth');
    const createFieldRoutes = require('./field/routes');
    if (process.env.NODE_ENV === 'production') app.set('trust proxy', 1);
    const { field, admin } = createFieldRoutes(db, createFieldAuth(db, process.env));
    app.use('/fieldapp', field);
    app.use('/admin', admin);
    app.use(['/fieldapp', '/admin'], (error, req, res, next) => {
        if (res.headersSent) return next(error);
        if (error.code === 'LIMIT_FILE_SIZE') return res.sendStatus(413);
        if (error instanceof multer.MulterError) return res.sendStatus(422);
        console.error('Field app request failed:', error.code || error.name);
        res.sendStatus(500);
    });
} else {
    app.use('/fieldapp', (req, res) => {
        const message = 'Field sync is unavailable until database access and staff sign-in are configured.';
        const details = process.env.NODE_ENV === 'production' ? '' :
            '\nMissing settings: ' + missingFieldSettings.join(', ');
        res.status(503).type('text').send(message + details);
    });
}

// set up sessions
app.use(session({ secret: process.env.SECRET || 'anything', resave: false, saveUninitialized: false }));

// The tutorial's allowlist keeps the geocoder limited to the country visitors
// can browse. Cache the single result so repeated map loads do not re-query Nominatim.
const mapCountries = { 'Solomon Islands': 5 };
let cachedCountryLocation;

app.get('/api/country', async (req, res) => {
    const country = req.query.country;

    if (typeof country !== 'string' || !Object.hasOwn(mapCountries, country)) {
        return res.status(400).json({ error: 'Invalid country' });
    }

    if (cachedCountryLocation) {
        return res.json(cachedCountryLocation);
    }

    try {
        const geocodeUrl = new URL('https://nominatim.openstreetmap.org/search');
        geocodeUrl.search = new URLSearchParams({
            country,
            format: 'jsonv2',
            limit: '1'
        });
        if (process.env.NOMINATIM_EMAIL) {
            geocodeUrl.searchParams.set('email', process.env.NOMINATIM_EMAIL);
        }

        const response = await fetch(geocodeUrl, {
            headers: {
                'User-Agent': 'SolomonRiseAndCareWebsite/1.0',
                'Accept-Language': 'en'
            },
            signal: AbortSignal.timeout(8000)
        });

        if (!response.ok) {
            console.error(`Nominatim returned HTTP ${response.status}`);
            return res.status(502).json({ error: 'Map location service is unavailable' });
        }

        const places = await response.json();
        if (!places.length) {
            return res.status(404).json({ error: 'Country location was not found' });
        }

        const place = places[0];
        const location = {
            name: country,
            lat: Number(place.lat),
            lon: Number(place.lon),
            zoom: mapCountries[country]
        };

        if (!Number.isFinite(location.lat) || !Number.isFinite(location.lon)) {
            return res.status(502).json({ error: 'Map location service returned invalid coordinates' });
        }

        cachedCountryLocation = location;
        return res.json(location);
    } catch (error) {
        console.error('Unable to retrieve map location:', error.message);
        return res.status(502).json({ error: 'Unable to retrieve map location' });
    }
});

// Map data contract: [{ id, type, name, summary, lat, lon, country }].
// Keep the API normalized so the map does not depend on the Aurora schema shape.
app.get('/api/impact-locations', async (req, res) => {
    const country = req.query.country;
    if (country !== 'Solomon Islands') {
        return res.status(400).json({ error: 'Invalid country' });
    }

    if (!db) {
        return res.json({ locations: [], source: 'database-not-configured' });
    }

    try {
        // TODO: bridge approved field-app revisions to their project/business IDs
        // and persisted GPS coordinates, then select only public work in Solomon
        // Islands. The public API contract stays stable when that storage query
        // is implemented. The supplied schema has field_record.gps_location, but
        // current field-app submissions are stored in field_app.revision.payload.
        const projectRows = [];
        const businessRows = [];

        const locations = [...projectRows, ...businessRows]
            .filter((row) => row.country === country)
            .map((row) => ({
                id: String(row.id),
                type: row.type,
                name: row.name,
                summary: row.summary || '',
                lat: Number(row.lat),
                lon: Number(row.lon),
                country: row.country
            }))
            .filter((location) =>
                ['project', 'business'].includes(location.type) &&
                location.name &&
                Number.isFinite(location.lat) &&
                Number.isFinite(location.lon)
            );

        return res.json({ locations, source: 'schema-pending' });
    } catch (error) {
        console.error('Unable to load impact locations:', error.message);
        return res.status(500).json({ error: 'Unable to load impact locations' });
    }
});

// Public pages use database content when configured and retain static fallbacks otherwise.
app.get('/', async (req, res) => {
    if (!db) return res.render('index.ejs');
    try {
        return res.render('index.ejs', await getHomeContent(db));
    } catch (error) {
        console.error('Unable to load home page content:', error.message);
        return res.render('index.ejs');
    }
});

// route for admin.ejs (to DISPLAY the page)
app.get('/admin', requireLogin, (req, res) => {
    res.render('admin.ejs');
});

// Public inquiry page; visitors need to reach it without a staff login.
app.get('/get_involved', (req, res) => {
    res.render('get_involved.ejs');
});

// Save a public inquiry across the schema's contact, inquiries, and junction tables.
app.post('/api/inquiries', async (req, res) => {
    if (!db) {
        return res.status(503).json({ error: 'Inquiry submissions are not available yet.' });
    }

    try {
        const result = await createInquiry(db, req.body);
        return res.status(201).json({
            ok: true,
            message: 'Thank you. Your inquiry has been received.',
            inquiryId: result.inquiryId
        });
    } catch (error) {
        if (error instanceof InquiryValidationError) {
            return res.status(400).json({ error: error.message, fields: error.fields });
        }
        if (error instanceof InquiryReferenceDataError) {
            return res.status(503).json({ error: 'Inquiry options are not configured yet.' });
        }

        console.error('Unable to save inquiry:', error.message);
        return res.status(500).json({ error: 'Unable to save your inquiry right now.' });
    }
});

// Public impact page; published businesses and approved field activity are database-driven.
app.get('/our_impact', async (req, res) => {
    if (!db) return res.render('our_impact.ejs');
    try {
        return res.render('our_impact.ejs', await getImpactContent(db));
    } catch (error) {
        console.error('Unable to load impact page content:', error.message);
        return res.render('our_impact.ejs');
    }
});

// route for businesses.ejs (to DISPLAY the page) BUSINESSES ROUTE if need
//app.get('/businesses', requireLogin, (req, res) => {
    //res.render('businesses.ejs');
//});

// listener
app.listen(port, () => console.log("Server is listening to the client!"));
