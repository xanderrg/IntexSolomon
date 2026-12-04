import { createZoomableMap } from './fieldapp/map-zoom.js';

let impactMap;
let locationMarkers;
let countryBoundaryLayer;

async function loadImpactMap() {
    const country = 'Solomon Islands';
    const status = document.getElementById('status');
    const countryName = document.getElementById('countryName');
    const mapElement = document.getElementById('map');
    const loadButton = document.getElementById('mapBtn');
    const locationListPanel = document.getElementById('impact_map_locations_panel');
    const locationList = document.getElementById('impactLocationList');

    status.textContent = 'Loading map and approved locations…';
    locationListPanel.hidden = true;
    locationList.replaceChildren();
    loadButton.disabled = true;

    try {
        const countryResponse = await fetch('/api/country?country=' + encodeURIComponent(country));
        const countryData = await countryResponse.json();

        if (!countryResponse.ok) {
            throw new Error(countryData.error || 'Unable to retrieve map location');
        }

        countryName.textContent = countryData.name || country;
        mapElement.style.display = 'block';

        if (!impactMap) {
            impactMap = createZoomableMap(L, mapElement);
            L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
                maxZoom: 19,
                attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>'
            }).addTo(impactMap);
            locationMarkers = L.layerGroup().addTo(impactMap);
        }

        if (countryBoundaryLayer) countryBoundaryLayer.removeFrom(impactMap);
        countryBoundaryLayer = L.geoJSON(countryData.boundary, {
            interactive: false,
            style: { color: '#086B79', weight: 2, opacity: 0.9, fill: false }
        }).addTo(impactMap);

        const countryBounds = countryBoundaryLayer.getBounds();
        if (countryBounds.isValid()) {
            impactMap.setMaxBounds(countryBounds.pad(0.12));
            impactMap.fitBounds(countryBounds, { padding: [16, 16] });
        } else {
            impactMap.setView([countryData.lat, countryData.lon], countryData.zoom);
        }
        impactMap.invalidateSize();

        // Keep the basemap visible even when Aurora is unavailable or its schema
        // is not ready yet. In that case the outer handler reports the locations
        // error without hiding the country map.
        const locationsResponse = await fetch('/api/impact-locations?country=' + encodeURIComponent(country));
        const locationData = await locationsResponse.json();
        if (!locationsResponse.ok) {
            throw new Error(locationData.error || 'Unable to retrieve project locations');
        }

        locationMarkers.clearLayers();

        // The API only returns Solomon Islands records; validate the country again
        // in the browser so records from another country can never appear here.
        const locations = (locationData.locations || []).filter((location) =>
            location.country === country &&
            Number.isFinite(Number(location.lat)) &&
            Number.isFinite(Number(location.lon))
        );
        const markersById = new Map();
        locationList.replaceChildren();

        locations.forEach((location) => {
            const popup = document.createElement('div');
            const title = document.createElement('strong');
            const summary = document.createElement('p');
            title.textContent = location.name;
            summary.textContent = location.summary || (location.type === 'business' ? 'SR&C business' : 'SR&C project');
            popup.append(title, summary);

            const pillarClass = String(location.pillar || '').toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '');
            const icon = L.divIcon({
                className: 'impact-map-pin-wrap',
                html: `<span class="impact-map-pin impact-map-pin--${pillarClass}" aria-hidden="true"></span>`,
                iconSize: [22, 22],
                iconAnchor: [11, 11],
                popupAnchor: [0, -11]
            });
            const marker = L.marker([Number(location.lat), Number(location.lon)], {
                icon,
                title: location.name,
                alt: location.name
            })
                .bindPopup(popup)
                .addTo(locationMarkers);
            markersById.set(String(location.id), marker);
        });

        if (locations.length) {
            locations.forEach((location) => {
                const item = document.createElement('li');
                const button = document.createElement('button');
                button.type = 'button';
                button.textContent = `${location.name} — ${location.pillar} (${location.type})`;
                button.addEventListener('click', () => {
                    impactMap.setView([Number(location.lat), Number(location.lon)], Math.max(impactMap.getZoom(), 10));
                    markersById.get(String(location.id))?.openPopup();
                });
                item.append(button);
                locationList.append(item);
            });
        }
        locationListPanel.hidden = locations.length === 0;

        status.textContent = '';
    } catch (error) {
        status.textContent = error.message || 'Error loading the impact map';
    } finally {
        loadButton.disabled = false;
    }
}

document.getElementById('mapBtn').addEventListener('click', loadImpactMap);

// Render the Solomon Islands map as soon as the Impact page opens.
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', loadImpactMap, { once: true });
} else {
    loadImpactMap();
}
