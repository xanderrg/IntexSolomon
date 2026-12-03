let impactMap;
let locationMarkers;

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
        const [countryResponse, locationsResponse] = await Promise.all([
            fetch('/api/country?country=' + encodeURIComponent(country)),
            fetch('/api/impact-locations?country=' + encodeURIComponent(country))
        ]);
        const countryData = await countryResponse.json();
        const locationData = await locationsResponse.json();

        if (!countryResponse.ok) {
            throw new Error(countryData.error || 'Unable to retrieve map location');
        }
        if (!locationsResponse.ok) {
            throw new Error(locationData.error || 'Unable to retrieve project locations');
        }

        countryName.textContent = countryData.name || country;
        mapElement.style.display = 'block';

        if (!impactMap) {
            impactMap = L.map(mapElement, { scrollWheelZoom: false, keyboard: true });
            L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
                maxZoom: 19,
                attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>'
            }).addTo(impactMap);
            locationMarkers = L.layerGroup().addTo(impactMap);
        }

        impactMap.setView([countryData.lat, countryData.lon], countryData.zoom);
        impactMap.invalidateSize();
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

            const marker = L.marker([Number(location.lat), Number(location.lon)], {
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
                button.textContent = `${location.name} — ${location.type}`;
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
