// Configures shared map gestures. Leaflet handles wheel and mobile pinch zoom, and the desktop Safari handler keeps trackpad gestures on the map.

export function createZoomableMap(L, mapElement) {
  const map = L.map(mapElement, { scrollWheelZoom: true, touchZoom: true });
  mapElement.classList.add('gesture-zoom-map');
  // On touchscreens Leaflet handles the pinch directly.
  if (navigator.maxTouchPoints > 0) return map;

  // Safari desktop sends pinch gestures separately from Leaflet's wheel events.
  let pinchStartZoom = null;
  mapElement.addEventListener('gesturestart', event => {
    event.preventDefault();
    pinchStartZoom = map.getZoom();
  }, { passive: false });
  mapElement.addEventListener('gesturechange', event => {
    if (pinchStartZoom === null || !(event.scale > 0)) return;
    event.preventDefault();
    const zoom = Math.round(pinchStartZoom + Math.log2(event.scale));
    if (zoom !== map.getZoom()) {
      map.setZoomAround(map.mouseEventToContainerPoint(event), zoom, { animate: false });
    }
  }, { passive: false });
  mapElement.addEventListener('gestureend', event => {
    if (pinchStartZoom === null) return;
    event.preventDefault();
    pinchStartZoom = null;
  }, { passive: false });
  return map;
}
