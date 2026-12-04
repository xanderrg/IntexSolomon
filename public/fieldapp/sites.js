// Site picker and map editor. Loads online or offline map layers, manages saved pins, and creates projects or businesses while retaining their coordinates.

import { createZoomableMap } from './map-zoom.js';

const $ = selector => document.querySelector(selector);
const center = [-9.1, 159.6];
const bounds = [[-12.7, 154.5], [-5.0, 167.2]];
// Selected place coordinates from GeoNames (CC BY 4.0), rounded for map labels.
const towns = [
  ['Honiara', -9.433, 159.950, 5],
  ['Gizo', -8.103, 156.842, 6],
  ['Auki', -8.768, 160.698, 7],
  ['Lata', -10.725, 165.797, 7],
  ['Kirakira', -10.454, 161.920, 7],
  ['Taro', -6.711, 156.397, 8],
  ['Buala', -8.145, 159.592, 8],
  ['Tulagi', -9.103, 160.151, 9],
];
let leaflet;
// Load the map library on demand and let later requests retry if loading fails.
function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  if (!leaflet) {
    leaflet = new Promise((resolve, reject) => {
      const base = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet';
      const style = document.createElement('link');
      style.rel = 'stylesheet';
      style.crossOrigin = 'anonymous';
      style.href = base + '.css';
      const script = document.createElement('script');
      script.crossOrigin = 'anonymous';
      script.src = base + '.js';
      script.onload = () => resolve(window.L);
      script.onerror = reject;
      document.head.append(style, script);
    }).catch(error => { leaflet = null; throw error; });
  }
  return leaflet;
}

// Use the same country boundary as the impact map. Coordinates stay on the device.
let boundaryRequest;
let coastlineRequest;
// Retrieve the offline shoreline geometry so staff can place a pin against visible land.
function loadCoastline() {
  coastlineRequest ||= fetch('/fieldapp/solomon-coastline.geojson', { signal: AbortSignal.timeout(8000) })
    .then(response => {
      if (!response.ok) throw new Error('Coastline unavailable');
      return response.json();
    })
    .catch(() => {
      coastlineRequest = null;
      return null;
    });
  return coastlineRequest;
}

// Read the Solomon Islands boundary used to check whether GPS should recenter the map.
function loadBoundary() {
  boundaryRequest ||= fetch('/api/country?country=Solomon%20Islands', { signal: AbortSignal.timeout(8000) })
    .then(response => response.ok ? response.json() : null)
    .then(data => data?.boundary || null)
    .catch(() => null)
    .then(boundary => {
      if (!boundary) boundaryRequest = null;
      return boundary;
    });
  return boundaryRequest;
}

// Check whether a coordinate lies inside a polygon and outside any of its holes.
function insideBoundary([lat, lon], boundary) {
  const polygons = boundary?.type === 'Polygon' ? [boundary.coordinates]
    : boundary?.type === 'MultiPolygon' ? boundary.coordinates : [];
  function insideRing(ring) {
    let inside = false;
    for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
      const [x, y] = ring[index];
      const [lastX, lastY] = ring[previous];
      if ((y > lat) !== (lastY > lat) && lon < (lastX - x) * (lat - y) / (lastY - y) + x) inside = !inside;
    }
    return inside;
  }
  return polygons.some(([outer, ...holes]) => outer && insideRing(outer) && !holes.some(insideRing));
}

