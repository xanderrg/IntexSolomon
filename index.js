const express = require('express');
const app = express();
const path = require("path");
const bodyParser = require("body-parser");
const session = require("express-session");
const multer = require("multer");
const createKnex = require('knex');
const port = 3000 // NEEDS TO CHANGE FOR AWS USE this is for Localhost use ONLY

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



// The database stays optional until its connection string and schema are ready.
// Set DATABASE_URL for the Aurora/PostgreSQL connection.
const db = process.env.DATABASE_URL
    ? createKnex({ client: 'pg', connection: process.env.DATABASE_URL })
    : null;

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
// The SQL script will determine the real table/column names and public/approval
// filters. Keep the API normalized so the map does not depend on the ERD shape.
app.get('/api/impact-locations', async (req, res) => {
    const country = req.query.country;
    if (country !== 'Solomon Islands') {
        return res.status(400).json({ error: 'Invalid country' });
    }

    if (!db) {
        return res.json({ locations: [], source: 'database-not-configured' });
    }

    try {
        // TODO (after the SQL schema is available): use Knex to select approved,
        // public project and business rows with non-null coordinates. Normalize
        // both query results to the contract above and filter to Solomon Islands.
        // Example shape: await db('projects').select('id', 'name', 'latitude', 'longitude')...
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

// route for index.ejs (to DISPLAY the page)
app.get('/', (req, res) => {
    res.render('index.ejs');
});

// route for admin.ejs (to DISPLAY the page)
app.get('/admin', requireLogin, (req, res) => {
    res.render('admin.ejs');
});

// Public inquiry page; visitors need to reach it without a staff login.
app.get('/get_involved', (req, res) => {
    res.render('get_involved.ejs');
});

// Public impact page; approved public results should be visible to everyone.
app.get('/our_impact', (req, res) => {
    res.render('our_impact.ejs');
});

// route for businesses.ejs (to DISPLAY the page) BUSINESSES ROUTE if need
//app.get('/businesses', requireLogin, (req, res) => {
    //res.render('businesses.ejs');
//});

// listener
app.listen(port, () => console.log("Server is listening to the client!"));
