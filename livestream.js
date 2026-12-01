(function () {
    'use strict';

    const stationId = 'KCAREDON127';
    const stationApiKey = '1fee782e5bad4482ae782e5bad2482f5';
    const southBay = { lat: 33.8492, lon: -118.3884 };
    const usgsFeed = 'https://earthquake.usgs.gov/fdsnws/event/1/query';
    const themeKey = 'mw-livestream-theme';
    const refreshButtons = new Map();
    let hasQuakeData = false;
    let quakeMap = null;
    let quakeLayer = null;
    let radiusLayer = null;
    let radarMap = null;
    let radarLayer = null;
    let radarVisibleLayer = null;
    let radarPendingLayer = null;
    let radarFrames = [];
    let radarFrameIndex = 0;
    let radarPlaying = true;
    let radarRefreshError = '';
    let seismicRequestId = 0;

    function byId(id) {
        return document.getElementById(id);
    }

    function setText(id, value) {
        const element = byId(id);
        if (element) element.textContent = value;
    }

    function setStatus(id, value, state) {
        const element = byId(id);
        if (!element) return;
        element.textContent = value;
        if (state) element.dataset.state = state;
        else delete element.dataset.state;
    }

    function applyTheme(theme, save) {
        const mode = theme === 'light' ? 'light' : 'dark';
        document.documentElement.dataset.theme = mode;
        const meta = document.querySelector('meta[name="theme-color"]');
        if (meta) meta.content = mode === 'dark' ? '#07111b' : '#e8edf1';
        const button = byId('theme-toggle');
        button.textContent = mode === 'dark' ? 'LIGHT' : 'DARK';
        button.setAttribute('aria-label', `Switch to ${mode === 'dark' ? 'light' : 'dark'} mode`);
        button.setAttribute('aria-pressed', String(mode === 'light'));
        if (quakeMap) window.setTimeout(() => quakeMap.invalidateSize(), 0);
        if (radarMap) window.setTimeout(() => radarMap.invalidateSize(), 0);
        if (save) {
            try {
                localStorage.setItem(themeKey, mode);
            } catch (error) {
                console.warn('Unable to save the livestream theme:', error);
            }
        }
    }

    function formatNumber(value, decimals) {
        if (value === null || value === undefined || value === '' || !Number.isFinite(Number(value))) return '--';
        return Number(value).toFixed(decimals || 0);
    }

    function formatClock(date, timeZone) {
        try {
            const options = {
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
                hour12: false
            };
            if (timeZone) options.timeZone = timeZone;
            return new Intl.DateTimeFormat('en-US', options).format(date);
        } catch (error) {
            return timeZone === 'UTC' ? date.toISOString().slice(11, 19) : date.toTimeString().slice(0, 8);
        }
    }

    function formatLocalTime(value) {
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return { local: '--', utc: '--' };
        let local = date.toLocaleString();
        try {
            local = new Intl.DateTimeFormat('en-US', {
                timeZone: 'America/Los_Angeles',
                month: '2-digit',
                day: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
                hour12: false
            }).format(date);
        } catch (error) {
            console.warn('Pacific event time is unavailable; using browser local time.', error);
        }
        return { local: local, utc: `${formatClock(date, 'UTC')}Z` };
    }

    function updateClock() {
        const now = new Date();
        let localTime;
        try {
            localTime = formatClock(now, 'America/Los_Angeles');
        } catch (error) {
            console.warn('Pacific time is unavailable; using the browser local time.', error);
            localTime = formatClock(now);
        }
        setText('wall-clock-local', `${localTime} PT`);
        setText('wall-clock-utc', `${formatClock(now, 'UTC')} UTC`);
    }

    async function fetchWithTimeout(url, options) {
        if (typeof AbortController === 'undefined') return fetch(url, options || {});
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), 15000);
        try {
            return await fetch(url, Object.assign({}, options || {}, { signal: controller.signal }));
        } finally {
            window.clearTimeout(timer);
        }
    }

    async function jsonResponse(response, source) {
        if (!response.ok) {
            const retryAfter = response.headers.get('Retry-After');
            throw new Error(`${source} returned HTTP ${response.status}${retryAfter ? `; retry after ${retryAfter} seconds` : ''}.`);
        }
        return response.json();
    }

    function withButton(buttonId, task) {
        const button = byId(buttonId);
        if (refreshButtons.get(button)) return Promise.resolve();
        refreshButtons.set(button, true);
        const label = button.textContent;
        button.disabled = true;
        button.textContent = 'WAIT';
        return Promise.resolve().then(task).finally(() => {
            refreshButtons.delete(button);
            button.disabled = false;
            button.textContent = label;
        });
    }

    function stationRequestUrl() {
        const url = new URL('https://api.weather.com/v2/pws/observations/current');
        url.search = new URLSearchParams({
            stationId: stationId,
            format: 'json',
            units: 'e',
            apiKey: stationApiKey
        });
        return url.toString();
    }

    async function loadStation() {
        setStatus('pws-status', 'Polling personal weather station…', 'loading');
        try {
            const response = await fetchWithTimeout(stationRequestUrl(), { cache: 'default' });
            const payload = await jsonResponse(response, 'Weather Underground');
            const obs = payload.observations && payload.observations[0];
            if (!obs || !obs.imperial) throw new Error('Station response did not contain a current observation.');

            const imperial = obs.imperial;
            let apparentTemp = imperial.temp;
            if (imperial.temp >= 70 && imperial.heatIndex !== undefined && imperial.heatIndex !== null) apparentTemp = imperial.heatIndex;
            else if (imperial.temp <= 61 && imperial.windChill !== undefined && imperial.windChill !== null) apparentTemp = imperial.windChill;

            setText('pws-temp', formatNumber(imperial.temp));
            setText('pws-condition', obs.wxPhraseLong || obs.weather || 'Current station observation');
            setText('pws-feels', `${formatNumber(apparentTemp)}°F`);
            setText('pws-observed', obs.obsTimeLocal || 'Time unavailable');
            setText('pws-station', obs.stationID || stationId);
            setText('pws-wind', `${formatNumber(imperial.windSpeed)} mph${obs.winddir !== undefined ? ` / ${obs.winddir}°` : ''}`);
            setText('pws-gust', `${formatNumber(imperial.windGust)} mph`);
            setText('pws-humidity', `${formatNumber(obs.humidity)}%`);
            setText('pws-pressure', formatNumber(imperial.pressure, 2));
            setText('pws-rain', formatNumber(imperial.precipTotal, 2));
            setText('pws-dewpoint', formatNumber(imperial.dewpt));
            setText('pws-solar', formatNumber(obs.solarRadiation));
            setText('pws-uv', formatNumber(obs.uv, 1));
            setStatus('pws-status', `LAST RECEIVED ${obs.obsTimeLocal || 'TIME UNAVAILABLE'} · AUTO-REFRESH 60 SEC`, 'success');
        } catch (error) {
            console.error('Unable to refresh the South Bay personal station:', error);
            setStatus('pws-status', `${error.message} · Retaining last good reading when available.`, 'error');
        }
    }

    function distanceMiles(lat1, lon1, lat2, lon2) {
        const radians = value => value * Math.PI / 180;
        const dLat = radians(lat2 - lat1);
        const dLon = radians(lon2 - lon1);
        const rawA = Math.sin(dLat / 2) ** 2 +
            Math.cos(radians(lat1)) * Math.cos(radians(lat2)) * Math.sin(dLon / 2) ** 2;
        const a = Math.min(1, Math.max(0, rawA));
        return 3958.7613 * 2 * Math.atan2(Math.sqrt(Math.min(1, a)), Math.sqrt(1 - Math.min(1, a)));
    }

    function magnitudeColor(magnitude) {
        if (magnitude >= 5) return '#b42318';
        if (magnitude >= 4) return '#d97706';
        if (magnitude >= 3) return '#a16207';
        return '#167b67';
    }

    function initializeQuakeMap() {
        const mapNode = byId('quake-map');
        if (!window.L) {
            mapNode.textContent = 'Interactive map unavailable. The earthquake catalog remains available below.';
            return;
        }

        const leaflet = window.L;
        quakeMap = leaflet.map(mapNode, { zoomControl: false }).setView([34.8, -116.2], 5);
        leaflet.control.zoom({ position: 'topright' }).addTo(quakeMap);
        leaflet.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxZoom: 12,
            attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
        }).addTo(quakeMap);
        radiusLayer = leaflet.layerGroup().addTo(quakeMap);
        quakeLayer = leaflet.featureGroup().addTo(quakeMap);
        leaflet.circleMarker([southBay.lat, southBay.lon], {
            radius: 6,
            color: '#ffffff',
            weight: 2,
            fillColor: '#ff8a24',
            fillOpacity: 1
        }).bindTooltip('South Bay station reference').addTo(quakeMap);
        window.setTimeout(() => quakeMap.invalidateSize(), 150);
        window.addEventListener('resize', () => quakeMap.invalidateSize());
    }

    function renderQuakeMap(events, radiusMiles) {
        if (!quakeMap || !quakeLayer || !radiusLayer) return;
        const leaflet = window.L;
        quakeLayer.clearLayers();
        radiusLayer.clearLayers();
        leaflet.circle([southBay.lat, southBay.lon], {
            radius: radiusMiles * 1609.344,
            color: '#ff8a24',
            weight: 1,
            opacity: 0.75,
            dashArray: '5 5',
            fillColor: '#ff8a24',
            fillOpacity: 0.035
        }).addTo(radiusLayer);

        events.forEach(event => {
            const color = magnitudeColor(event.magnitude);
            const marker = leaflet.circleMarker([event.lat, event.lon], {
                radius: Math.max(5, Math.min(14, 4 + event.magnitude * 1.5)),
                color: color,
                fillColor: color,
                fillOpacity: 0.78,
                weight: 1.5
            });
            const popup = document.createElement('div');
            const place = document.createElement('strong');
            place.textContent = event.place || 'Earthquake location not reported';
            const details = document.createElement('div');
            const time = formatLocalTime(event.time);
            details.textContent = `M ${event.magnitude.toFixed(1)} · ${event.depth.toFixed(1)} km deep · ${time.local} PT / ${time.utc} UTC`;
            popup.append(place, details);
            marker.bindPopup(popup);
            quakeLayer.addLayer(marker);
        });
    }

    function initializeRadarMap() {
        const mapNode = byId('radar-map');
        if (!window.L) {
            setStatus('radar-status', 'Interactive radar map unavailable because Leaflet did not load.', 'error');
            return false;
        }

        const leaflet = window.L;
        radarMap = leaflet.map(mapNode).setView([southBay.lat, southBay.lon], 6);
        leaflet.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxZoom: 12,
            attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
        }).addTo(radarMap);
        radarLayer = leaflet.layerGroup().addTo(radarMap);
        leaflet.circleMarker([southBay.lat, southBay.lon], {
            radius: 5,
            color: '#ffffff',
            weight: 2,
            fillColor: '#ff8a24',
            fillOpacity: 1
        }).bindTooltip('South Bay station reference').addTo(radarMap);
        window.setTimeout(() => radarMap.invalidateSize(), 150);
        window.addEventListener('resize', () => radarMap.invalidateSize());
        return true;
    }

    function showRadarFrame() {
        if (!radarMap || !radarLayer || !radarFrames.length) return;
        const frame = radarFrames[radarFrameIndex];
        const tileLayer = window.L.tileLayer(`https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/${frame.path}/{z}/{x}/{y}.png`, {
            className: 'radar-frame',
            maxZoom: 12,
            opacity: 1,
            attribution: 'Radar &copy; <a href="https://mesonet.agron.iastate.edu/">Iowa Environmental Mesonet</a> / NOAA NWS'
        });
        if (radarPendingLayer) radarLayer.removeLayer(radarPendingLayer);
        radarPendingLayer = tileLayer;
tileLayer.once('load', () => {
  if (radarPendingLayer !== tileLayer) return;
  const previousLayer = radarVisibleLayer;
  radarPendingLayer = null;
  radarVisibleLayer = tileLayer;
  radarRefreshError = '';

  const tileContainer = tileLayer.getContainer();
  if (tileContainer) tileContainer.style.opacity = '0.78';

  if (previousLayer) {
    radarLayer.removeLayer(previousLayer);
  }
});

        tileLayer.on('tileerror', () => {
            if (radarPendingLayer !== tileLayer) return;
            radarRefreshError = 'Radar tiles could not be loaded.';
            setStatus('radar-status', `NEXRAD · ${radarRefreshError}`, 'error');
        });
        radarLayer.addLayer(tileLayer);
        const tileContainer = tileLayer.getContainer();
        if (tileContainer) tileContainer.style.opacity = '0';
        const time = formatClock(new Date(frame.time * 1000), 'UTC');
        const updateError = radarRefreshError ? ` · UPDATE FAILED: ${radarRefreshError}` : '';
        setStatus('radar-status', `NEXRAD ${time} UTC · ${radarPlaying ? 'LOOPING' : 'PAUSED'} · AUTO-REFRESH 5 MIN${updateError}`, radarRefreshError ? 'error' : 'success');
    }

    function refreshRadar() {
        const frameInterval = 5 * 60 * 1000;
        const latestFrame = Math.floor(Date.now() / frameInterval) * frameInterval - frameInterval;
        radarFrames = Array.from({ length: 12 }, (_, index) => {
            const time = latestFrame - (11 - index) * frameInterval;
            const timestamp = new Date(time).toISOString().replace(/\D/g, '').slice(0, 12);
            return { time: time / 1000, path: `ridge::USCOMP-N0Q-${timestamp}` };
        });
        radarFrameIndex = 0;
        radarRefreshError = '';
        showRadarFrame();
    }

    function advanceRadarFrame() {
        if (!radarPlaying || !radarFrames.length) return;
        radarFrameIndex = (radarFrameIndex + 1) % radarFrames.length;
        showRadarFrame();
    }

    function addCell(row, text, className) {
        const cell = document.createElement('td');
        if (className) cell.className = className;
        cell.textContent = text;
        row.appendChild(cell);
        return cell;
    }

    function renderEvents(events, emptyMessage) {
        const tbody = byId('quake-list');
        tbody.replaceChildren();
        setText('quake-count', `${events.length} EVENTS`);
        if (!events.length) {
            const row = document.createElement('tr');
            const cell = addCell(row, emptyMessage || 'No earthquakes match the selected filters.', 'event-empty');
            cell.colSpan = 5;
            tbody.appendChild(row);
            return;
        }

        const mobile = window.matchMedia('(max-width: 700px)').matches;
        events.slice(0, mobile ? 3 : 7).forEach(event => {
            const row = document.createElement('tr');
            const magnitudeCell = document.createElement('td');
            const badge = document.createElement('span');
            badge.className = 'event-magnitude';
            badge.dataset.level = event.magnitude >= 5 ? 'strong' : event.magnitude >= 4 ? 'moderate' : event.magnitude >= 3 ? 'light' : 'minor';
            badge.textContent = event.magnitude.toFixed(1);
            magnitudeCell.appendChild(badge);
            row.appendChild(magnitudeCell);

            const timeCell = document.createElement('td');
            const time = formatLocalTime(event.time);
            const local = document.createElement('span');
            local.className = 'event-time-local';
            local.textContent = time.local;
            const utc = document.createElement('span');
            utc.className = 'event-time-utc';
            utc.textContent = time.utc;
            timeCell.append(local, utc);
            row.appendChild(timeCell);

            addCell(row, `${event.lat.toFixed(3)} / ${event.lon.toFixed(3)}`);
            addCell(row, `${event.depth.toFixed(1)} km`);
            const locationCell = document.createElement('td');
            const link = document.createElement('a');
            link.className = 'event-location';
            link.href = event.url;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.textContent = event.place || 'USGS event';
            locationCell.appendChild(link);
            row.appendChild(locationCell);
            tbody.appendChild(row);
        });
    }

    async function loadSeismic() {
        const requestId = ++seismicRequestId;
        setStatus('quake-status', 'QUERYING USGS CATALOG…', 'loading');
        const radiusMiles = Number(byId('quake-radius').value);
        const minMagnitude = Number(byId('quake-min-magnitude').value);
        const start = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
        const params = new URLSearchParams({
            format: 'geojson',
            starttime: start,
            minmagnitude: String(minMagnitude),
            latitude: String(southBay.lat),
            longitude: String(southBay.lon),
            maxradiuskm: String(Math.round(radiusMiles * 1.609344)),
            orderby: 'time'
        });
        try {
            const response = await fetchWithTimeout(`${usgsFeed}?${params}`, { cache: 'default' });
            const payload = await jsonResponse(response, 'USGS catalog');
            if (requestId !== seismicRequestId) return;
            const features = Array.isArray(payload.features) ? payload.features : [];
            const events = features.map(feature => {
                const coordinates = feature.geometry && feature.geometry.coordinates;
                const properties = feature.properties || {};
                if (!coordinates || properties.mag === null || properties.mag === undefined) return null;
                const event = {
                    magnitude: Number(properties.mag),
                    time: Number(properties.time),
                    depth: Number(coordinates[2]),
                    lon: Number(coordinates[0]),
                    lat: Number(coordinates[1]),
                    place: properties.place,
                    url: properties.url
                };
                if (![event.magnitude, event.time, event.depth, event.lon, event.lat].every(Number.isFinite)) return null;
                if (distanceMiles(southBay.lat, southBay.lon, event.lat, event.lon) > radiusMiles) return null;
                return event;
            }).filter(Boolean).sort((a, b) => b.time - a.time);

            renderEvents(events);
            renderQuakeMap(events, radiusMiles);
            hasQuakeData = true;
            setStatus('quake-status', `CATALOG UPDATED ${formatClock(new Date(), 'America/Los_Angeles')} PST · AUTO-REFRESH 60 SEC`, 'success');
        } catch (error) {
            if (requestId !== seismicRequestId) return;
            console.error('Unable to refresh the USGS seismic catalog:', error);
            setStatus('quake-status', `${error.message} · Previous event rows retained when available.`, 'error');
            if (!hasQuakeData) renderEvents([], 'USGS catalog data unavailable.');
        }
    }

    async function refreshAll() {
        const refreshes = [loadStation(), loadSeismic()];
        if (radarMap) refreshes.push(refreshRadar());
        await Promise.all(refreshes);
    }

    function configureSeismicVideo() {
        const iframe = byId('seismic-video');
        const params = new URLSearchParams({
            autoplay: '1',
            mute: '1',
            playsinline: '1',
            rel: '0',
            enablejsapi: '1',
            origin: window.location.origin,
            widget_referrer: window.location.href
        });
        iframe.src = `https://www.youtube-nocookie.com/embed/Fsa-swMaGhQ?${params.toString()}`;
    }

    function initialize() {
        let theme = 'dark';
        try {
            const saved = localStorage.getItem(themeKey);
            if (saved === 'dark' || saved === 'light') theme = saved;
        } catch (error) {
            console.warn('Unable to read the livestream theme:', error);
        }
        applyTheme(theme, false);
        byId('theme-toggle').addEventListener('click', () => {
            applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark', true);
        });
        byId('refresh-all').addEventListener('click', () => withButton('refresh-all', refreshAll));
        byId('quake-radius').addEventListener('change', loadSeismic);
        byId('quake-min-magnitude').addEventListener('change', loadSeismic);
        initializeQuakeMap();
        const radarAvailable = initializeRadarMap();
        byId('radar-toggle').addEventListener('click', event => {
            radarPlaying = !radarPlaying;
            event.currentTarget.textContent = radarPlaying ? 'PAUSE LOOP' : 'RESUME LOOP';
            event.currentTarget.setAttribute('aria-pressed', String(radarPlaying));
            if (radarPlaying) showRadarFrame();
            else if (radarFrames.length) showRadarFrame();
            else setStatus('radar-status', `RADAR LOOP PAUSED · ${radarRefreshError || 'AUTO-REFRESH 5 MIN'}`, radarRefreshError ? 'error' : 'success');
        });
        configureSeismicVideo();
        updateClock();
        window.setInterval(updateClock, 1000);
        refreshAll();
        window.setInterval(loadStation, 60000);
        window.setInterval(loadSeismic, 60000);
        if (radarAvailable) {
            refreshRadar();
            window.setInterval(advanceRadarFrame, 1500);
            window.setInterval(refreshRadar, 5 * 60 * 1000);
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initialize, { once: true });
    } else {
        initialize();
    }
})();