// Request a fresh device location with a bounded wait.
function currentPosition() {
  return new Promise(resolve => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(({ coords }) => resolve([coords.latitude, coords.longitude]),
      () => resolve(null), { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
  });
}

export function attachSitePicker({ profile, record, controls, works, locked, onNewSite,
  onReportLocationChange, allowCreate = true, editableLocation = false, latInput, lonInput }) {
  const type = controls.projectType;
  const selection = controls.workId;
  const editor = $('#site-editor');
  const notice = $('#site-map-status');
  const recenter = $('#recenter-site-map');
  const newBusiness = $('#new-business');
  const newProject = $('#new-project');
  const save = $('#save-site');
  const cancel = $('#cancel-site');
  const lat = latInput || $('#site-lat');
  const lon = lonInput || $('#site-lon');
  const name = $('#site-name');
  const description = $('#site-description');
  const editorStatus = $('#site-editor-status');
  const businessType = profile.types.find(item => item.name === 'Business');
  const typeDetails = () => profile.types.find(item => item.id === type.value);
  const creatingBusiness = () => typeDetails()?.pillar?.toLowerCase() === 'job creation' || type.value === businessType?.id;
  let map, pins, L, locationDot, placement, pinIcon;
  let requestId;
  let position = record.lat == null ? null : [record.lat, record.lon];
  let saving = false;
  let placementRequest = 0;
  let centeredPoint;
  let overviewBoundary;
  // Frame all islands using the country geometry, with a fallback extent.
  function fitCountry() {
    if (!map) return;
    const countryBounds = overviewBoundary && L.geoJSON(overviewBoundary).getBounds();
    if (countryBounds?.isValid()) map.fitBounds(countryBounds, { padding: [16, 16] });
    else map.fitBounds(bounds);
  }

  // Use the current location only inside the Solomon Islands and ignore stale requests after the editor changes.
  async function recenterOnWorker({ onlyEmpty = false } = {}) {
    const action = ++placementRequest;
    const editorId = requestId;
    const initialCoordinates = [lat.value, lon.value];
    if (editorId) editorStatus.textContent = 'Finding your current GPS location…';
    const [boundary, current] = await Promise.all([loadBoundary(), currentPosition()]);
    if (action !== placementRequest || editorId !== requestId || saving ||
        (editorId && (lat.value !== initialCoordinates[0] || lon.value !== initialCoordinates[1]))) return;
    overviewBoundary = boundary || overviewBoundary;
    if (current && insideBoundary(current, overviewBoundary)) {
      centeredPoint = current;
      if (editorId && (!onlyEmpty || (!lat.value && !lon.value))) showPlacement(current);
      if (editorId) editorStatus.textContent = 'Current GPS location captured. You can adjust it if needed.';
      map?.setView(current, 15);
    } else {
      centeredPoint = null;
      fitCountry();
      if (editorId) {
        editorStatus.textContent = current && overviewBoundary
          ? 'Your location is outside the Solomon Islands. Choose the site location manually.'
          : current
            ? 'The Solomon Islands boundary is unavailable. Open the app online once or enter coordinates.'
            : 'GPS could not get a fix. Try Recenter map outdoors or enter coordinates.';
      }
    }
  }
  const fitMapToWorkArea = () => {
    if (editableLocation && position) {
      // The report's saved GPS fix is the source of truth; never recenter on the admin's device location.
      map.setView(position, 15);
    } else {
      fitCountry();
    }
  };

  $('#site-picker').hidden = false;
  type.required = true;
  for (const option of profile.types) type.add(new Option(option.name, option.id));
  type.value = works.get(record.workId)?.project_type_id || record.projectType || '';
  type.disabled = locked;

  // Update the coordinate inputs and move or create the draggable placement marker.
  function showPlacement(point) {
    if (editableLocation) position = [point[0], ((point[1] + 180) % 360 + 360) % 360 - 180];
    lat.value = Number(point[0].toFixed(6));
    // Leaflet repeats the world horizontally. Keep the pin on the visible copy
    // and save the equivalent longitude in the range accepted by the API.
    const longitude = ((point[1] + 180) % 360 + 360) % 360 - 180;
    lon.value = Number(longitude.toFixed(6));
    if (!map) return;
    if (placement) placement.setLatLng(point);
    else {
      placement = L.marker(point, { icon: pinIcon, draggable: true, title: editableLocation ? 'Report location' : 'New site location' }).addTo(map);
      placement.on('dragend', () => {
        const { lat, lng } = placement.getLatLng();
        showPlacement([lat, lng]);
      });
    }
  }

  function setReportLocation(point, status) {
    record.lat = Number(point[0]);
    record.lon = ((Number(point[1]) + 180) % 360 + 360) % 360 - 180;
    position = [record.lat, record.lon];
    $('#gps-status').textContent = status;
    if (!locationDot) locationDot = L.circleMarker(position, {
      radius: 7, weight: 2, color: '#fff', fillColor: '#1677e8', fillOpacity: 1,
    }).addTo(map).bindTooltip('Report location');
    else {
      locationDot.setLatLng(position);
      locationDot.bindTooltip('Report location');
    }
    onReportLocationChange?.();
  }

  // Refresh pins for the selected site type and show the saved report or device position.
  function draw() {
    if (!map) return;
    pins.clearLayers();
    for (const site of works.values()) {
      if (site.project_type_id !== type.value || site.lat == null || site.lon == null ||
          (locked && site.id !== record.workId)) continue;
      const label = document.createElement('span');
      label.textContent = site.name;
      const pin = L.marker([site.lat, site.lon], { icon: pinIcon, title: site.name, alt: site.name })
        .addTo(pins).bindTooltip(label);
      pin.on('click', () => {
        selection.value = site.id;
        selection.dispatchEvent(new Event('input', { bubbles: true }));
        if (!editableLocation && (!editor || editor.hidden) && !saving) {
          setReportLocation([site.lat, site.lon], 'Location set to ' + site.name + '.');
        }
      });
      if (site.id === selection.value) {
        pin.setZIndexOffset(1000);
        pin.openTooltip();
      }
    }
    if (position && editableLocation) {
      if (placement) placement.setLatLng(position);
      else {
        placement = L.marker(position, { icon: pinIcon, draggable: true, title: 'Report location' }).addTo(map);
        placement.on('dragend', () => {
          const { lat, lng } = placement.getLatLng();
          showPlacement([lat, lng]);
        });
      }
    } else if (position) {
      if (!locationDot) locationDot = L.circleMarker(position, {
        radius: 7, weight: 2, color: '#fff', fillColor: '#1677e8', fillOpacity: 1,
      }).addTo(map).bindTooltip('Your location');
      else locationDot.setLatLng(position);
    } else if (locationDot) {
      locationDot.remove();
      locationDot = null;
    }
  }

  // Create the map on demand and switch between online street tiles and offline geographic context.
  async function showMap() {
    if (!type.value || map) return;
    try {
      L = await loadLeaflet();
      if (map || !type.value) return;
      const mapElement = $('#site-map');
      map = createZoomableMap(L, mapElement).setView(center, 6);
      pinIcon = L.divIcon({ className: 'field-map-pin', iconSize: [16, 16], iconAnchor: [8, 8] });
      map.createPane('field-country').style.zIndex = '190';
      // The country boundary frames the map. The detailed land polygons draw the islands.
      void loadBoundary().then(boundary => {
        overviewBoundary = boundary || overviewBoundary;
        if (!centeredPoint && !position && !selection.value && editor?.hidden) fitCountry();
      });
      void loadCoastline().then(coastline => {
        if (!coastline) return;
        const pane = 'field-country';
        L.geoJSON(coastline, {
          pane, renderer: L.canvas({ pane }), interactive: false,
          attribution: '<a href="https://doi.org/10.5281/zenodo.7007502">GSHHG</a>',
          style: { color: '#4c7762', weight: 1, fillColor: '#b7d5aa', fillOpacity: 1 },
        }).addTo(map);
      });
      fitMapToWorkArea();
      const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      });
      const labels = L.layerGroup();
      const updateLabels = () => {
        labels.clearLayers();
        if (navigator.onLine) return;
        for (const [name, lat, lon, minimumZoom] of towns) {
          if (map.getZoom() < minimumZoom) continue;
          L.tooltip({ permanent: true, interactive: false, direction: 'top',
            offset: [0, -9], className: 'field-town-label' })
            .setLatLng([lat, lon]).setContent(name).addTo(labels);
        }
      };
      const updateTiles = () => {
        if (navigator.onLine) {
          labels.remove();
          tiles.addTo(map);
          map.attributionControl.removeAttribution('<a href="https://www.geonames.org/">GeoNames</a>');
        } else {
          tiles.remove();
          labels.addTo(map);
          map.attributionControl.addAttribution('<a href="https://www.geonames.org/">GeoNames</a>');
        }
        updateLabels();
        notice.textContent = navigator.onLine ? '' : 'Offline map · saved site pins and island outlines';
      };
      updateTiles();
      window.addEventListener('online', updateTiles);
      window.addEventListener('offline', updateTiles);
      map.on('zoomend', updateLabels);
      pins = L.layerGroup().addTo(map);
      map.on('click', event => {
        const inSolomonIslands = event.latlng.lat >= bounds[0][0] && event.latlng.lat <= bounds[1][0] &&
          event.latlng.lng >= bounds[0][1] && event.latlng.lng <= bounds[1][1];
        if (editableLocation && !saving) {
          position = [event.latlng.lat, event.latlng.lng];
          showPlacement(position);
        } else if (editor && !editor.hidden && !saving) {
          if (!inSolomonIslands) { notice.textContent = 'Choose a location in Solomon Islands.'; return; }
          showPlacement([event.latlng.lat, event.latlng.lng]);
        }
        else if (!saving) {
          if (!inSolomonIslands) { $('#gps-status').textContent = 'Choose a report location in Solomon Islands.'; return; }
          setReportLocation([event.latlng.lat, event.latlng.lng], 'Location set on the map.');
        }
      });
      if ((editableLocation || (editor && !editor.hidden)) && lat.value && lon.value) {
        position = [Number(lat.value), Number(lon.value)];
        showPlacement(position);
      }
      if (centeredPoint) map.setView(centeredPoint, 15);
      draw();
    } catch {
      notice.textContent = 'The map is unavailable. Choose a site from the list below.';
    }
  }

  // Clear the placement state and invalidate any pending location request.
  function closeEditor() {
    if (editor) editor.hidden = true;
    if (placement) placement.remove();
    placement = null;
    requestId = null;
    centeredPoint = null;
    placementRequest += 1;
    if (name) name.value = '';
    if (description) description.value = '';
    if (!editableLocation) lat.value = lon.value = '';
    if (editorStatus) editorStatus.textContent = '';
  }

  // Rebuild site choices and map pins from the selected project type.
  function refresh(preferred = selection.value) {
    $('#site-map-panel').hidden = !type.value;
    const canCreate = allowCreate && !locked && type.value && type.value !== 'unclassified';
    if (newBusiness) newBusiness.hidden = !canCreate || !creatingBusiness();
    if (newProject) newProject.hidden = !canCreate || creatingBusiness();
    selection.replaceChildren(new Option('Choose a site', ''));
    for (const site of works.values()) {
      if (site.project_type_id === type.value && (!locked || site.id === record.workId)) {
        selection.add(new Option(site.name, site.id));
      }
    }
    selection.value = [...selection.options].some(option => option.value === preferred) ? preferred : '';
    void showMap();
    if (map && type.value) {
      map.invalidateSize();
      fitMapToWorkArea();
      draw();
    }
  }

  type.addEventListener('input', () => { closeEditor(); refresh(''); });
  selection.addEventListener('input', () => {
    draw();
    const site = works.get(selection.value);
    if (map && site?.lat != null && site?.lon != null) map.panInside([site.lat, site.lon]);
  });
  // Initialize the new-site form and try to place it using current GPS.
  function openEditor() {
    if (!editor || !allowCreate) return;
    if (!editor.hidden) { name.focus(); return; }
    requestId = crypto.randomUUID();
    const kind = creatingBusiness() ? 'business' : 'project';
    $('#site-editor-heading').textContent = 'New ' + kind;
    $('#site-editor-type').textContent = type.selectedOptions[0].textContent;
    $('#site-name-label').textContent = kind === 'project' ? 'Project name' : 'Business name';
    $('#site-description-field').hidden = kind === 'business';
    save.textContent = 'Create ' + kind;
    editor.hidden = false;
    editorStatus.textContent = 'Tap the map or enter coordinates if your location cannot be placed automatically.';
    void recenterOnWorker({ onlyEmpty: true });
    name.focus();
  }
  if (recenter) recenter.onclick = () => { if (!saving) void recenterOnWorker(); };
  if (newProject) newProject.onclick = openEditor;
  if (newBusiness) newBusiness.onclick = openEditor;
  if (cancel) cancel.onclick = () => {
    closeEditor();
    (creatingBusiness() ? newBusiness : newProject).focus();
  };
  editor?.addEventListener('keydown', event => {
    if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault();
  });
  editor?.addEventListener('input', event => event.stopPropagation());
  for (const input of [lat, lon].filter(Boolean)) input.addEventListener('change', () => {
    if (lat.value && lon.value && lat.validity.valid && lon.validity.valid) {
      showPlacement([Number(lat.value), Number(lon.value)]);
    }
  });
  if (save) save.onclick = async () => {
    if (saving) return;
    if (!name.value.trim() || !lat.value || !lon.value || !lat.validity.valid || !lon.validity.valid) {
      editorStatus.textContent = 'Enter a name and choose a valid location.';
      return;
    }
    const business = creatingBusiness();
    const inputs = [save, cancel, newBusiness, newProject, type, selection, name, description, lat, lon];
    const payload = {
      id: requestId, name: name.value.trim(), description: description.value.trim(),
      projectType: type.value, lat: Number(lat.value), lon: Number(lon.value),
    };
    saving = true;
    for (const input of inputs) input.disabled = true;
    placement?.dragging.disable();
    try {
      const coastline = await loadCoastline();
      if (coastline && !insideBoundary([payload.lat, payload.lon], coastline) &&
          !window.confirm('This pin appears to be in water or outside the mapped coastline. Save this location anyway?')) {
        editorStatus.textContent = 'Zoom in and move the pin onto the island, then try again.';
        return;
      }
      let site;
      if (profile.preview) {
        site = { id: String(1 + Math.max(0, ...[...works.keys()].map(Number))),
          name: payload.name, kind: business ? 'business' : 'project', previewSite: true,
          project_type_id: payload.projectType, lat: payload.lat, lon: payload.lon };
      } else if (!navigator.onLine) {
        site = { id: payload.id, name: payload.name, kind: business ? 'business' : 'project',
          project_type_id: payload.projectType, lat: payload.lat, lon: payload.lon, creation: payload };
      } else {
        const response = await fetch('/fieldapp/api/' + (business ? 'businesses' : 'projects'), {
          method: 'POST', signal: AbortSignal.timeout(20000),
          headers: { 'Content-Type': 'application/json', 'X-Field-Owner': profile.owner },
          body: JSON.stringify(payload),
        });
        if (response.status === 422) {
          editorStatus.textContent = 'Check the site details and location, then try again.';
          return;
        }
        if (!response.ok) {
          const detail = await response.json().catch(() => null);
          editorStatus.textContent = detail?.error === 'field_business_pillar_missing'
            ? 'The Job Creation pillar is missing. Ask an administrator to add it.'
            : response.status === 401 || response.status === 403
              ? 'Your session or field access could not be verified. Sign in again before retrying.'
              : response.status === 409
                ? 'The site could not be created because it conflicts with an existing record. Check the site list.'
                : 'The server could not create the site. Try again or ask an administrator to check the field database.';
          return;
        }
        site = await response.json();
        site.project_type_id = site.site_type_id;
      }
      await onNewSite(site);
      works.set(site.id, site);
      closeEditor();
      refresh(site.id);
      map?.setView([site.lat, site.lon], 15);
      selection.dispatchEvent(new Event('input', { bubbles: true }));
      notice.textContent = profile.preview ? 'Site added to this preview.' :
        site.creation ? 'Site saved on this device. Use Sync now when connected.' :
          (business ? 'Business' : 'Project') + ' created and selected.';
      selection.focus();
    } catch {
      editorStatus.textContent = 'Could not save the site. Check your connection or device storage and try again.';
    } finally {
      saving = false;
      for (const input of inputs) input.disabled = false;
      placement?.dragging.enable();
    }
  };
  refresh(record.workId);
  return point => {
    position = point;
    if (editableLocation) {
      showPlacement(point);
    }
    draw();
  };
}
